import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { expect, test } from "vitest";
import { createApp, type Deps } from "../src/server/app.ts";
import { call, check } from "../src/server/settle.ts";
import { shopState, startOver, replay, type Drop } from "../src/server/shop.ts";
import { createStripe, sessionParams } from "../src/server/stripe-client.ts";
import type { LinkRequest, Session } from "../src/server/stripe-gateway.ts";
import { FakeStripe } from "./fake-stripe.ts";
import { completed, db, endHold, newDrop, offerAt, offersOf, openDrop, sql } from "./helpers.ts";

// The real Stripe library signs and checks the messages. No request leaves this computer.
const sdk = createStripe("sk_test_not_a_real_key");
const WEBHOOK_SECRET = "whsec_only_for_tests";

const deps = (stripe: FakeStripe, change: Partial<Deps> = {}): Deps => ({
  db,
  stripe,
  sdk,
  webhookSecret: WEBHOOK_SECRET,
  adminPassword: "test password",
  siteUrl: "http://localhost",
  ...change,
});

const post = (d: Deps, body: string, signature: string) =>
  createApp(() => d).request("/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": signature } });

async function send(d: Deps, event: { id: string; type: string; session: Partial<Session> & { id: string } }) {
  const body = JSON.stringify({ id: event.id, object: "event", type: event.type, data: { object: event.session } });
  return post(d, body, await sdk.webhooks.generateTestHeaderStringAsync({ payload: body, secret: WEBHOOK_SECRET }));
}
const eventRow = async (id: string) =>
  (await sql<{ outcome: string; times_received: number }>("select outcome, times_received from stripe_events where id = $1", [id]))[0];
const pay = async (stripe: FakeStripe, sessionId: string) => (await stripe.pay(sessionId))!;
const makeDue = (dropId: string) => sql("update offers set hold_until = clock_timestamp() - interval '1 second' where drop_id = $1 and status = 'open'", [dropId]);

test("9. Stripe is down when a hold ends: the jacket is not given away, and it moves on when Stripe is back", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  await endHold((await offerAt(dropId, 1)).id);
  stripe.down = true;
  expect((await check(db, stripe, dropId)).failed).toBeGreaterThan(0);
  expect((await offersOf(dropId)).map((o) => [o.position, o.status])).toEqual([[1, "closing"], [2, "open"], [3, "open"]]);
  stripe.down = false;
  expect(await check(db, stripe, dropId)).toEqual({ failed: 0 });
  expect((await offerAt(dropId, 1)).status).toBe("expired");
  expect((await offerAt(dropId, 4)).status).toBe("open");
});

test("10. the server dies after creating a session and before saving it: the person still gets one working link", async () => {
  const stripe = new FakeStripe();
  const dropId = await newDrop(1);
  await call(db, "restock", { p_drop_id: dropId });
  const [request] = await call<LinkRequest[]>(db, "take_link_requests", { p_drop_id: dropId });
  const lost = await stripe.createSession(request!); // and here the server dies
  await check(db, stripe, dropId);
  expect(await offerAt(dropId, 1)).toMatchObject({ status: "open", stripe_session_id: lost.id });
  expect(stripe.sessions.size).toBe(1);
});

test("10b. the same, but the server is back only after 5 minutes: a new session, and the lost one is never shown", async () => {
  const stripe = new FakeStripe();
  const dropId = await newDrop(1);
  await call(db, "restock", { p_drop_id: dropId });
  const [request] = await call<LinkRequest[]>(db, "take_link_requests", { p_drop_id: dropId });
  const lost = await stripe.createSession(request!);
  await sql("update offers set link_requested_at = link_requested_at - interval '6 minutes' where drop_id = $1", [dropId]);
  await check(db, stripe, dropId);
  const offer = await offerAt(dropId, 1);
  expect(offer.status).toBe("open");
  expect(offer.stripe_session_id).not.toBe(lost.id);
  expect(stripe.sessions.size).toBe(2);
});

test("11. the webhook never arrives: the sale is recorded by the next check, before the 30 minutes end", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  await pay(stripe, (await offerAt(dropId, 2)).stripe_session_id);
  expect(await check(db, stripe, dropId)).toEqual({ failed: 0 });
  expect(await offerAt(dropId, 2)).toMatchObject({ status: "paid", person_status: "purchased" });
  expect(await offersOf(dropId)).toHaveLength(3);
});

test("Stripe shut the page by itself: the jacket still moves on, with or without its message", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const [first, second] = [await offerAt(dropId, 1), await offerAt(dropId, 2)];
  await stripe.expireSession(first.stripe_session_id);
  await check(db, stripe, dropId);
  expect((await offerAt(dropId, 4)).unit_no).toBe(first.unit_no);

  const session = await stripe.expireSession(second.stripe_session_id);
  const id = `evt_test_${crypto.randomUUID()}`;
  expect((await send(deps(stripe), { id, type: "checkout.session.expired", session })).status).toBe(200);
  expect((await offerAt(dropId, 5)).unit_no).toBe(second.unit_no);
  expect((await eventRow(id))?.outcome).toBe("hold_ended");
});

