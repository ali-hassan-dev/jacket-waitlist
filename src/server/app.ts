import { Hono } from "hono";
import { getSignedCookie, setSignedCookie } from "hono/cookie";
import type Stripe from "stripe";
import { call, check, recordPayment } from "./settle.ts";
import { currentDrop, read, replay, shopState, startOver, type Deps, type Offer } from "./shop.ts";

export type { Deps };
export interface ClaimView {
  now: string;
  state: "preparing" | "open" | "checking" | "paid" | "missed";
  person: string;
  jacket: string;
  price_cents: number;
  currency: string;
  hold_until: string | null;
}

/** What one Stripe message means for us. Anything we ignore is still written down. */
async function handleEvent({ db, stripe, siteUrl }: Deps, event: Stripe.Event) {
  const log = (outcome: string) => call(db, "log_event", { p_event_id: event.id, p_type: event.type, p_outcome: outcome });

  if (event.type === "checkout.session.completed" && event.data.object.metadata?.offer_id) {
    return recordPayment(db, stripe, event.data.object, { id: event.id, type: event.type, payload: event });
  }
  if (event.type === "checkout.session.expired" && event.data.object.metadata?.offer_id) {
    const offer = await read<{ drop_id: string } | null>(
      db.from("offers").select("drop_id").eq("stripe_session_id", event.data.object.id).maybeSingle(),
    );
    await log(offer ? "hold_ended" : "ignored_unknown_session");
    if (offer) await check(db, stripe, offer.drop_id, siteUrl); // asks Stripe again before it moves the jacket
    return;
  }
  await log("ignored_not_ours");
}

