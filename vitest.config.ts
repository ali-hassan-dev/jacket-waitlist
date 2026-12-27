import { execSync } from "node:child_process";
import { defineConfig } from "vitest/config";

// The keys of the local Supabase, asked from the CLI so they are never written in the repo.
// "supabase status" only knows the local database, so tests can never touch the live one.
const status = execSync("pnpm exec supabase status -o env", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const local = Object.fromEntries([...status.matchAll(/^(\w+)="?(.*?)"?$/gm)].map((m) => [m[1], m[2]]));

// Every run has its own shops, so the local app never shows them and the run can clean up after itself.
process.env.TEST_SHOP = `test ${Date.now()}`;
process.env.DB_URL = local.DB_URL;

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: "tests/clean-up.ts",
    testTimeout: 60_000,
    env: {
      SUPABASE_URL: local.API_URL,
      SUPABASE_SECRET_KEY: local.SECRET_KEY,
      SUPABASE_PUBLISHABLE_KEY: local.PUBLISHABLE_KEY,
      DB_URL: local.DB_URL,
      TEST_SHOP: process.env.TEST_SHOP,
    },
  },
});