test("12. a bad signature gets 400 and nothing is written", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const session = await pay(stripe, (await offerAt(dropId, 1)).stripe_session_id);
  const { id } = completed(session);
  const body = JSON.stringify({ id, object: "event", type: "checkout.session.completed", data: { object: session } });
  const signature = await sdk.webhooks.generateTestHeaderStringAsync({ payload: body, secret: "whsec_wrong" });
  expect((await post(deps(stripe), body, signature)).status).toBe(400);
  expect((await post(deps(stripe), body, "")).status).toBe(400);
  const good = await sdk.webhooks.generateTestHeaderStringAsync({ payload: body, secret: WEBHOOK_SECRET });
  expect((await post(deps(stripe), body.replace("12000", "12001"), good)).status).toBe(400);
  expect(await eventRow(id)).toBeUndefined();
  expect((await offerAt(dropId, 1)).status).toBe("open");
});

test("12. a database error gets 500, nothing is half saved, and Stripe's retry records the sale", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const session = await pay(stripe, (await offerAt(dropId, 1)).stripe_session_id);
  const event = { ...completed(session), session };
  const broken = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    global: { fetch: () => Promise.reject(new Error("database is down")) },
  });
  expect((await send(deps(stripe, { db: broken }), event)).status).toBe(500);

  // The worse case: the database fails at the last step, after the event id and the sale were written.
  const [person] = await sql<{ id: string }>("select id from waitlist where drop_id = $1 and position = 1", [dropId]);
  await sql(`alter table waitlist add constraint break_for_test check (id <> '${person!.id}' or status <> 'purchased') not valid`);
  expect((await send(deps(stripe), event)).status).toBe(500);
  await sql("alter table waitlist drop constraint break_for_test");
  expect(await eventRow(event.id)).toBeUndefined();
  expect((await offerAt(dropId, 1)).status).toBe("open");

  expect((await send(deps(stripe), event)).status).toBe(200);
  expect((await offerAt(dropId, 1)).status).toBe("paid");
  expect(await eventRow(event.id)).toEqual({ outcome: "sold", times_received: 1 });
});

test("14. a refund that fails gets 500, and Stripe's retry sends the money back", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const offer = await offerAt(dropId, 1);
  await endHold(offer.id);
  await check(db, stripe, dropId);
  const session: Session = { ...(await stripe.getSession(offer.stripe_session_id)), status: "complete", payment_status: "paid", payment_intent: `pi_test_${offer.id}` };
  const event = { ...completed(session), session };
  stripe.down = true;
  expect((await send(deps(stripe), event)).status).toBe(500);
  stripe.down = false;
  expect((await send(deps(stripe), event)).status).toBe(200);
  expect([...stripe.refunds]).toEqual([`pi_test_${offer.id}`]);
});

test("messages that are not about our jackets get 200, change nothing, and are written down", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const session = await stripe.getSession((await offerAt(dropId, 1)).stripe_session_id);
  for (const [type, change, outcome] of [
    ["payment_intent.succeeded", {}, "ignored_not_ours"],
    ["checkout.session.completed", { id: "cs_other_app", metadata: {} }, "ignored_not_ours"],
    ["checkout.session.completed", { id: "cs_other_database", payment_status: "paid" as const }, "ignored_unknown_session"],
    ["checkout.session.expired", { id: "cs_other_database" }, "ignored_unknown_session"],
  ] as const) {
    const id = `evt_test_${crypto.randomUUID()}`;
    expect((await send(deps(stripe), { id, type, session: { ...session, ...change } as Session })).status).toBe(200);
    expect((await eventRow(id))?.outcome, type).toBe(outcome);
  }
  expect((await offersOf(dropId)).map((o) => o.status)).toEqual(["open", "open", "open"]);
  expect(stripe.refundCalls).toBe(0);
});

