import Stripe from "stripe";
import { StripeRefused, type LinkRequest, type StripeGateway } from "./stripe-gateway.ts";

/** Stripe shuts the payment page by itself after this long, in case our server is down. */
const BACKSTOP_SECONDS = 40 * 60;

export function createStripe(secretKey: string): Stripe {
  // This is a demo with pretend jackets, so it must never be able to take real money.
  if (!/^(sk|rk)_test_/.test(secretKey)) throw new Error("STRIPE_SECRET_KEY must be a test key. The app refuses to start.");
  return new Stripe(secretKey, { maxNetworkRetries: 1, timeout: 10_000 });
}

/** The exact request for one attempt. A retry must build the same one, so it uses only saved values. */
export function sessionParams(request: LinkRequest, siteUrl: string): Stripe.Checkout.SessionCreateParams {
  const page = `${siteUrl}/claim/${request.token}`;
  return {
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: request.currency,
          unit_amount: request.price_cents,
          product_data: { name: request.drop_name },
        },
      },
    ],
    allowed_payment_method_types: ["card"], // cards answer at once, so money is never "on the way"
    wallet_options: { link: { display: "never" } }, // and no box to save the card with Link
    adaptive_pricing: { enabled: false }, // charge exactly our price in our currency
    customer_email: request.email,
    metadata: { offer_id: request.offer_id },
    expires_at: Math.floor(Date.parse(request.link_requested_at) / 1000) + BACKSTOP_SECONDS,
    success_url: `${page}?returned=1`,
    cancel_url: page,
  };
}

/** Tells "Stripe said no" apart from "Stripe did not answer". Only the first one needs a person. */
async function orRefused<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (error instanceof Stripe.errors.StripeInvalidRequestError) throw new StripeRefused(error.message);
    throw error;
  }
}

export function stripeGateway(stripe: Stripe, siteUrl: string): StripeGateway {
  return {
    async createSession(request) {
      const session = await orRefused(
        stripe.checkout.sessions.create(sessionParams(request, siteUrl), {
          idempotencyKey: `offer:${request.offer_id}:${request.attempt}`,
        }),
      );
      if (!session.url) throw new Error(`session ${session.id} has no payment page`);
      return { id: session.id, url: session.url };
    },
    expireSession: (id) => stripe.checkout.sessions.expire(id),
    getSession: (id) => orRefused(stripe.checkout.sessions.retrieve(id)),
    async refund(paymentIntentId) {
      try {
        await stripe.refunds.create({ payment_intent: paymentIntentId }, { idempotencyKey: `refund:${paymentIntentId}` });
      } catch (error) {
        // Stripe forgets idempotency keys after a day or more. The money still goes back only once.
        if (!(error instanceof Stripe.errors.StripeError && error.code === "charge_already_refunded")) throw error;
      }
    },
  };
}
