import pg from "pg";

/**
 * The tests and the local app share one database. After the tests, take away only what this run made,
 * so the app does not show a test sale whose payment pages never existed at Stripe.
 */
export default function setup() {
  return async () => {
    const client = new pg.Client(process.env.DB_URL);
    await client.connect();
    await client.query("create temp table mine (id uuid)");
    await client.query(
      `insert into mine
       with recursive line as (
         select id from drops where name = $1
         union all
         select d.id from drops d join line on d.previous_drop_id = line.id
       ) select id from line`,
      [process.env.TEST_DROP_NAME],
    );
    await client.query("delete from messages where offer_id in (select id from offers where drop_id in (select id from mine))");
    for (const table of ["offers", "waitlist", "units"]) {
      await client.query(`delete from ${table} where drop_id in (select id from mine)`);
    }
    await client.query("delete from drops where id in (select id from mine)");
    await client.query("delete from stripe_events where id like 'evt_test_%' and received_at < clock_timestamp() - interval '1 hour'");
    await client.end();
  };
}
