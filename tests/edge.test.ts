// Rare moments and rough visitors: things that hardly ever happen, until they do.
import { expect, test } from "vitest";
import { createApp, type Deps } from "../src/server/app.ts";
import { call, check, recordPayment } from "../src/server/settle.ts";
import { startOver } from "../src/server/shop.ts";
import { createStripe } from "../src/server/stripe-client.ts";
import { clock, secondsLeft } from "../src/web/api.ts";
import { FakeStripe } from "./fake-stripe.ts";
import { completed, db, endHold, newDrop, offerAt, offersOf, openDrop, repeat, shopOf, sql } from "./helpers.ts";

const sdk = createStripe("sk_test_not_a_real_key");
const deps = (stripe: FakeStripe): Deps => ({
  db, stripe, sdk, webhookSecret: "whsec_only_for_tests", adminPassword: "test password", siteUrl: "http://localhost",
});
const paidIn = async (dropId: string) => (await offersOf(dropId)).filter((o) => o.status === "paid").map((o) => o.position);

test("fewer people than jackets: everybody gets one link, and the spare jackets wait without an error", async () => {
  for (const people of [0, 1, 2]) {
    const stripe = new FakeStripe();
    const dropId = await openDrop(stripe, people);
    expect(await check(db, stripe, dropId)).toEqual({ failed: 0 });
    expect(await offersOf(dropId)).toHaveLength(people);
    expect(await sql("select 1 from units where drop_id = $1", [dropId])).toHaveLength(3);
  }
});

test("all 3 are sold: the other 47 people never get a link, whatever is clicked", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  for (const offer of await offersOf(dropId)) await stripe.pay(offer.stripe_session_id);
  await check(db, stripe, dropId);
  for (let i = 0; i < 3; i++) {
    await call(db, "restock", { p_drop_id: dropId });
    await check(db, stripe, dropId);
  }
  expect(await paidIn(dropId)).toEqual([1, 2, 3]);
  expect(await offersOf(dropId)).toHaveLength(3);
});

test("20 minute checks at the same moment: each jacket moves on once, with one payment page per person", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  for (const offer of await offersOf(dropId)) await endHold(offer.id);
  await repeat(20, () => check(db, stripe, dropId));
  await check(db, stripe, dropId);
  expect((await offersOf(dropId)).map((o) => [o.position, o.status])).toEqual([
    [1, "expired"], [2, "expired"], [3, "expired"], [4, "open"], [5, "open"], [6, "open"],
  ]);
  expect(stripe.sessions.size).toBe(6);
});

test("somebody pays while the shop starts over, 30 rounds: they get their jacket, or they are not charged", async () => {
  let charged = 0;
  for (let batch = 0; batch < 3; batch++) {
    await repeat(10, async () => {
      const stripe = new FakeStripe();
      const dropId = await openDrop(stripe, 5);
      const offers = await offersOf(dropId);
      const shop = await shopOf(dropId);
      await Promise.all([startOver(deps(stripe), shop), ...offers.map((o) => stripe.pay(o.stripe_session_id))]);
      await startOver(deps(stripe), shop); // the owner clicks again if the first click was refused
      const chargedOffers = stripe.charges.map((c) => c.offerId).sort();
      const paidOffers = (await offersOf(dropId)).filter((o) => o.status === "paid").map((o) => o.id).sort();
      expect(paidOffers).toEqual(chargedOffers);
      expect(await sql("select 1 from drops where shop = $1 and closed_at is null", [shop])).toHaveLength(1);
      charged += chargedOffers.length;
    });
  }
  expect(charged).toBeGreaterThan(0);
});

test("the message about a payment comes a day late, after the sale was closed: the sale still counts once", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const session = (await stripe.pay((await offerAt(dropId, 1)).stripe_session_id))!;
  await startOver(deps(stripe), await shopOf(dropId)); // finds the payment by asking Stripe
  expect(await paidIn(dropId)).toEqual([1]);
  expect(await recordPayment(db, stripe, session, completed(session))).toBe("already_sold");
  expect(await paidIn(dropId)).toEqual([1]);
  expect(stripe.refundCalls).toBe(0);
});

