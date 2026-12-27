import type { SupabaseClient } from "@supabase/supabase-js";
import { StripeRefused, type LinkRequest, type Session, type StripeGateway } from "./stripe-gateway.ts";

export interface StripeEvent {
  id: string;
  type: string;
  payload: unknown;
}

/** Calls a database function. supabase-js returns errors instead of throwing them, so we throw here. */
export async function call<T = unknown>(db: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data as T;
}

/**
 * Records a paid session. The database decides what it means, in one transaction.
 * This throws if the database or the refund fails, so the webhook answers 500 and Stripe tries again.
 */
export async function recordPayment(db: SupabaseClient, stripe: StripeGateway, session: Session, event?: StripeEvent) {
  const intent = session.payment_intent;
  const paymentIntentId = typeof intent === "string" ? intent : (intent?.id ?? null);
  const outcome = await call<string>(db, "record_payment", {
    p_session_id: session.id,
    p_offer_id: session.metadata?.offer_id ?? null,
    p_payment_status: session.payment_status,
    p_payment_intent_id: paymentIntentId,
    p_amount_total: session.amount_total,
    p_currency: session.currency,
    p_event_id: event?.id ?? null,
    p_event_type: event?.type ?? null,
    p_payload: event?.payload ?? null,
  });
  // Should be impossible: money for a hold that already moved on. Stripe ignores a repeated refund.
  if (outcome === "refund" && paymentIntentId) await stripe.refund(paymentIntentId);
  return outcome;
}

/**
 * The time is up for one offer. Stripe decides what happens, not our clock:
 * the jacket moves on only after Stripe says the payment page is dead.
 */
async function endWithStripe(db: SupabaseClient, stripe: StripeGateway, offerId: string, sessionId: string) {
  let session: Session;
  try {
    session = await stripe.expireSession(sessionId);
  } catch {
    // It may be paid, already expired, or Stripe may be down. Ask which one. If this fails too,
    // the error goes up, the jacket stays held, and the next check tries again.
    session = await stripe.getSession(sessionId);
  }
  if (session.status === "expired") await call(db, "release_offer", { p_offer_id: offerId });
  else if (session.status === "complete") await recordPayment(db, stripe, session);
  else throw new Error(`session ${sessionId} is still ${session.status}`);
}

/** Makes a payment link for every offer that has none yet. */
export async function sendLinks(db: SupabaseClient, stripe: StripeGateway, dropId: string | null, siteUrl = "http://localhost") {
  const requests = await call<LinkRequest[]>(db, "take_link_requests", { p_drop_id: dropId });
  return runAll(db, requests, async (request) => {
    const session = await stripe.createSession(request);
    await call(db, "save_link", {
      p_offer_id: request.offer_id,
      p_attempt: request.attempt,
      p_session_id: session.id,
      p_session_url: session.url,
      p_site_url: siteUrl,
    });
  });
}

/**
 * The every-minute check. First it looks at the open holds, to find a payment whose message never
 * arrived. Then it ends the holds that are due, and sends links to the next people.
 */
export async function check(db: SupabaseClient, stripe: StripeGateway, dropId: string | null = null, siteUrl?: string) {
  let query = db.from("offers").select("offer_id:id, stripe_session_id").eq("status", "open").is("alert", null);
  if (dropId) query = query.eq("drop_id", dropId);
  const { data: open, error } = await query;
  if (error) throw new Error(`open offers: ${error.message}`);
  const notChecked = await runAll(db, open as { offer_id: string; stripe_session_id: string }[], async (offer) => {
    const session = await stripe.getSession(offer.stripe_session_id);
    if (session.status === "complete") await recordPayment(db, stripe, session);
    if (session.status === "expired") await call(db, "end_hold", { p_offer_id: offer.offer_id });
  });

  const due = await call<{ offer_id: string; stripe_session_id: string }[]>(db, "take_due_offers", { p_drop_id: dropId });
  const notEnded = await runAll(db, due, (offer) => endWithStripe(db, stripe, offer.offer_id, offer.stripe_session_id));
  const notSent = await sendLinks(db, stripe, dropId, siteUrl);
  return { failed: notChecked + notEnded + notSent };
}

/** Runs one job per offer. A failing job never stops the others, and is tried again next minute. */
async function runAll<T extends { offer_id: string }>(db: SupabaseClient, offers: T[], run: (offer: T) => Promise<void>) {
  const failed = await Promise.all(
    offers.map(async (offer) => {
      try {
        await run(offer);
        return 0;
      } catch (error) {
        console.error(`Offer ${offer.offer_id}: ${String(error)}`);
        if (!(error instanceof StripeRefused)) return 1;
        await call(db, "raise_alert", { p_offer_id: offer.offer_id, p_alert: `Stripe said no: ${error.message}` });
        return 0;
      }
    }),
  );
  return failed.reduce<number>((total, one) => total + one, 0);
}
