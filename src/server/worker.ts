import { createClient } from "@supabase/supabase-js";
import { createApp } from "./app.ts";
import { check } from "./settle.ts";
import type { Deps } from "./shop.ts";
import { createStripe, stripeGateway } from "./stripe-client.ts";

const SETTINGS = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "ADMIN_PASSWORD", "SITE_URL"] as const;
type Env = Record<(typeof SETTINGS)[number], string>;

function makeDeps(env: Env): Deps {
  const missing = SETTINGS.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`Missing settings: ${missing.join(", ")}`);
  const sdk = createStripe(env.STRIPE_SECRET_KEY); // refuses a live key
  return {
    db: createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } }),
    stripe: stripeGateway(sdk, env.SITE_URL),
    sdk,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    adminPassword: env.ADMIN_PASSWORD,
    siteUrl: env.SITE_URL,
  };
}

const app = createApp(makeDeps);

export default {
  fetch: app.fetch,
  /** Cloudflare calls this every minute. */
  async scheduled(_event: unknown, env: Env) {
    const { db, stripe, siteUrl } = makeDeps(env);
    await check(db, stripe, null, siteUrl);
  },
};
