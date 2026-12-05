import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.js";

const pgUrl = process.env.DATABASE_URL;
const tsUrl = process.env.TIMESCALE_URL;

if (!pgUrl) throw new Error("DATABASE_URL is required");
if (!tsUrl) throw new Error("TIMESCALE_URL is required");

/**
 * Build postgres options. When the URL host is already a raw IPv4 address
 * (set by resolve-db-hosts.ts preload), we attach the original hostname as
 * the TLS servername so Neon's SNI routing still works correctly.
 */
function buildClient(connectionUrl: string, sniHostnameEnv: string, poolSize: number) {
  const sniHostname = process.env[sniHostnameEnv];

  if (sniHostname) {
    // IP-based connection with explicit SNI — extract parts from URL
    const url = new URL(connectionUrl);
    const endpointParam = url.searchParams.get("options") ?? "";
    const endpointMatch = endpointParam.match(/endpoint=([^&]+)/);
    const endpointId = endpointMatch?.[1] ?? sniHostname.split(".")[0] ?? "";

    return postgres({
      host:     url.hostname,
      port:     Number(url.port) || 5432,
      database: url.pathname.replace("/", ""),
      username: url.username,
      password: decodeURIComponent(url.password),
      ssl: {
        rejectUnauthorized: false,
        servername: sniHostname,
      },
      max:             poolSize,
      connect_timeout: 15,
      connection:      { options: `endpoint=${endpointId}` },
    });
  }

  // Standard connection (non-Windows or hostname resolved normally)
  return postgres(connectionUrl, { max: poolSize, connect_timeout: 15 });
}

const pgClient = buildClient(pgUrl, "NEON_SNI_HOSTNAME_PG", 10);
const tsClient = buildClient(tsUrl, "NEON_SNI_HOSTNAME_TS", 10);

export const db   = drizzle(pgClient, { schema });
export const tsdb = drizzle(tsClient, { schema });
