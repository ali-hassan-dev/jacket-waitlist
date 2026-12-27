// Fills in .dev.vars for local work. It keeps every value that is already there and prints no secrets.
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const FILE = ".dev.vars";
const parse = (text) => Object.fromEntries([...text.matchAll(/^(\w+)="?(.*?)"?\r?$/gm)].map((m) => [m[1], m[2]]));
const run = (command, env = {}) => {
  try {
    return execSync(command, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...env } });
  } catch {
    return "";
  }
};

const values = existsSync(FILE) ? parse(readFileSync(FILE, "utf8")) : {};
const local = parse(run("pnpm exec supabase status -o env"));
values.STRIPE_SECRET_KEY ||= "";
if (!values.STRIPE_WEBHOOK_SECRET && values.STRIPE_SECRET_KEY) {
  const secret = run("stripe listen --print-secret", { STRIPE_API_KEY: values.STRIPE_SECRET_KEY });
  values.STRIPE_WEBHOOK_SECRET = /whsec_\w+/.exec(secret)?.[0] ?? "";
}
values.STRIPE_WEBHOOK_SECRET ||= "";
values.SUPABASE_URL ||= local.API_URL ?? "";
values.SUPABASE_SECRET_KEY ||= local.SECRET_KEY ?? "";
values.ADMIN_PASSWORD ||= randomBytes(18).toString("base64url");
values.SITE_URL ||= "http://localhost:5173";

writeFileSync(FILE, Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join(""));
const missing = Object.keys(values).filter((name) => !values[name]);
console.log(missing.length ? `${FILE} still needs: ${missing.join(", ")}. Add them, then run this again.` : `${FILE} is complete.`);
