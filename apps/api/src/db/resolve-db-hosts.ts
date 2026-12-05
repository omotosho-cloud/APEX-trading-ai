/**
 * Node v24 Windows DNS workaround.
 *
 * The `postgres` npm package calls c-ares for hostname resolution during
 * its constructor, which fails with EAI_AGAIN on Windows Node v24 even
 * when the OS resolver works fine.
 *
 * This module pre-resolves DATABASE_URL and TIMESCALE_URL hostnames to
 * IPv4 addresses and rewrites the env vars before `db/client.ts` is
 * imported. It is loaded via tsx --import flag.
 *
 * SNI is preserved by embedding `options=endpoint%3D<id>` in the URL so
 * Neon routes the connection to the correct project.
 */

import { resolve4 } from "dns/promises";
import { config } from "dotenv";

// Load .env before anything else — this preload runs before dotenv/config
// is imported by the entry file
config({ path: new URL("../../.env", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") });

async function resolveNeonUrl(raw: string): Promise<string> {
  try {
    const url = new URL(raw);
    const hostname = url.hostname;

    // Already an IP — nothing to do
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return raw;

    const [ip] = await resolve4(hostname);
    if (!ip) return raw;

    // Extract endpoint id from ?options=endpoint%3D<id> if present,
    // otherwise derive it from the first label of the hostname
    const existingOptions = url.searchParams.get("options") ?? "";
    const endpointMatch = existingOptions.match(/endpoint=([^&]+)/);
    const endpointId = endpointMatch?.[1] ?? hostname.split(".")[0] ?? "";

    // Build new URL with IP as host, SNI servername and endpoint embedded
    url.hostname = ip;
    // Remove channel_binding (not supported by Neon pooler) and set endpoint
    url.searchParams.delete("channel_binding");
    url.searchParams.set("options", `endpoint=${endpointId}`);
    // Pass SNI hostname via sslmode param isn't possible in URL — handled
    // by client.ts using the NEON_SNI_HOSTNAME_* env vars below
    const resolved = url.toString();

    // Also expose the original hostname so client.ts can pass it as SNI servername
    return resolved + `__SNI__${hostname}`;
  } catch {
    return raw;
  }
}

const pgRaw = process.env.DATABASE_URL   ?? "";
const tsRaw = process.env.TIMESCALE_URL  ?? "";

// Also pre-resolve external API hostnames that axios uses — same EAI_AGAIN
// issue hits any Node DNS lookup on Windows Node v24
const EXTERNAL_HOSTS = [
  "api.twelvedata.com",
  "ws.derivws.com",
  "wss.derivws.com",
];

async function resolveExternalHost(hostname: string): Promise<void> {
  try {
    const [ip] = await resolve4(hostname);
    if (ip) process.env[`RESOLVED_HOST_${hostname.replace(/\./g, "_").toUpperCase()}`] = ip;
  } catch {
    // best-effort — axios will fall back to hostname if not set
  }
}

const [pgResolved, tsResolved] = await Promise.all([
  resolveNeonUrl(pgRaw),
  resolveNeonUrl(tsRaw),
  ...EXTERNAL_HOSTS.map(resolveExternalHost),
]);

// Split off the __SNI__ suffix we embedded
const [pgUrl, pgSni] = pgResolved.split("__SNI__") as [string, string | undefined];
const [tsUrl, tsSni] = tsResolved.split("__SNI__") as [string, string | undefined];

process.env.DATABASE_URL  = pgUrl;
process.env.TIMESCALE_URL = tsUrl;
if (pgSni) process.env.NEON_SNI_HOSTNAME_PG = pgSni;
if (tsSni) process.env.NEON_SNI_HOSTNAME_TS = tsSni;
