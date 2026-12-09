import "dotenv/config";
import postgres from "postgres";

const connections = [
  ["ORIGINAL", process.env.DATABASE_URL],
  ["SAFETY", process.env.SAFETY_DATABASE_URL],
] as const;

const tables = [
  "candles",
  "regime_states",
  "users",
  "plans",
  "payments",
  "signals",
  "signal_outcomes",
  "expert_accuracy",
  "user_watchlist",
  "copy_subscriptions",
  "calendar_events",
];

async function main() {
  for (const [label, url] of connections) {
    if (!url) throw new Error(`${label} connection is missing`);

    const host = new URL(url).hostname;
    const sql = postgres(url, { max: 1, connect_timeout: 20 });

    try {
      console.log(`\n--- ${label} (${host}) ---`);

      const [identity] = await sql`
        SELECT current_database() AS database_name,
               current_user AS database_user
      `;
      console.log("IDENTITY:", identity);

      for (const table of tables) {
        const [result] = await sql.unsafe(
          `SELECT count(*)::text AS rows FROM public."${table}"`
        );
        console.log(`${table}: ${result.rows}`);
      }
    } finally {
      await sql.end();
    }
  }
}

main().catch(error => {
  console.error("Comparison failed:", error.message);
  process.exitCode = 1;
});
