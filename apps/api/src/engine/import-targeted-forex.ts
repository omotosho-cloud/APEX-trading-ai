/**
 * Targeted Forex Import — Twelve Data
 *
 * Fetches only the timeframes that are missing or incomplete for each forex pair.
 * Skips any instrument/timeframe combo that already has >= SKIP_THRESHOLD bars.
 * Resumes from the last candle in DB if partially imported.
 *
 * Timeframes imported: M5, M30, H1, H4, D1
 * Instruments: all 26 forex majors + minors
 *
 * Usage:
 *   pnpm import:targeted-forex
 *   pnpm import:targeted-forex --pair EURUSD          ← single pair
 *   pnpm import:targeted-forex --tf M5                ← single timeframe
 *   pnpm import:targeted-forex --pair EURUSD --tf M5  ← both
 */

import "dotenv/config";
import { tsdb } from "../db/client.js";
import { candles } from "../db/schema/index.js";
import { sql } from "drizzle-orm";

// ── Config ─────────────────────────────────────────────────────────────────────

const API_KEY = process.env.TWELVE_DATA_API_KEY;
if (!API_KEY) throw new Error("TWELVE_DATA_API_KEY is required in .env");

// Free tier: 8 requests/min → wait 8s between each request
const RATE_LIMIT_MS = 8_000;

// If a combo already has this many bars AND data is recent (within 30 days), skip it
const SKIP_THRESHOLD   = 5_000;
const RECENCY_DAYS     = 30; // data must have a candle within this many days to be "up to date"

// How far back to fetch (10 years from 2015-01-01)
const YEARS_BACK  = 10;
const START_DATE  = "2015-01-01";

// Max candles per Twelve Data request
const PAGE_SIZE = 5000;

// How many days to request per page (keeps each page under PAGE_SIZE candles)
const DAYS_PER_PAGE: Record<string, number> = {
  M5:  17,   // 288 bars/day → 17d ≈ 4896 bars
  M30: 100,  // 48 bars/day  → 100d ≈ 4800 bars
  H1:  200,  // 24 bars/day  → 200d ≈ 4800 bars
  H4:  800,  // 6 bars/day   → 800d ≈ 4800 bars
  D1:  5000, // 1 bar/day    → single request covers 5 years
};

// All 26 forex pairs
const FOREX_PAIRS = [
  "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD",
  "EURGBP", "EURJPY", "EURCHF", "EURAUD", "EURCAD",
  "GBPJPY", "GBPCHF", "GBPAUD", "GBPCAD",
  "AUDJPY", "CADJPY", "CHFJPY",
  "AUDNZD", "AUDCAD", "AUDCHF",
  "NZDJPY", "NZDCAD", "NZDCHF", "CADCHF",
] as const;

// Timeframes to import (ordered by priority — M5 first, then fills)
const TARGET_TIMEFRAMES = ["M5", "M30", "H1", "H4", "D1"] as const;

// Twelve Data symbol format
const TD_SYMBOL: Record<string, string> = {
  EURUSD: "EUR/USD", GBPUSD: "GBP/USD", USDJPY: "USD/JPY",
  USDCHF: "USD/CHF", AUDUSD: "AUD/USD", USDCAD: "USD/CAD", NZDUSD: "NZD/USD",
  EURGBP: "EUR/GBP", EURJPY: "EUR/JPY", EURCHF: "EUR/CHF",
  EURAUD: "EUR/AUD", EURCAD: "EUR/CAD",
  GBPJPY: "GBP/JPY", GBPCHF: "GBP/CHF", GBPAUD: "GBP/AUD", GBPCAD: "GBP/CAD",
  AUDJPY: "AUD/JPY", CADJPY: "CAD/JPY", CHFJPY: "CHF/JPY",
  AUDNZD: "AUD/NZD", AUDCAD: "AUD/CAD", AUDCHF: "AUD/CHF",
  NZDJPY: "NZD/JPY", NZDCAD: "NZD/CAD", NZDCHF: "NZD/CHF", CADCHF: "CAD/CHF",
};