export function createApp<Env extends object>(makeDeps: (env: Env) => Deps) {
  const app = new Hono<{ Bindings: Env; Variables: { deps: Deps } }>();
  app.use(async (c, next) => {
    c.set("deps", makeDeps(c.env)); // throws on a live key or a missing setting, so nothing works then
    await next();
    c.header("cache-control", "no-store");
  });
  // A 500 also tells Stripe to send its message again.
  app.onError((error, c) => {
    console.error(c.req.method, new URL(c.req.url).pathname.replace(/[0-9a-f]{64}/, "<token>"), String(error));
    return c.json({ error: "The server had a problem. Please try again." }, 500);
  });

  app.post("/api/stripe/webhook", async (c) => {
    const { sdk, webhookSecret } = c.var.deps;
    let event: Stripe.Event;
    try {
      event = await sdk.webhooks.constructEventAsync(await c.req.text(), c.req.header("stripe-signature") ?? "", webhookSecret);
    } catch {
      return c.json({ error: "bad signature" }, 400);
    }
    await handleEvent(c.var.deps, event);
    return c.json({ received: true });
  });

  // The private link. Looking at it changes nothing, because email apps open links by themselves.
  const findClaim = async ({ db }: Deps, token: string) => {
    if (!/^[0-9a-f]{64}$/.test(token)) return null;
    type Row = Offer & { stripe_session_id: string; stripe_session_url: string; waitlist: { name: string }; drops: { name: string; price_cents: number; currency: string } };
    const offer = await read<Row | null>(
      db.from("offers").select("status, hold_until, alert, stripe_session_id, stripe_session_url, waitlist(name), drops(name, price_cents, currency)").eq("token", token).maybeSingle(),
    );
    if (!offer) return null;
    const now = new Date();
    const onTime = offer.status === "open" && !offer.alert && new Date(offer.hold_until!) > now;
    const states = { preparing: "preparing", open: onTime ? "open" : "checking", closing: "checking", paid: "paid", expired: "missed" } as const;
    const view: ClaimView = {
      now: now.toISOString(),
      state: states[offer.status],
      person: offer.waitlist.name,
      jacket: offer.drops.name,
      price_cents: offer.drops.price_cents,
      currency: offer.drops.currency,
      hold_until: offer.hold_until,
    };
    return { view, sessionId: offer.stripe_session_id, payUrl: offer.stripe_session_url };
  };
  app.get("/api/claim/:token", async (c) => {
    const claim = await findClaim(c.var.deps, c.req.param("token"));
    return claim ? c.json(claim.view) : c.json({ error: "We do not know this link." }, 404);
  });
  app.post("/api/claim/:token/pay", async (c) => {
    const claim = await findClaim(c.var.deps, c.req.param("token"));
    if (!claim) return c.json({ error: "We do not know this link." }, 404);
    if (claim.view.state !== "open") return c.json({ error: "This hold is not open any more." }, 409);
    // They may have just paid on another device, and Stripe's message is still on its way to us.
    const { db, stripe } = c.var.deps;
    const session = await stripe.getSession(claim.sessionId);
    if (session.status === "complete") await recordPayment(db, stripe, session);
    if (session.status !== "open") return c.json({ error: "This payment page is already closed. This page updates by itself." }, 409);
    return c.json({ url: claim.payUrl });
  });

  // The shop's view. The cookie is signed with the password, so changing the password logs everybody out.
  app.post("/api/login", async (c) => {
    const { adminPassword, siteUrl } = c.var.deps;
    const body = await c.req.json<{ password?: unknown } | null>().catch(() => null); // anybody can send rubbish here
    if (body?.password !== adminPassword) return c.json({ error: "That password is not right." }, 401);
    await setSignedCookie(c, "shop", "yes", adminPassword, {
      path: "/", httpOnly: true, sameSite: "Strict", secure: siteUrl.startsWith("https:"), maxAge: 12 * 60 * 60,
    });
    return c.json({ message: "Welcome." });
  });
  app.use("/api/admin/*", async (c, next) => {
    if ((await getSignedCookie(c, c.var.deps.adminPassword, "shop")) !== "yes") return c.json({ error: "Please log in." }, 401);
    await next();
  });
  app.get("/api/admin/state", async (c) => c.json(await shopState(c.var.deps.db, await currentDrop(c.var.deps.db))));

  const STRIPE_DOWN = "Stripe did not answer, so the jacket stays held. We try again every minute.";
  app.post("/api/admin/restock", async (c) => {
    const { db, stripe, siteUrl } = c.var.deps;
    const drop = await currentDrop(db);
    if (!drop) return c.json({ error: "Press 'Start over' first to make a line of 50 people." }, 409);
    await call(db, "restock", { p_drop_id: drop.id });
    const { failed } = await check(db, stripe, drop.id, siteUrl);
    return failed ? c.json({ error: STRIPE_DOWN }, 503) : c.json({ message: "3 jackets are back. The first in line have their links." });
  });
  app.post("/api/admin/end-hold/:offerId", async (c) => {
    const { db, stripe, siteUrl } = c.var.deps;
    const drop = await currentDrop(db);
    const offerId = c.req.param("offerId");
    const isId = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(offerId);
    if (!drop || !isId || !(await call<boolean>(db, "end_hold", { p_offer_id: offerId }))) {
      return c.json({ error: "This hold is already over." }, 409);
    }
    const { failed } = await check(db, stripe, drop.id, siteUrl);
    return failed ? c.json({ error: STRIPE_DOWN }, 503) : c.json({ message: "The time is up. We asked Stripe, and it decided." });
  });
  app.post("/api/admin/start-over", async (c) => {
    if (await startOver(c.var.deps)) return c.json({ message: "50 new people are in line." });
    return c.json({ error: "Stripe has not confirmed that the old links are dead, so we did not start over. Try again in a minute." }, 503);
  });
  app.post("/api/admin/replay", async (c) => {
    const drop = await currentDrop(c.var.deps.db);
    const deliver = (body: string, signature: string) =>
      app.request("/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": signature } }, c.env);
    const result = drop && (await replay(c.var.deps, drop.id, deliver));
    if (!result) return c.json({ error: "No Stripe message about a sale has arrived yet." }, 409);
    return c.json({ message: `Received ${result.received} times, sold ${result.sold === 1 ? "once" : `${result.sold} times`}.` });
  });
  return app;
}
