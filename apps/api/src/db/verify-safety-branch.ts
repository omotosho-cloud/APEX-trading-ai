import postgres from "postgres";

const url = process.env.SAFETY_DATABASE_URL;

if (!url) {
  throw new Error("SAFETY_DATABASE_URL is not set");
}

const sql = postgres(url, { max: 1, connect_timeout: 20 });

async function main() {
  try {
    const [identity] = await sql`
      SELECT current_database() AS database_name,
             current_user AS database_user,
             inet_server_port() AS server_port
    `;

    console.log("SAFETY BRANCH CONNECTION:", identity);

    const tables = await sql`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `;

    console.log("PUBLIC TABLES:", tables.map(row => row.table_name));

    const [candles] = await sql`
      SELECT count(*)::text AS row_count,
             count(DISTINCT instrument)::text AS instruments,
             count(DISTINCT timeframe)::text AS timeframes
      FROM public.candles
    `;

    console.log("SAFETY BRANCH CANDLES:", candles);

    const [regimes] = await sql`
      SELECT count(*)::text AS row_count
      FROM public.regime_states
    `;

    console.log("SAFETY BRANCH REGIME STATES:", regimes);

    const requiredTables = [
      "users", "plans", "payments", "signals",
      "signal_outcomes", "user_watchlist",
      "copy_subscriptions", "calendar_events"
    ];

    const present = new Set(tables.map(row => row.table_name));
    console.log(
      "APPLICATION TABLE CHECK:",
      Object.fromEntries(requiredTables.map(name => [name, present.has(name)]))
    );
  } finally {
    await sql.end();
  }
}

main().catch(error => {
  console.error("Verification failed:", error.message);
  process.exitCode = 1;
});
