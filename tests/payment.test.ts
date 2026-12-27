import { expect, test } from "vitest";
import { call, check, recordPayment } from "../src/server/settle.ts";
import { FakeStripe } from "./fake-stripe.ts";
import { completed, db, endHold, offerAt, offersOf, openDrop, PRICE, repeat, sql } from "./helpers.ts";

const sold = async (dropId: string) => (await offersOf(dropId)).filter((o) => o.status === "paid").length;
const eventRow = async (id: string) =>
  (await sql<{ times_received: number; outcome: string }>("select times_received, outcome from stripe_events where id = $1", [id]))[0];

async function paidSession() {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const offer = await offerAt(dropId, 1);
  const session = await stripe.pay(offer.stripe_session_id);
  return { stripe, dropId, offer, session: session! };
}

test("5. the same Stripe event 20 times at once: one sale, received 20 times", async () => {
  const { stripe, dropId, session } = await paidSession();
  const event = completed(session);
  const outcomes = await repeat(20, () => recordPayment(db, stripe, session, event));
  expect(new Set(outcomes)).toEqual(new Set(["sold"]));
  expect(await sold(dropId)).toBe(1);
  expect((await offerAt(dropId, 1)).person_status).toBe("purchased");
  expect(await eventRow(event.id)).toEqual({ times_received: 20, outcome: "sold" });
});

test("6. two different events for the same session: one sale", async () => {
  const { stripe, dropId, session } = await paidSession();
  const outcomes = await repeat(2, () => recordPayment(db, stripe, session, completed(session)));
  expect(outcomes.sort()).toEqual(["already_sold", "sold"]);
  expect(await sold(dropId)).toBe(1);
  expect(stripe.refundCalls).toBe(0);
});

test("13. wrong amount or currency: no sale, an alert, and the jacket is not given away", async () => {
  for (const wrong of [{ amount_total: PRICE - 1 }, { currency: "eur" }, { amount_total: null }]) {
    const { stripe, dropId, offer, session } = await paidSession();
    const event = completed(session);
    expect(await recordPayment(db, stripe, { ...session, ...wrong }, event)).toBe("wrong_amount");
    await endHold(offer.id);
    await check(db, stripe, dropId);
    const offers = await offersOf(dropId);
    expect(offers).toHaveLength(3);
    expect(offers[0]?.status).toBe("open");
    expect(offers[0]?.alert).toMatch(/expected 12000 usd/);
    expect((await eventRow(event.id))?.outcome).toBe("wrong_amount");
  }
});

test("a session that is not paid, not ours, or names another offer sells nothing and is logged", async () => {
  const { stripe, dropId, session } = await paidSession();
  const cases = [
    [{ payment_status: "unpaid" as const }, "ignored_not_paid"],
    [{ id: "cs_test_somebody_else" }, "ignored_unknown_session"],
    [{ metadata: { offer_id: (await offerAt(dropId, 2)).id } }, "ignored_wrong_offer"],
    [{ metadata: null }, "ignored_wrong_offer"],
  ] as const;
  for (const [change, outcome] of cases) {
    const event = completed(session);
    expect(await recordPayment(db, stripe, { ...session, ...change }, event)).toBe(outcome);
    expect(await eventRow(event.id)).toEqual({ times_received: 1, outcome });
  }
  expect(await sold(dropId)).toBe(0);
});

test("14. money for an expired offer: no 4th sale, an alert, one refund even if called 20 times", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const late = await offerAt(dropId, 1);
  await endHold(late.id);
  await check(db, stripe, dropId);
  for (const position of [2, 3, 4]) {
    const session = await stripe.pay((await offerAt(dropId, position)).stripe_session_id);
    await recordPayment(db, stripe, session!, completed(session!));
  }
  expect(await sold(dropId)).toBe(3);

  // Our design makes this impossible, so the test has to invent the paid session.
  const impossible = { ...(await stripe.getSession(late.stripe_session_id)) };
  Object.assign(impossible, { status: "complete", payment_status: "paid", payment_intent: "pi_test_late" });
  const event = completed(impossible);
  const outcomes = await repeat(20, () => recordPayment(db, stripe, impossible, event));
  expect(new Set(outcomes)).toEqual(new Set(["refund"]));
  expect(await sold(dropId)).toBe(3);
  expect((await offerAt(dropId, 1)).alert).toMatch(/refund/);
  expect([...stripe.refunds]).toEqual(["pi_test_late"]);
});

test("a paid or expired offer can never move again, not even by hand in the database", async () => {
  const { stripe, dropId, offer, session } = await paidSession();
  await recordPayment(db, stripe, session, completed(session));
  await expect(sql("update offers set status = 'closing' where id = $1", [offer.id])).rejects.toThrow(/cannot move/);
  await expect(sql("insert into units (drop_id, unit_no) values ($1, 4)", [dropId])).rejects.toThrow(/check constraint/);
  await expect(
    sql("insert into offers (drop_id, unit_id, waitlist_id) select drop_id, unit_id, (select id from waitlist where drop_id = $2 and position = 9) from offers where id = $1", [offer.id, dropId]),
  ).rejects.toThrow(/one_live_offer_per_unit/);
  expect(await call(db, "end_hold", { p_offer_id: offer.id })).toBe(false);
});
