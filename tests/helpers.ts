import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";
import { call, check, type StripeEvent } from "../src/server/settle.ts";
import type { Session, StripeGateway } from "../src/server/stripe-gateway.ts";

/** The same client the server uses: the secret key, through the real API. */
export const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
  auth: { persistSession: false },
});

/** A direct connection as the owner. Only for looking at results and for moving the clock. */
const pool = new pg.Pool({ connectionString: process.env.DB_URL, max: 3, allowExitOnIdle: true });
export async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  return (await pool.query<T>(text, values)).rows;
}

export const PRICE = 12_000;
export const repeat = <T>(times: number, run: (i: number) => Promise<T>) =>
  Promise.all(Array.from({ length: times }, (_, i) => run(i)));

/** Every test gets its own shop and its own line, so tests can run side by side. */
export const newShop = () => `${process.env.TEST_SHOP} ${randomUUID()}`;
export const shopOf = async (dropId: string) => (await sql<{ shop: string }>("select shop from drops where id = $1", [dropId]))[0]!.shop;
export const newDrop = (people = 50, shop = newShop()) =>
  call<string>(db, "start_drop", {
    p_shop: shop,
    p_name: "Test jacket",
    p_price_cents: PRICE,
    p_currency: "usd",
    p_people: Array.from({ length: people }, (_, i) => ({
      name: `Person ${i + 1}`,
      email: `person${i + 1}@example.com`,
    })),
  });

export interface OfferRow extends pg.QueryResultRow {
  id: string;
  position: number;
  unit_no: number;
  status: string;
  person_status: string;
  stripe_session_id: string;
  alert: string | null;
}

export const offersOf = (dropId: string) =>
  sql<OfferRow>(
    `select o.id, w.position, u.unit_no, o.status, w.status as person_status, o.stripe_session_id, o.alert
     from offers o join waitlist w on w.id = o.waitlist_id join units u on u.id = o.unit_id
     where o.drop_id = $1 order by w.position`,
    [dropId],
  );

export const offerAt = async (dropId: string, position: number) => {
  const offer = (await offersOf(dropId)).find((o) => o.position === position);
  if (!offer) throw new Error(`position ${position} has no offer`);
  return offer;
};

/** A drop where the jackets are back and the first three people have their links. */
export async function openDrop(stripe: StripeGateway, people = 50) {
  const dropId = await newDrop(people);
  await call(db, "restock", { p_drop_id: dropId });
  await check(db, stripe, dropId);
  return dropId;
}

/** The time is up for this offer. Nothing else happens until the check runs. */
export const endHold = (offerId: string) => call<boolean>(db, "end_hold", { p_offer_id: offerId });

export const completed = (session: Session): StripeEvent => ({
  id: `evt_test_${randomUUID()}`,
  type: "checkout.session.completed",
  payload: { data: { object: session } },
});
