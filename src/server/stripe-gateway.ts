import type Stripe from "stripe";

/** The parts of a Checkout Session we use. */
export type Session = Pick<
  Stripe.Checkout.Session,
  "id" | "status" | "payment_status" | "payment_intent" | "amount_total" | "currency" | "metadata"
>;

/** What the database hands us when an offer needs a payment link. */
export interface LinkRequest {
  offer_id: string;
  token: string;
  attempt: number;
  link_requested_at: string;
  price_cents: number;
  currency: string;
  drop_name: string;
  email: string;
}

/** Stripe understood us and said no. Asking the same thing again will not help. */
export class StripeRefused extends Error {}

/** Everything we ask Stripe to do. The tests use a fake with the same four calls. */
export interface StripeGateway {
  createSession(request: LinkRequest): Promise<{ id: string; url: string }>;
  expireSession(id: string): Promise<Session>;
  getSession(id: string): Promise<Session>;
  refund(paymentIntentId: string): Promise<void>;
}