const TD_INTERVAL: Record<string, string> = {
  M5: "5min", M30: "30min", H1: "1h", H4: "4h", D1: "1day",
};

// ── Helpers ────────────────────────────────────────────────────────────────────

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

function startDate(): Date {
  return new Date(START_DATE);
}

async function getExistingInfo(instrument: string, timeframe: string): Promise<{ count: number; lastTime: Date | null; firstTime: Date | null }> {
  const rows = await tsdb
    .select({
      count:   sql<string>`COUNT(*)`,
      maxTime: sql<string>`MAX(time)`,
      minTime: sql<string>`MIN(time)`,
    })
    .from(candles)
    .where(sql`instrument = ${instrument} AND timeframe = ${timeframe}`);
  return {
    count:     parseInt(rows[0]?.count ?? "0", 10),
    lastTime:  rows[0]?.maxTime ? new Date(rows[0].maxTime) : null,
    firstTime: rows[0]?.minTime ? new Date(rows[0].minTime) : null,
  };
}

async function getLastCandleTime(instrument: string, timeframe: string): Promise<Date | null> {
  const rows = await tsdb
    .select({ maxTime: sql<string>`MAX(time)` })
    .from(candles)
    .where(sql`instrument = ${instrument} AND timeframe = ${timeframe}`);
  const t = rows[0]?.maxTime;
  return t ? new Date(t) : null;
}

type TDCandle = {
  datetime: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string | null;
};

async function fetchPage(
  symbol: string,
  interval: string,
  startStr: string,
  endStr: string,
): Promise<{ values: TDCandle[]; creditsLeft: number }> {
  const params = new URLSearchParams({
    symbol,
    interval,
    outputsize: String(PAGE_SIZE),
    apikey:     API_KEY!,
    format:     "JSON",
    order:      "ASC",
    start_date: startStr,
    end_date:   endStr,
  });

  const res  = await fetch(`https://api.twelvedata.com/time_series?${params}`);
  const creditsLeft = parseInt(res.headers.get("Api-Credits-Left") ?? "999", 10);
  const data = await res.json() as { status?: string; code?: number; message?: string; values?: TDCandle[] };

  if (data.status === "error" || data.code) {
    throw new Error(`API error: ${data.message ?? JSON.stringify(data)}`);
  }

  return { values: data.values ?? [], creditsLeft };
}

async function importCombo(
  instrument: string,
  timeframe:  string,
  onCreditsUpdate: (n: number) => void,
): Promise<number> {
  const symbol   = TD_SYMBOL[instrument];
  const interval = TD_INTERVAL[timeframe];
  if (!symbol || !interval) return 0;

  const { lastTime, firstTime } = await getExistingInfo(instrument, timeframe);
  const targetStart = startDate();
  const now         = new Date();

  // Build list of date ranges to fetch:
  //   1. Backfill: targetStart → firstTime (if firstTime > targetStart)
  //   2. Forward:  lastTime+1m → now        (if lastTime < now)
  type Range = { from: Date; to: Date };
  const ranges: Range[] = [];

  if (!firstTime) {
    // No data at all — fetch full range
    ranges.push({ from: targetStart, to: now });
  } else {
    // Gap at the start (e.g. M5 starts 2021 but we want 2015)
    if (firstTime > targetStart) {
      ranges.push({ from: targetStart, to: new Date(firstTime.getTime() - 60_000) });
    }
    // Gap at the end (stale data)
    if (lastTime && lastTime < now) {
      ranges.push({ from: new Date(lastTime.getTime() + 60_000), to: now });
    }
  }

  if (ranges.length === 0) return 0;

  const daysPerPage = DAYS_PER_PAGE[timeframe] ?? 200;
  let total = 0;

  for (const range of ranges) {
    let pageStart = range.from;

    while (pageStart < range.to) {
      const pageEnd = new Date(pageStart);
      pageEnd.setDate(pageEnd.getDate() + daysPerPage);
      if (pageEnd > range.to) pageEnd.setTime(range.to.getTime());

      const startStr = pageStart.toISOString().slice(0, 19).replace("T", " ");
      const endStr   = pageEnd.toISOString().slice(0, 19).replace("T", " ");

      const { values, creditsLeft } = await fetchPage(symbol, interval, startStr, endStr);
      onCreditsUpdate(creditsLeft);

      if (creditsLeft <= 2) {
        throw new Error(`API credits exhausted (${creditsLeft} left) — rerun tomorrow`);
      }

      if (values.length > 0) {
        const rows = values.map((c) => ({
          time:       new Date(c.datetime),
          instrument,
          timeframe,
          open:       c.open,
          high:       c.high,
          low:        c.low,
          close:      c.close,
          volume:     c.volume ?? "0",
        }));

        const CHUNK = 500;
        for (let i = 0; i < rows.length; i += CHUNK) {
          await tsdb
            .insert(candles)
            .values(rows.slice(i, i + CHUNK))
            .onConflictDoNothing();
        }

        total += rows.length;
        const last = values[values.length - 1]!;
        pageStart  = new Date(new Date(last.datetime).getTime() + 60_000);
      } else {
        // No data in this window — advance past it
        pageStart = new Date(pageEnd.getTime() + 60_000);
      }

      if (pageStart < range.to) await sleep(RATE_LIMIT_MS);
    }
  }

  return total;
}

