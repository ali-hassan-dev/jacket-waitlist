import { randomUUID } from "node:crypto";
import { StripeRefused, type LinkRequest, type Session, type StripeGateway } from "../src/server/stripe-gateway.ts";

export const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * A pretend Stripe. It keeps the one rule the design depends on: a session is completed or
 * expired once, never both. Every call takes a random time, before and after it takes effect,
 * so answers arrive late and out of order like on a real network.
 */
export class FakeStripe implements StripeGateway {
  sessions = new Map<string, Session>();
  sessionForKey = new Map<string, string>();
  charges: { sessionId: string; offerId: string }[] = [];
  refunds = new Set<string>();
  refundCalls = 0;
  down = false;
  /** When each session was last asked to be paid and to be shut, to see how close the race was. */
  triedToPay = new Map<string, number>();
  triedToExpire = new Map<string, number>();

  constructor(private maxDelayMs = 4) {}

  async createSession(request: LinkRequest) {
    await this.network();
    const key = `${request.offer_id}:${request.attempt}`;
    const id = this.sessionForKey.get(key) ?? `cs_test_${randomUUID()}`;
    if (!this.sessionForKey.has(key)) {
      this.sessionForKey.set(key, id);
      this.sessions.set(id, {
        id,
        status: "open",
        payment_status: "unpaid",
        payment_intent: null,
        amount_total: request.price_cents,
        currency: request.currency,
        metadata: { offer_id: request.offer_id },
      });
    }
    await this.network();
    return { id, url: `https://checkout.stripe.test/${id}` };
  }

  async expireSession(id: string) {
    await this.network();
    const session = this.find(id);
    this.triedToExpire.set(id, performance.now());
    if (session.status !== "open") throw new Error(`Stripe: session is ${session.status}, it cannot be expired`);
    session.status = "expired";
    await this.network();
    return { ...session };
  }

  async getSession(id: string) {
    await this.network();
    return { ...this.find(id) };
  }

  async refund(paymentIntentId: string) {
    await this.network();
    this.refundCalls += 1;
    this.refunds.add(paymentIntentId);
  }

  /** The person presses "Pay" on Stripe's page. Returns null when Stripe refuses. */
  async pay(id: string): Promise<Session | null> {
    await wait(Math.random() * this.maxDelayMs);
    const session = this.find(id);
    this.triedToPay.set(id, performance.now());
    if (session.status !== "open") return null;
    session.status = "complete";
    session.payment_status = "paid";
    session.payment_intent = `pi_test_${randomUUID()}`;
    this.charges.push({ sessionId: id, offerId: session.metadata?.offer_id ?? "" });
    return { ...session };
  }

  private find(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new StripeRefused(`No such checkout.session: ${id}`);
    return session;
  }

  private async network() {
    await wait(Math.random() * this.maxDelayMs);
    if (this.down) throw new Error("Stripe: connection failed");
  }
}
