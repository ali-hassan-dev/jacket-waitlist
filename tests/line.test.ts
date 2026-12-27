import { expect, test } from "vitest";
import { call, check } from "../src/server/settle.ts";
import { FakeStripe } from "./fake-stripe.ts";
import { db, endHold, newDrop, offerAt, offersOf, openDrop, repeat, sql } from "./helpers.ts";

test("1. 50 waiting, 3 come back: exactly positions 1, 2 and 3 get links", async () => {
  const dropId = await openDrop(new FakeStripe());
  const offers = await offersOf(dropId);
  expect(offers.map((o) => [o.position, o.unit_no, o.status])).toEqual([
    [1, 1, "open"],
    [2, 2, "open"],
    [3, 3, "open"],
  ]);
  const messages = await sql<{ link: string; minutes: number }>(
    `select m.link, extract(epoch from o.hold_until - m.created_at)::float / 60 as minutes
     from messages m join offers o on o.id = m.offer_id where o.drop_id = $1`,
    [dropId],
  );
  expect(messages).toHaveLength(3);
  expect(new Set(messages.map((m) => m.link)).size).toBe(3);
  for (const { link, minutes } of messages) {
    expect(link).toMatch(/\/claim\/[0-9a-f]{64}$/);
    expect(minutes).toBeCloseTo(30, 1);
  }
  const waiting = await sql("select 1 from waitlist where drop_id = $1 and status = 'waiting'", [dropId]);
  expect(waiting).toHaveLength(47);
});

test("2. '3 jackets came back' 20 times at once: still 3 jackets and 3 offers", async () => {
  const dropId = await newDrop();
  await repeat(20, () => call(db, "restock", { p_drop_id: dropId }));
  expect(await sql("select 1 from units where drop_id = $1", [dropId])).toHaveLength(3);
  expect((await offersOf(dropId)).map((o) => o.position)).toEqual([1, 2, 3]);
});

test("3. person 2 does not pay: person 4 gets that jacket once, person 2 is never offered again", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const second = await offerAt(dropId, 2);
  await endHold(second.id);
  await repeat(5, () => check(db, stripe, dropId));

  let offers = await offersOf(dropId);
  expect(offers.map((o) => [o.position, o.unit_no, o.status])).toEqual([
    [1, 1, "open"],
    [2, 2, "expired"],
    [3, 3, "open"],
    [4, 2, "open"],
  ]);
  expect(offers[1]?.person_status).toBe("missed");
  expect(await call(db, "release_offer", { p_offer_id: second.id })).toBe(false);

  await endHold((await offerAt(dropId, 4)).id);
  await check(db, stripe, dropId);
  offers = await offersOf(dropId);
  expect(offers.map((o) => o.position)).toEqual([1, 2, 3, 4, 5]);
});

test("4. nobody pays: the jackets go down the line to person 50, then stop without an error", async () => {
  const stripe = new FakeStripe(1);
  const dropId = await openDrop(stripe);
  for (let i = 0; i < 20; i++) {
    const open = (await offersOf(dropId)).filter((o) => o.status === "open");
    await Promise.all(open.map((o) => endHold(o.id)));
    expect(await check(db, stripe, dropId)).toEqual({ failed: 0 });
  }
  const offers = await offersOf(dropId);
  expect(offers.map((o) => o.position)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  expect(new Set(offers.map((o) => o.status))).toEqual(new Set(["expired"]));
  expect(stripe.charges).toHaveLength(0);
});

test("a link that arrives too late to give a full 30 minutes is refused, and a new one is made", async () => {
  const stripe = new FakeStripe();
  const dropId = await newDrop(3);
  await call(db, "restock", { p_drop_id: dropId });
  const [request] = await call<{ offer_id: string; attempt: number }[]>(db, "take_link_requests", { p_drop_id: dropId });
  await sql("update offers set link_requested_at = link_requested_at - interval '11 minutes' where drop_id = $1", [dropId]);
  const saved = await call(db, "save_link", {
    p_offer_id: request!.offer_id,
    p_attempt: request!.attempt,
    p_session_id: `cs_late_${request!.offer_id}`,
    p_session_url: "https://checkout.stripe.test/late",
    p_site_url: "http://localhost",
  });
  expect(saved).toBe(false);
  await check(db, stripe, dropId);
  expect((await offersOf(dropId)).map((o) => o.status)).toEqual(["open", "open", "open"]);
  expect([...stripe.sessionForKey.keys()].every((key) => key.endsWith(":2"))).toBe(true);
});

test("starting over: a closed drop hands out no more jackets, and its rows are kept", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const next = { p_name: "Next", p_price_cents: 100, p_currency: "usd", p_people: [], p_previous_drop_id: dropId };
  await call(db, "close_drop", { p_drop_id: dropId });
  await expect(call(db, "start_drop", next)).rejects.toThrow(/still has a live link/);

  await check(db, stripe, dropId);
  expect((await offersOf(dropId)).map((o) => [o.position, o.status])).toEqual([
    [1, "expired"],
    [2, "expired"],
    [3, "expired"],
  ]);
  expect([...stripe.sessions.values()].map((s) => s.status)).toEqual(["expired", "expired", "expired"]);
  const ids = await repeat(5, () => call<string>(db, "start_drop", next));
  expect(new Set(ids).size).toBe(1);
  await expect(call(db, "restock", { p_drop_id: dropId })).rejects.toThrow(/closed/);
});

test("after starting over, an old browser tab cannot bring 3 more jackets back in the old drop", async () => {
  const oldDrop = await newDrop(5);
  const next = { p_name: "Next", p_price_cents: 100, p_currency: "usd", p_people: [], p_previous_drop_id: oldDrop };
  await expect(call(db, "start_drop", next)).rejects.toThrow(/close the old drop first/);
  await call(db, "close_drop", { p_drop_id: oldDrop });
  await call(db, "start_drop", next);
  await expect(call(db, "restock", { p_drop_id: oldDrop })).rejects.toThrow(/closed/);
  expect(await offersOf(oldDrop)).toEqual([]);
});
