/**
 * Inspect NEXUS-AI Supabase database to see what candle data is available
 * Run: pnpm tsx src/engine/inspect-nexus-db.ts
 */
import "dotenv/config";
import postgres from "postgres";

async function run() {
  // Use direct connection (port 5432) with simple username format
  // Password contains @ so it must be percent-encoded as %40 in the URL
  const sql = postgres(
    "postgresql://postgres:oMOTOSHO521%40@db.exvnmctghcdhnybupiwd.supabase.co:5432/postgres",
    { max: 1, connect_timeout: 20, ssl: "require" },
  );

  try {
    console.log("\n── Tables in NEXUS-AI database ──────────────────────────\n");
    const tables = await sql<{ table_name: string }[]>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `;

    if (tables.length === 0) {
      console.log("  (no tables found)");
      return;
    }

    tables.forEach((t) => console.log(" ", t.table_name));

    // Look for candle-like tables
    const candleNames = ["candles", "ohlcv", "bars", "price_data", "market_data", "forex_data", "ohlcv_data"];
    const found = tables.filter((t) => candleNames.includes(t.table_name));

    if (found.length > 0) {
      for (const { table_name } of found) {
        console.log(`\n── Columns in '${table_name}' ──────────────────────\n`);
        const cols = await sql<{ column_name: string; data_type: string }[]>`
          SELECT column_name, data_type
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ${table_name}
          ORDER BY ordinal_position
        `;
        cols.forEach((c) => console.log(`  ${c.column_name.padEnd(20)} ${c.data_type}`));

        console.log(`\n── Sample row counts in '${table_name}' ────────────\n`);
        try {
          const counts = await sql`
            SELECT instrument, timeframe, COUNT(*) as cnt,
                   MIN(time)::date as from_date, MAX(time)::date as to_date
            FROM ${sql(table_name)}
            GROUP BY instrument, timeframe
            ORDER BY instrument, timeframe
            LIMIT 60
          `;
          counts.forEach((r: Record<string, unknown>) =>
            console.log(
              `  ${String(r.instrument ?? r.symbol ?? "?").padEnd(10)}` +
              ` ${String(r.timeframe ?? r.interval ?? "?").padEnd(5)}` +
              ` ${String(r.cnt).padStart(8)} rows` +
              `  ${r.from_date} → ${r.to_date}`,
            ),
          );
        } catch {
          const count = await sql`SELECT COUNT(*) as total FROM ${sql(table_name)}`;
          console.log(`  Total rows: ${(count[0] as Record<string, unknown>)?.total ?? 0}`);
        }
      }
    } else {
      // Scan everything for OHLCV-like columns
      console.log("\n  No standard candle table — scanning all tables for OHLCV columns...\n");
      for (const { table_name } of tables) {
        const cols = await sql<{ column_name: string }[]>`
          SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ${table_name}
          AND lower(column_name) IN ('open','high','low','close','time','datetime','timestamp','symbol','pair','instrument')
        `;
        if (cols.length >= 3) {
          const count = await sql`SELECT COUNT(*) as c FROM ${sql(table_name)}`;
          console.log(
            `  ${table_name.padEnd(35)}` +
            ` cols: ${cols.map((c) => c.column_name).join(", ")}` +
            `  [${(count[0] as Record<string, unknown>)?.c} rows]`,
          );
        }
      }
    }

  } catch (err) {
    console.error("Connection failed:", err instanceof Error ? err.message : err);
  } finally {
    process.exit(0);
  }
}

run();
