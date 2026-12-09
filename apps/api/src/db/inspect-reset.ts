import "dotenv/config";
import postgres from "postgres";

const urls = [
  ["DATABASE_URL", process.env.DATABASE_URL],
  ["TIMESCALE_URL", process.env.TIMESCALE_URL],
] as const;

async function inspect(label: string, url: string) {
  const sql = postgres(url, { max: 1, connect_timeout: 15 });

  try {
    console.log(`\n========== ${label} ==========`);

    const [identity] = await sql`
      SELECT
        current_database() AS database_name,
        current_user AS database_user,
        inet_server_addr()::text AS server_address,
        inet_server_port() AS server_port
    `;
    console.log("IDENTITY:", identity);

    const tables = await sql`
      SELECT
        n.nspname AS schema_name,
        c.relname AS table_name,
        c.relkind AS relation_kind,
        c.reltuples::bigint AS estimated_rows,
        c.relrowsecurity AS row_level_security
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      ORDER BY c.relname
    `;
    console.log("PUBLIC RELATIONS:", tables);

    for (const tableName of ["candles", "regime_states"]) {
      const exists = await sql`
        SELECT to_regclass(${`public.${tableName}`})::text AS relation
      `;
      if (exists[0]?.relation) {
        const count = await sql.unsafe(
          `SELECT count(*)::text AS row_count FROM public."${tableName}"`
        );
        console.log(`${tableName.toUpperCase()} COUNT:`, count[0].row_count);
      } else {
        console.log(`${tableName.toUpperCase()}: NOT FOUND`);
      }
    }

    const extensions = await sql`
      SELECT extname, extversion
      FROM pg_extension
      ORDER BY extname
    `;
    console.log("EXTENSIONS:", extensions);

    const candleDependencies = await sql`
      SELECT
        conrelid::regclass::text AS table_name,
        conname AS constraint_name,
        confrelid::regclass::text AS references_table,
        pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE contype = 'f'
        AND (
          conrelid = to_regclass('public.candles')
          OR confrelid = to_regclass('public.candles')
        )
      ORDER BY conname
    `;
    console.log("CANDLE FOREIGN KEYS:", candleDependencies);

    const triggers = await sql`
      SELECT
        c.relname AS table_name,
        t.tgname AS trigger_name,
        pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND NOT t.tgisinternal
        AND c.relname IN ('candles', 'regime_states')
      ORDER BY c.relname, t.tgname
    `;
    console.log("CANDLE/REGIME TRIGGERS:", triggers);

    const hypertables = await sql`
      SELECT to_regclass('timescaledb_information.hypertables') IS NOT NULL
        AS metadata_available
    `;
    console.log("TIMESCALE METADATA AVAILABLE:", hypertables[0].metadata_available);

    if (hypertables[0].metadata_available) {
      const rows = await sql`
        SELECT hypertable_schema, hypertable_name, num_dimensions
        FROM timescaledb_information.hypertables
        WHERE hypertable_schema = 'public'
          AND hypertable_name IN ('candles', 'regime_states')
      `;
      console.log("HYPERTABLES:", rows);
    }
  } finally {
    await sql.end();
  }
}

async function main() {
  for (const [name, url] of urls) {
    if (!url) {
      console.log(`${name}: NOT CONFIGURED`);
      continue;
    }
    try {
      await inspect(name, url);
    } catch (error) {
      console.error(`${name} INSPECTION FAILED:`,
        error instanceof Error ? error.message : String(error));
    }
  }

  if (process.env.DATABASE_URL && process.env.TIMESCALE_URL) {
    console.log(
      "\nURL STRINGS IDENTICAL:",
      process.env.DATABASE_URL === process.env.TIMESCALE_URL
    );
  }
}

main().catch((error) => {
  console.error("Inspection failed:", error);
  process.exitCode = 1;
});
