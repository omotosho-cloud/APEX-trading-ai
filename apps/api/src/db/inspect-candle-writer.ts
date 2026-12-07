import "dotenv/config";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL!, { max: 1 });

async function main() {
  try {
    const sessions = await sql`
      SELECT
        pid,
        application_name,
        client_addr::text AS client_address,
        backend_start,
        state,
        state_change,
        xact_start,
        LEFT(query, 250) AS last_query
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
      ORDER BY backend_start
    `;

    console.log("DATABASE SESSIONS:", sessions);
  } finally {
    await sql.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
