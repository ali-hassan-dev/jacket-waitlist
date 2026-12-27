import { expect, test } from "vitest";
import { call, check, recordPayment, sendLinks } from "../src/server/settle.ts";
import { FakeStripe, wait } from "./fake-stripe.ts";
import { completed, db, endHold, offersOf, openDrop, repeat, type OfferRow } from "./helpers.ts";

type MoveOn = (stripe: FakeStripe, dropId: string) => Promise<{ failed: number }>;

/** The real code: ask Stripe to shut the payment page, and only then move on. */
const stripeDecides: MoveOn = (stripe, dropId) => check(db, stripe, dropId);

/** The simple version with the bug: our 30 minutes are over, so give the jacket away. */
const ourClockDecides: MoveOn = async (stripe, dropId) => {
  const due = await call<{ offer_id: string }[]>(db, "take_due_offers", { p_drop_id: dropId });
  await Promise.all(due.map((o) => call(db, "release_offer", { p_offer_id: o.offer_id })));
  return { failed: await sendLinks(db, stripe, dropId) };
};

/** The person presses "Pay". If Stripe accepts it, Stripe sends its message twice at once. */
async function buy(stripe: FakeStripe, offer: OfferRow, delayMs: number) {
  await wait(delayMs);
  const session = await stripe.pay(offer.stripe_session_id);
  if (!session) return;
  const event = completed(session);
  await repeat(2, () => recordPayment(db, stripe, session, event));
}

/**
 * 9 people, 3 jackets. Everybody tries to pay around the moment their time runs out.
 * "aim" is how long ending a hold takes on this computer right now. All rounds share and update it, so
 * the race is as close on a busy CI machine as on a fast laptop.
 */
async function playRound(moveOn: MoveOn, aim: { windowMs: number }) {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe, 9);
  let failedChecks = 0;
  for (;;) {
    const open = (await offersOf(dropId)).filter((o) => o.status === "open");
    if (open.length === 0) break;
    const endAll = async () => {
      const start = performance.now();
      await Promise.all(open.map((o) => endHold(o.id)));
      failedChecks += (await moveOn(stripe, dropId)).failed;
      aim.windowMs = performance.now() - start;
    };
    await Promise.all([endAll(), ...open.map((o) => buy(stripe, o, Math.random() * 1.5 * aim.windowMs))]);
  }
  const offers = await offersOf(dropId);
  const paid = offers.filter((o) => o.status === "paid");
  const charged = stripe.charges.map((c) => c.offerId);
  const problems = [
    paid.length > 3 && `sold ${paid.length} jackets`,
    charged.length > 3 && `charged ${charged.length} people for 3 jackets`,
    new Set(charged).size !== charged.length && "charged somebody twice",
    charged.some((id) => !paid.some((o) => o.id === id)) && "charged somebody who has no jacket",
    paid.some((o) => !charged.includes(o.id)) && "gave a jacket to somebody who did not pay",
    stripe.refundCalls > 0 && "needed a refund",
    failedChecks > 0 && "a check failed",
  ].filter((problem) => problem !== false);
  const within5ms = [...stripe.triedToPay].filter(
    ([id, at]) => Math.abs(at - (stripe.triedToExpire.get(id) ?? -Infinity)) <= 5,
  ).length;
  return { problems, within5ms, paymentWon: paid.length, expiryWon: offers.filter((o) => o.status === "expired").length };
}

async function playRounds(rounds: number, moveOn: MoveOn) {
  const results: Awaited<ReturnType<typeof playRound>>[] = [];
  const aim = { windowMs: 60 };
  let left = rounds;
  await repeat(10, async () => {
    while (left-- > 0) results.push(await playRound(moveOn, aim));
  });
  const sum = (pick: (r: (typeof results)[number]) => number) => results.reduce((total, r) => total + pick(r), 0);
  return {
    rounds: results.length,
    broken: results.filter((r) => r.problems.length > 0).length,
    problems: [...new Set(results.flatMap((r) => r.problems))].sort(),
    within5ms: sum((r) => r.within5ms),
    paymentWon: sum((r) => r.paymentWon),
    expiryWon: sum((r) => r.expiryWon),
  };
}

test("7. payment and expiry at the same moment, 200 rounds: never a 4th sale, never a charge without a jacket", async () => {
  const result = await playRounds(200, stripeDecides);
  console.log("Stripe decides:", JSON.stringify(result));
  expect(result).toMatchObject({ rounds: 200, broken: 0, problems: [] });
  // The race only counts if both sides really win sometimes.
  expect(result.paymentWon).toBeGreaterThan(50);
  expect(result.expiryWon).toBeGreaterThan(50);
  expect(result.within5ms).toBeGreaterThan(20);
});

test("8. the same race with 'release on our own clock' charges too many people, so test 7 can catch the bug", async () => {
  const result = await playRounds(40, ourClockDecides);
  console.log("Our clock decides:", JSON.stringify(result));
  expect(result.broken).toBeGreaterThan(20);
  expect(result.problems).toContain("charged somebody who has no jacket");
  expect(result.problems.some((p) => /^charged \d+ people for 3 jackets$/.test(p))).toBe(true);
});
