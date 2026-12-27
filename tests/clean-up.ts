import pg from "pg";

/** The tests and the local app share one database. After the tests, take away what this run made. */
export default function setup() {
  return async () => {
    const client = new pg.Client(process.env.DB_URL);
    await client.connect();
    await client.query("create temp table mine as select id from drops where shop like $1".replace("$1", client.escapeLiteral(`${process.env.TEST_SHOP}%`)));
    await client.query("delete from messages where offer_id in (select id from offers where drop_id in (select id from mine))");
    for (const table of ["offers", "waitlist", "units"]) {
      await client.query(`delete from ${table} where drop_id in (select id from mine)`);
    }
    await client.query("delete from drops where id in (select id from mine)");
    await client.query("delete from stripe_events where id like 'evt_test_%' and received_at < clock_timestamp() - interval '1 hour'");
    await client.end();
  };
}
