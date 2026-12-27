import { createClient } from "@supabase/supabase-js";
import { expect, test } from "vitest";
import { db, sql } from "./helpers.ts";

const visitor = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
  auth: { persistSession: false },
});
const TABLES = ["drops", "units", "waitlist", "offers", "stripe_events", "messages"];
const SERVER_FUNCTIONS = [
  "close_drop", "end_hold", "log_event", "raise_alert", "record_payment", "release_offer", "restock",
  "save_link", "start_drop", "take_due_offers", "take_link_requests",
];

test("15. the public key cannot read or write any table", async () => {
  const tables = await sql<{ relname: string; relrowsecurity: boolean }>(
    "select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'",
  );
  expect(tables.map((t) => t.relname).sort()).toEqual([...TABLES].sort());
  expect(tables.every((t) => t.relrowsecurity)).toBe(true);
  for (const table of TABLES) {
    expect((await visitor.from(table).select("*")).error?.code, table).toBe("42501");
    expect((await visitor.from(table).insert({})).error?.code, table).toBe("42501");
  }
});

test("15. the public key cannot call any function, and the server can call only the ones it needs", async () => {
  const functions = await sql<{ name: string; visitor: boolean; server: boolean; definer: boolean; path: string }>(
    `select p.proname as name, p.prosecdef as definer, array_to_string(p.proconfig, ',') as path,
       has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') as visitor,
       has_function_privilege('service_role', p.oid, 'execute') as server
     from pg_proc p where p.pronamespace = 'public'::regnamespace order by p.proname`,
  );
  expect(functions.filter((f) => f.visitor)).toEqual([]);
  expect(functions.filter((f) => f.server).map((f) => f.name)).toEqual(SERVER_FUNCTIONS);
  expect(functions.filter((f) => f.server && !f.definer)).toEqual([]);
  expect(functions.filter((f) => f.path !== 'search_path=""')).toEqual([]);
  expect((await visitor.rpc("restock", { p_drop_id: crypto.randomUUID() })).error?.code).toBe("42501");
});

test("the server's secret key can read the tables but change them only through the functions", async () => {
  for (const table of TABLES) {
    expect((await db.from(table).select("*").limit(1)).error, table).toBeNull();
    expect((await db.from(table).insert({})).error?.code, table).toBe("42501");
    const column = { stripe_events: "id", messages: "offer_id" }[table] ?? "id";
    expect((await db.from(table).delete().not(column, "is", null)).error?.code, table).toBe("42501");
  }
});