test("the private link: looking changes nothing, and the pay button works only while the hold is open", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const app = createApp(() => deps(stripe));
  const [row] = await sql<{ token: string }>("select token from offers where drop_id = $1 limit 1", [dropId]);
  const offerId = (await sql<{ id: string }>("select id from offers where token = $1", [row!.token]))[0]!.id;
  const look = async () => {
    const response = await app.request(`/api/claim/${row!.token}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()) as { state: string };
  };
  const press = () => app.request(`/api/claim/${row!.token}/pay`, { method: "POST" });

  expect((await look()).state).toBe("open");
  const urls = await Promise.all([press(), press()].map(async (r) => ((await (await r).json()) as { url: string }).url));
  expect(new Set(urls).size).toBe(1);
  expect(urls[0]).toMatch(/^https:\/\/checkout\.stripe\.test\//);

  await makeDue(dropId);
  expect((await look()).state).toBe("checking");
  expect((await press()).status).toBe(409);
  expect((await sql<{ status: string }>("select status from offers where id = $1", [offerId]))[0]?.status).toBe("open");
  await check(db, stripe, dropId);
  expect((await look()).state).toBe("missed");
  expect((await press()).status).toBe(409);
  for (const bad of ["x", "0".repeat(64)]) expect((await app.request(`/api/claim/${bad}`)).status).toBe(404);
});

test("the shop's view needs the password", async () => {
  const app = createApp(() => deps(new FakeStripe()));
  for (const [path, method] of [["state", "GET"], ["restock", "POST"], ["start-over", "POST"], ["replay", "POST"], [`end-hold/${crypto.randomUUID()}`, "POST"]]) {
    expect((await app.request(`/api/admin/${path}`, { method })).status, path).toBe(401);
  }
  const login = (password: string) => app.request("/api/login", { method: "POST", body: JSON.stringify({ password }) });
  expect((await login("wrong")).status).toBe(401);
  const cookie = (await login("test password")).headers.get("set-cookie")!;
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/SameSite=Strict/);
  expect(cookie).not.toContain("test password");
  expect((await app.request("/api/admin/state", { headers: { cookie: cookie.split(";")[0]! } })).status).toBe(200);
  expect((await app.request("/api/admin/state", { headers: { cookie: "shop=yes.forged" } })).status).toBe(401);
});

const dropRow = async (id: string) => (await db.from("drops").select("*, units(unit_no)").eq("id", id).single()).data as Drop;

test("the shop's view shows who holds each jacket, and counts only real sales", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe, 5);
  const session = await pay(stripe, (await offerAt(dropId, 1)).stripe_session_id);
  await send(deps(stripe), { ...completed(session), session });
  await endHold((await offerAt(dropId, 2)).id);
  await check(db, stripe, dropId);

  const { people, counts, drop } = await shopState(db, await dropRow(dropId));
  expect(drop?.units).toHaveLength(3);
  expect(people.map((p) => [p.position, p.status, p.offer?.units.unit_no, p.offer?.status])).toEqual([
    [1, "purchased", 1, "paid"],
    [2, "missed", 2, "expired"],
    [3, "offered", 3, "open"],
    [4, "offered", 2, "open"],
    [5, "waiting", undefined, undefined],
  ]);
  expect(people[0]?.offer?.messages?.link).toMatch(/\/claim\/[0-9a-f]{64}$/);
  expect(counts).toMatchObject({ sold: 1, charged: 1 });
});

test("starting over waits until Stripe has shut every old link", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  stripe.down = true;
  expect(await startOver(deps(stripe), dropId)).toBeNull();
  stripe.down = false;
  const next = await startOver(deps(stripe), dropId);
  expect([...stripe.sessions.values()].map((s) => s.status)).toEqual(["expired", "expired", "expired"]);
  const people = await sql("select 1 from waitlist where drop_id = $1", [next]);
  expect(people).toHaveLength(50);
});

test("sending the last message 20 more times goes through the real webhook and sells nothing more", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const session = await pay(stripe, (await offerAt(dropId, 1)).stripe_session_id);
  const since = new Date(Date.now() - 1000).toISOString();
  await send(deps(stripe), { ...completed(session), session });
  const result = await replay(deps(stripe), since, (body, signature) => post(deps(stripe), body, signature));
  expect(result).toMatchObject({ accepted: 20, sold: 1 });
  expect((await offersOf(dropId)).filter((o) => o.status === "paid")).toHaveLength(1);
});

test("16. a live Stripe key: the app refuses to start", () => {
  for (const key of ["sk_live_abc", "rk_live_abc", "", "whsec_abc"]) {
    expect(() => createStripe(key)).toThrow(/must be a test key/);
  }
  expect(createStripe("rk_test_abc")).toBeInstanceOf(Stripe);
});

test("the request to Stripe: card only, our price, and Stripe's own limit 40 minutes after the request", () => {
  const request: LinkRequest = {
    offer_id: "offer", token: "token", attempt: 1, link_requested_at: "2026-12-27T10:00:00.900Z",
    price_cents: 12000, currency: "usd", drop_name: "Jacket", email: "person1@example.com",
  };
  const params = sessionParams(request, "https://shop.example");
  expect(params).toEqual(sessionParams(request, "https://shop.example"));
  expect(params).toMatchObject({
    mode: "payment",
    allowed_payment_method_types: ["card"],
    adaptive_pricing: { enabled: false },
    expires_at: Date.parse("2026-12-27T10:40:00Z") / 1000,
    metadata: { offer_id: "offer" },
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 12000 } }],
  });
});
