// Written by a reviewer who tried to break the app. Every test here fails because of a real problem.
import Stripe from "stripe";
import { expect, test, vi } from "vitest";
import { createApp, type Deps } from "../src/server/app.ts";
import { call, check } from "../src/server/settle.ts";
import { replay, startOver } from "../src/server/shop.ts";
import { createStripe } from "../src/server/stripe-client.ts";
import type { LinkRequest, Session } from "../src/server/stripe-gateway.ts";
import { FakeStripe } from "./fake-stripe.ts";
import { completed, db, offerAt, offersOf, openDrop, sql } from "./helpers.ts";

const sdk = createStripe("sk_test_not_a_real_key");
const deps = (stripe: FakeStripe): Deps => ({
  db, stripe, sdk, webhookSecret: "whsec_only_for_tests", adminPassword: "test password", siteUrl: "http://localhost",
});
const tokenOf = async (offerId: string) => (await sql<{ token: string }>("select token from offers where id = $1", [offerId]))[0]!.token;

/** "Start over" gives its sale the real name. This gives it the name of this test run, so tests/clean-up.ts takes it away. */
const markAsTest = (dropId: string | null) => sql("update drops set name = $1 where id = $2", [process.env.TEST_DROP_NAME, dropId]);

/** Delivers the message about a paid session the way Stripe does: signed, over the real route. */
async function deliverPaid(d: Deps, session: Session) {
  const { id, type } = completed(session);
  const body = JSON.stringify({ id, object: "event", type, data: { object: session } });
  const signature = await sdk.webhooks.generateTestHeaderStringAsync({ payload: body, secret: d.webhookSecret });
  const response = await createApp(() => d).request("/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": signature } });
  return { id, status: response.status };
}

// The very first "Start over" (no sale exists yet) reads "no drop" and then calls start_drop. If that second
// call hangs, the owner reloads and clicks again. Nothing ties two first drops together, so both stay open.
test("A. two first 'Start over' clicks, one of them slow: more than 3 jackets are on sale and sold", async () => {
  const stripe = new FakeStripe();
  const d = deps(stripe);
  const restock = async (dropId: string) => {
    await call(db, "restock", { p_drop_id: dropId });
    await check(db, stripe, dropId);
  };
  // Both clicks read "no drop" before either one made a drop, so both arrive here with null.
  const fastClick = (await startOver(d, null))!;
  await markAsTest(fastClick);
  await restock(fastClick);
  const slowClick = await startOver(d, null).catch(() => null); // its database call lands only now
  await markAsTest(slowClick);
  if (slowClick && slowClick !== fastClick) await restock(slowClick); // the page shows an empty sale, so the owner clicks again

  const drops = [...new Set([fastClick, slowClick ?? fastClick])];
  for (const dropId of drops) for (const offer of await offersOf(dropId)) await stripe.pay(offer.stripe_session_id);
  for (const dropId of drops) await check(db, stripe, dropId);
  expect(stripe.charges.length, "people charged for 3 jackets").toBeLessThanOrEqual(3);
});

// Stripe answers 404 "No such checkout.session" for good when the key now belongs to another account or
// sandbox, or when the test data was deleted.
test("B. Stripe does not know a session any more: the shop gets a way out", async () => {
  const dropId = await openDrop(new FakeStripe());
  const otherAccount = new FakeStripe(); // knows none of these sessions, and says so every time
  await sql(
    `update offers set hold_until = hold_until - interval '3 days', link_requested_at = link_requested_at - interval '3 days'
     where drop_id = $1`, [dropId]);
  for (let minute = 0; minute < 5; minute++) await check(db, otherAccount, dropId);
  const alerts = (await offersOf(dropId)).filter((offer) => offer.alert).length;
  const newDrop = await startOver(deps(otherAccount), dropId);
  expect({ canStartOver: newDrop !== null, alerts }, "3 days later: no alert, and 'Start over' is refused for ever")
    .not.toEqual({ canStartOver: false, alerts: 0 });
});

// Stripe answers 400 "Invalid email address" every time. The code cannot tell this from "Stripe is down".
test("C. one mistyped email in the line: its jacket still reaches the next person, or the shop is told", async () => {
  class ChecksEmails extends FakeStripe {
    override async createSession(request: LinkRequest) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.email)) {
        throw new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", message: `Invalid email address: ${request.email}` });
      }
      return super.createSession(request);
    }
  }
  const stripe = new ChecksEmails();
  const dropId = await call<string>(db, "start_drop", {
    p_name: process.env.TEST_DROP_NAME, p_price_cents: 12_000, p_currency: "usd",
    p_people: ["maya.haddad@", "omar@example.com", "lena@example.com", "tariq@example.com"].map((email, i) => ({ name: `Person ${i + 1}`, email })),
  });
  await call(db, "restock", { p_drop_id: dropId });
  for (let hour = 0; hour < 12; hour++) {
    await check(db, stripe, dropId);
    await sql("update offers set link_requested_at = link_requested_at - interval '1 hour' where drop_id = $1 and status = 'preparing'", [dropId]);
  }
  const offers = await offersOf(dropId);
  const moved = offers.some((offer) => offer.position === 4);
  expect(moved || offers[0]!.alert !== null, `after 12 hours jacket 1 is still "${offers[0]!.status}" for person 1, with no alert`).toBe(true);
});