// ── CLI args ───────────────────────────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  let pair:  string | null   = null;
  let pairs: string[] | null = null;
  let tf:    string | null   = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pair"  && args[i + 1]) pair  = args[++i]!.toUpperCase();
    if (args[i] === "--pairs" && args[i + 1]) pairs = args[++i]!.toUpperCase().split(",").map((p) => p.trim());
    if (args[i] === "--tf"    && args[i + 1]) tf    = args[++i]!.toUpperCase();
  }
  return { pair, pairs, tf };
}

// ── Main ───────────────────────────────────────────────────────────────────────

async function run() {
  const { pair: filterPair, pairs: filterPairs, tf: filterTf } = parseArgs();

  // Resolve pair list: --pairs takes precedence over --pair, then all
  const pairs = filterPairs
    ? (filterPairs as string[]).filter((p) => (FOREX_PAIRS as readonly string[]).includes(p))
    : filterPair
    ? FOREX_PAIRS.filter((p) => p === filterPair)
    : [...FOREX_PAIRS];

  const timeframes = filterTf
    ? TARGET_TIMEFRAMES.filter((t) => t === filterTf)
    : [...TARGET_TIMEFRAMES];

  if (pairs.length === 0) {
    console.error(`No valid pairs found. Valid: ${FOREX_PAIRS.join(", ")}`);
    process.exit(1);
  }

  // Build the work list — skip combos already sufficiently populated
  type Job = { instrument: string; timeframe: string; existing: number };
  const jobs: Job[] = [];

  console.log("\n╔══════════════════════════════════════════════════════════╗");
  console.log("║   APEX — Targeted Forex Import (Twelve Data)           ║");
  console.log("╚══════════════════════════════════════════════════════════╝\n");
  console.log("Auditing DB for missing combos...\n");

  for (const instrument of pairs) {
    for (const timeframe of timeframes) {
      const { count, lastTime, firstTime } = await getExistingInfo(instrument, timeframe);
      const ageMs   = lastTime ? Date.now() - lastTime.getTime() : Infinity;
      const ageDays = Math.floor(ageMs / 86_400_000);
      const isRecent = ageDays <= RECENCY_DAYS;
      const targetStart = startDate();
      const needsBackfill = firstTime ? firstTime > targetStart : false;
      const isComplete  = count >= SKIP_THRESHOLD && isRecent && !needsBackfill;

      if (isComplete) {
        console.log(`  ✅ SKIP  ${instrument.padEnd(8)} ${timeframe.padEnd(4)} — ${count.toLocaleString()} bars, ${ageDays}d old`);
      } else {
        let reason: string;
        if (count === 0) {
          reason = "no data — full fetch";
        } else if (needsBackfill && !isRecent) {
          reason = `backfill (from ${firstTime!.toISOString().slice(0,10)}) + resume (last: ${lastTime!.toISOString().slice(0,10)})`;
        } else if (needsBackfill) {
          reason = `backfill needed — data starts ${firstTime!.toISOString().slice(0,10)}, want ${START_DATE}`;
        } else {
          reason = `stale (last: ${lastTime?.toISOString().slice(0, 10)}) — resume`;
        }
        console.log(`  🔄 FETCH ${instrument.padEnd(8)} ${timeframe.padEnd(4)} — ${reason}`);
        jobs.push({ instrument, timeframe, existing: count });
      }
    }
  }

  console.log(`\n${"─".repeat(60)}`);

  // Estimate API credits needed (pages per combo × 1 credit/page, 10yr history)
  const CREDIT_EST: Record<string, number> = {
    M5: 215, M30: 37, H1: 19, H4: 5, D1: 1,
  };
  const estimatedCredits = jobs.reduce((sum, j) => {
    const isFull = j.existing === 0;
    const est    = CREDIT_EST[j.timeframe] ?? 5;
    return sum + (isFull ? est : Math.max(1, Math.ceil(est * 0.15)));
  }, 0);

  const DAILY_BUDGET  = 780;
  const totalCombos   = pairs.length * timeframes.length;
  const doneCount     = totalCombos - jobs.length;

  console.log(`  ${jobs.length} combos to fetch  (${doneCount}/${totalCombos} already complete)`);
  console.log(`  ~${estimatedCredits} API credits needed today  |  daily budget: ${DAILY_BUDGET}/day`);
  if (estimatedCredits > DAILY_BUDGET) {
    const daysLeft = Math.ceil(estimatedCredits / DAILY_BUDGET);
    console.log(`\n  ⚠️  Needs ~${daysLeft} more day(s) of imports to complete.`);
    console.log(`  Script stops automatically at credit limit & resumes exactly where it left off.`);
    console.log(`  Re-run 'pnpm import:priority-forex' each day until done.\n`);
  } else {
    console.log(`  ✅ Should complete in today's credit budget.\n`);
  }
  console.log(`  ~${Math.ceil(jobs.length * RATE_LIMIT_MS / 1000 / 60)} min estimated runtime`);
  console.log(`${"─".repeat(60)}\n`);

  if (jobs.length === 0) {
    console.log("Nothing to import — all combos are up to date.");
    process.exit(0);
  }

  let totalWritten = 0;
  let reqNum = 0;
  let creditsLeft = 999;

  for (const { instrument, timeframe } of jobs) {
    reqNum++;
    process.stdout.write(
      `  [${String(reqNum).padStart(3)}/${jobs.length}] ${instrument.padEnd(8)} ${timeframe.padEnd(4)} ... `,
    );

    try {
      const written = await importCombo(instrument, timeframe, (c) => { creditsLeft = c; });
      totalWritten += written;
      const creditStr = creditsLeft < 999 ? ` (${creditsLeft} credits left)` : "";
      if (written > 0) {
        console.log(`✅ ${written.toLocaleString()} candles written${creditStr}`);
      } else {
        console.log(`⏭  already up to date${creditStr}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`❌ FAILED — ${msg}`);
      // Stop if out of credits
      if (msg.includes("credits exhausted")) {
        console.log("\n⚠️  Daily API credit limit reached. Rerun tomorrow to continue.\n");
        break;
      }
    }

    if (reqNum < jobs.length) await sleep(RATE_LIMIT_MS);
  }

  console.log(`\n${"═".repeat(60)}`);
  console.log(`  ✅ Import complete — ${totalWritten.toLocaleString()} total candles written`);
  console.log(`  Run 'pnpm check:data' to verify.\n`);
  process.exit(0);
}

run().catch((err) => {
  console.error("Import failed:", err);
  process.exit(1);
});
