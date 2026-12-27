import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { call, check } from "./settle.ts";
import type { StripeGateway } from "./stripe-gateway.ts";

/** Everything the server needs. The tests pass a fake Stripe here. */
export interface Deps {
  db: SupabaseClient;
  stripe: StripeGateway;
  sdk: Stripe; // only used to sign and check webhook messages
  webhookSecret: string;
  adminPassword: string;
  siteUrl: string;
}

export interface Offer {
  id: string;
  status: "preparing" | "open" | "closing" | "paid" | "expired";
  hold_until: string | null;
  alert: string | null;
  charged_cents: number | null;
  units: { unit_no: number };
  messages: { link: string; body: string; created_at: string } | null;
}
export interface Person {
  id: string;
  position: number;
  name: string;
  email: string;
  status: "waiting" | "offered" | "purchased" | "missed";
  offer: Offer | null; // one offer per person, ever
}
export interface Drop {
  id: string;
  name: string;
  price_cents: number;
  currency: string;
  created_at: string;
  units: { unit_no: number }[];
}
export interface ShopState {
  now: string;
  drop: Drop | null;
  people: Person[];
  counts: { sold: number; charged: number; received: number; used: number };
}

/** Reads from the database. supabase-js returns errors instead of throwing them, so we throw here. */
export async function read<T>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new Error(`read: ${error.message}`);
  return data as T;
}

export const currentDrop = (db: SupabaseClient, shop = "main") =>
  read<Drop | null>(
    db.from("drops").select("*, units(unit_no)").eq("shop", shop).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  );

export async function shopState(db: SupabaseClient, drop: Drop | null): Promise<ShopState> {
  const now = new Date().toISOString();
  if (!drop) return { now, drop, people: [], counts: { sold: 0, charged: 0, received: 0, used: 0 } };
  const [rows, events] = await Promise.all([
    read<(Omit<Person, "offer"> & { offers: Offer[] })[]>(
      db
        .from("waitlist")
        .select("id, position, name, email, status, offers(id, status, hold_until, alert, charged_cents, units(unit_no), messages(link, body, created_at))")
        .eq("drop_id", drop.id)
        .order("position"),
    ),
    read<{ outcome: string; times_received: number }[]>(
      db.from("stripe_events").select("outcome, times_received").gte("received_at", drop.created_at),
    ),
  ]);
  // The database sends a list, but there is only one offer per person, ever.
  const people = rows.map(({ offers, ...person }) => ({ ...person, offer: offers[0] ?? null }));
  const offers = people.flatMap((person) => person.offer ?? []);
  return {
    now,
    drop,
    people,
    counts: {
      sold: offers.filter((offer) => offer.status === "paid").length,
      charged: offers.filter((offer) => offer.charged_cents !== null).length,
      received: events.reduce((total, event) => total + event.times_received, 0),
      used: events.filter((event) => ["sold", "already_sold"].includes(event.outcome)).length,
    },
  };
}

const FIRST = ["Maya", "Omar", "Lena", "Tariq", "Nora", "Felix", "Aisha", "Jonas", "Priya", "Sam"];
const LAST = ["Haddad", "Lindqvist", "Okafor", "Moreau", "Tanaka"];
export const FIFTY_PEOPLE = Array.from({ length: 50 }, (_, i) => {
  const [first, last] = [FIRST[i % 10]!, LAST[(i + Math.floor(i / 10)) % 5]!];
  return { name: `${first} ${last}`, email: `${first}.${last}@example.com`.toLowerCase() };
});

/** Closes the old sale, waits until Stripe has shut every old payment page, and only then makes a new line. */
export async function startOver({ db, stripe, siteUrl }: Deps, shop = "main") {
  const old = await currentDrop(db, shop);
  if (old) {
    await call(db, "close_drop", { p_drop_id: old.id });
    if ((await check(db, stripe, old.id, siteUrl)).failed > 0) return null;
  }
  return call<string>(db, "start_drop", {
    p_name: "Waxed canvas jacket",
    p_price_cents: 12_000,
    p_currency: "usd",
    p_people: FIFTY_PEOPLE,
    p_shop: shop,
  });
}

/** Signs the last message about a sale in this drop again, and delivers it 20 more times at once. */
export async function replay(
  { db, sdk, webhookSecret }: Deps,
  dropId: string,
  deliver: (body: string, signature: string) => Response | Promise<Response>,
) {
  const paid = await read<{ stripe_session_id: string }[]>(db.from("offers").select("stripe_session_id").eq("drop_id", dropId).eq("status", "paid"));
  const last = await read<{ id: string; payload: { data: { object: { id: string } } } } | null>(
    db
      .from("stripe_events")
      .select("id, payload")
      .in("outcome", ["sold", "already_sold"]) // our own check may have recorded the sale before the message came
      .in("payload->data->object->>id", paid.map((offer) => offer.stripe_session_id))
      .order("received_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  );
  if (!last) return null;
  const body = JSON.stringify(last.payload);
  const signature = await sdk.webhooks.generateTestHeaderStringAsync({ payload: body, secret: webhookSecret });
  const answers = await Promise.all(Array.from({ length: 20 }, () => deliver(body, signature)));
  const [{ times_received: received }, sales] = await Promise.all([
    read<{ times_received: number }>(db.from("stripe_events").select("times_received").eq("id", last.id).single()),
    read<unknown[]>(db.from("offers").select("id").eq("stripe_session_id", last.payload.data.object.id).eq("status", "paid")),
  ]);
  return { accepted: answers.filter((answer) => answer.ok).length, received, sold: sales.length };
}