test("a real Stripe message caught by somebody and sent again 10 minutes later is refused", async () => {
  const body = JSON.stringify({ id: `evt_test_${crypto.randomUUID()}`, object: "event", type: "payment_intent.succeeded", data: { object: {} } });
  const send = async (secondsOld: number) => {
    const timestamp = Math.floor(Date.now() / 1000) - secondsOld;
    const signature = await sdk.webhooks.generateTestHeaderStringAsync({ payload: body, secret: "whsec_only_for_tests", timestamp });
    return (await createApp(() => deps(new FakeStripe())).request("/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": signature } })).status;
  };
  expect(await send(600)).toBe(400);
  expect(await send(0)).toBe(200);
});

test("Stripe is down when somebody presses Pay: a clear error, nothing is charged, and the next press works", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const [row] = await sql<{ token: string }>("select token from offers where drop_id = $1 limit 1", [dropId]);
  const press = () => createApp(() => deps(stripe)).request(`/api/claim/${row!.token}/pay`, { method: "POST" });
  stripe.down = true;
  const refused = await press();
  expect(refused.status).toBe(500);
  expect(await refused.json()).toEqual({ error: "The server had a problem. Please try again." });
  stripe.down = false;
  expect((await press()).status).toBe(200);
  expect(stripe.charges).toEqual([]);
});

test("rough input is refused with a 4xx answer, never with a crash", async () => {
  const app = createApp(() => deps(new FakeStripe()));
  for (const body of ["", "not json", "null", "[]", "5", '{"password":null}', '{"password":["test password"]}', '{"password":{"$ne":""}}']) {
    const status = (await app.request("/api/login", { method: "POST", body })).status;
    expect([400, 401], `login with ${body || "nothing"}`).toContain(status);
  }
  const { headers } = await app.request("/api/login", { method: "POST", body: JSON.stringify({ password: "test password" }) });
  const cookie = headers.get("set-cookie")!.split(";")[0]!;
  for (const id of ["1", "' or 1=1 --", "%00", crypto.randomUUID()]) {
    const status = (await app.request(`/api/admin/end-hold/${encodeURIComponent(id)}`, { method: "POST", headers: { cookie } })).status;
    expect(status, `end-hold with ${id}`).toBeGreaterThanOrEqual(400);
    expect(status, `end-hold with ${id}`).toBeLessThan(500);
  }
  for (const token of ["' or 1=1 --", "../admin/state", "F".repeat(64), "a".repeat(5000)]) {
    expect((await app.request(`/api/claim/${encodeURIComponent(token)}`)).status, `link ${token.slice(0, 20)}`).toBe(404);
  }
});

test("names and emails with quotes, other alphabets and code in them are kept as plain text", async () => {
  const names = [`Zoë O'Brien "Z"`, "علی حسن", "<script>alert(1)</script>", "'); drop table offers; --"];
  const dropId = await newDrop(1);
  const shop = await shopOf(dropId);
  await call(db, "close_drop", { p_drop_id: dropId });
  const next = await call<string>(db, "start_drop", {
    p_shop: shop, p_name: "Test jacket", p_price_cents: 12_000, p_currency: "usd",
    p_people: names.map((name, i) => ({ name, email: `odd+${i}@example.com` })),
  });
  const rows = await sql<{ name: string }>("select name from waitlist where drop_id = $1 order by position", [next]);
  expect(rows.map((r) => r.name)).toEqual(names);
});

test("the same email twice in the line is refused, also in capital letters", async () => {
  const people = [{ name: "Maya", email: "maya@example.com" }, { name: "Maya", email: "MAYA@example.com" }];
  const start = call(db, "start_drop", { p_shop: `${process.env.TEST_SHOP} twice`, p_name: "Test jacket", p_price_cents: 12_000, p_currency: "usd", p_people: people });
  await expect(start).rejects.toThrow(/one_place_per_email/);
});

test("the countdown never shows more time than there is, and never goes below zero", () => {
  const start = Date.parse("2026-12-28T10:00:00Z");
  const shown = (until: string) => clock(secondsLeft(until, start));
  expect(shown("2026-12-28T10:30:00.040Z")).toBe("30:00"); // the database's clock is a few milliseconds ahead
  expect(shown("2026-12-28T10:00:59.900Z")).toBe("0:59");
  expect(shown("2026-12-28T09:59:00Z")).toBe("0:00");
});