// The minute check (or a button in the shop's view, which runs the same check) sees the payment before Stripe's message arrives.
test("D. the check records the sale first: 'Send Stripe's last message 20 more times' still works", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const session = (await stripe.pay((await offerAt(dropId, 1)).stripe_session_id))!;
  await check(db, stripe, dropId);
  const event = await deliverPaid(deps(stripe), session);
  expect(event.status).toBe(200);
  expect((await offerAt(dropId, 1)).status).toBe("paid");

  const app = createApp(() => deps(stripe));
  const result = await replay(deps(stripe), dropId, (body, signature) =>
    app.request("/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": signature } }));
  expect(result, "the button answers 'No Stripe message has made a sale yet.' although a jacket was sold").toMatchObject({ received: 21, sold: 1 });
});

// Paid on the phone or in another tab, and Stripe's message is slow. This page has no "?returned=1", so it cannot know.
test("E. somebody who has just paid is not invited to pay again", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const offer = await offerAt(dropId, 1);
  const pressPay = async () => createApp(() => deps(stripe)).request(`/api/claim/${await tokenOf(offer.id)}/pay`, { method: "POST" });
  expect((await pressPay()).status).toBe(200);
  await stripe.pay(offer.stripe_session_id); // Stripe took the money, its message is on the way
  expect((await pressPay()).status, "the pay button still sends a person who has paid to a payment page").toBe(409);
});

interface Element { type: unknown; props: Record<string, unknown> & { children?: unknown } }

/** Runs the real ClaimPage without a browser: just enough of React's hooks to click a button and draw again. */
async function openClaimPage(token: string, request: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const slots: unknown[] = [];
  let next = 0;
  const effects: (() => void)[] = [];
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.every((value, i) => Object.is(value, b[i]));
  vi.resetModules();
  vi.doMock("react", () => ({
    useState: (first: unknown) => {
      const slot = next++;
      if (!(slot in slots)) slots[slot] = typeof first === "function" ? (first as () => unknown)() : first;
      return [slots[slot], (value: unknown) => { slots[slot] = typeof value === "function" ? (value as (old: unknown) => unknown)(slots[slot]) : value; }];
    },
    useCallback: (run: unknown, inputs: unknown[]) => {
      const slot = next++;
      const old = slots[slot] as { run: unknown; inputs: unknown[] } | undefined;
      if (!same(old?.inputs, inputs)) slots[slot] = { run, inputs };
      return (slots[slot] as { run: unknown }).run;
    },
    useEffect: (run: () => (() => void) | undefined, inputs?: unknown[]) => {
      const slot = next++;
      const old = slots[slot] as { stop?: () => void; inputs?: unknown[] } | undefined;
      if (same(old?.inputs, inputs)) return;
      effects.push(() => { old?.stop?.(); slots[slot] = { stop: run(), inputs }; });
    },
  }));
  const browser = new EventTarget();
  const wentTo: string[] = [];
  vi.stubGlobal("window", browser);
  vi.stubGlobal("addEventListener", browser.addEventListener.bind(browser));
  vi.stubGlobal("removeEventListener", browser.removeEventListener.bind(browser));
  vi.stubGlobal("location", { search: "", assign: (url: string) => wentTo.push(url) });
  const realFetch = globalThis.fetch; // the server side of this test still talks to the database
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) =>
    typeof input === "string" && input.startsWith("/") ? request(input, init) : realFetch(input, init));
  const { ClaimPage } = await import("../src/web/claim.tsx");

  const draw = () => {
    next = 0;
    const tree = ClaimPage({ token }) as unknown as Element;
    for (const run of effects.splice(0)) run();
    return tree;
  };
  const findButton = (node: unknown): Element | undefined => {
    if (Array.isArray(node)) return node.map(findButton).find(Boolean);
    if (!node || typeof node !== "object" || !("props" in node)) return undefined;
    return (node as Element).type === "button" ? (node as Element) : findButton((node as Element).props.children);
  };
  const close = () => {
    for (const slot of slots) (slot as { stop?: () => void } | undefined)?.stop?.();
    vi.unstubAllGlobals();
    vi.doUnmock("react");
    vi.resetModules();
  };
  return { browser, wentTo, button: () => findButton(draw()), close };
}

// The browser's Back button brings the page back exactly as it was left (the "back/forward cache"). It does not start again.
test("F. a person goes to Stripe and comes back with the browser's Back button: the pay button works again", async () => {
  const stripe = new FakeStripe();
  const dropId = await openDrop(stripe);
  const token = await tokenOf((await offerAt(dropId, 1)).id);
  const app = createApp(() => deps(stripe));
  const page = await openClaimPage(token, (path, init) => app.request(path, init));
  try {
    await vi.waitFor(() => expect(page.button()?.props.disabled).toBe(false));
    (page.button()!.props.onClick as () => void)();
    await vi.waitFor(() => expect(page.wentTo[0]).toMatch(/^https:\/\/checkout\.stripe\.test\//));
    page.browser.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); // Back
    const button = page.button()!;
    expect(button.props.disabled, `the button is dead and says "${String(button.props.children)}"`).toBe(false);
  } finally {
    page.close();
  }
});
