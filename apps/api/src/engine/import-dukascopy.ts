import "dotenv/config";
import { getHistoricalRates } from "dukascopy-node";
import { tsdb } from "../db/client.js";
import { candles } from "../db/schema/index.js";
import { sql } from "drizzle-orm";

// ── Config ─────────────────────────────────────────────────────────────────────

const FOREX_PAIRS: Record<string, string> = {
  // Majors
  EURUSD: "eurusd", GBPUSD: "gbpusd", USDJPY: "usdjpy",
  USDCHF: "usdchf", AUDUSD: "audusd", NZDUSD: "nzdusd", USDCAD: "usdcad",
  // Minors
  EURGBP: "eurgbp", EURJPY: "eurjpy", EURCHF: "eurchf",
  EURAUD: "euraud", EURCAD: "eurcad",
  GBPJPY: "gbpjpy", GBPCHF: "gbpchf", GBPAUD: "gbpaud", GBPCAD: "gbpcad",
  AUDJPY: "audjpy", CADJPY: "cadjpy", CHFJPY: "chfjpy",
  AUDNZD: "audnzd", AUDCAD: "audcad", AUDCHF: "audchf",
  NZDJPY: "nzdjpy", NZDCAD: "nzdcad", NZDCHF: "nzdchf",
  CADCHF: "cadchf",
};

type DukaTimeframe = "m5" | "m30" | "h1" | "h4" | "d1";

const TIMEFRAMES: Record<string, DukaTimeframe> = {
  M5: "m5", M30: "m30", H1: "h1", H4: "h4", D1: "d1",
};

const FROM = new Date("2015-01-01");
const TO   = new Date();

// How many months to fetch per chunk — smaller = more polite to Dukascopy CDN
// M5 has the most data per day so needs smaller chunks
const CHUNK_MONTHS: Record<string, number> = {
  m5:  3,   // 3 months of M5 ≈ ~26k bars — manageable chunk
  m30: 12,  // 1 year of M30 ≈ ~17.5k bars
  h1:  24,  // 2 years of H1
  h4:  48,  // 4 years of H4
  d1:  120, // 10 years of D1 in one shot
};

// Delay between each chunk request to avoid 429s
const CHUNK_DELAY_MS = 1_500;

// Delay between timeframes for the same pair
const TF_DELAY_MS = 2_000;

// Max retries per chunk on failure
const MAX_RETRIES = 3;

// ── Helpers ────────────────────────────────────────────────────────────────────

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

// ── Per-chunk fetcher with retry ───────────────────────────────────────────────

async function fetchChunk(
  dukaPair:      string,
  dukaTimeframe: DukaTimeframe,
  from:          Date,
  to:            Date,
): Promise<number[][] | null> {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const data = await getHistoricalRates({
        instrument: dukaPair as any,
        dates:      { from, to },
        timeframe:  dukaTimeframe,
        format:     "array",
        useCache:   false,
      });
      return (data ?? []) as number[][];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < MAX_RETRIES) {
        // Back off longer on each retry
        await sleep(attempt * 3_000);
      } else {
        process.stdout.write(`[retry ${attempt} failed: ${msg.slice(0, 60)}] `);
        return null;
      }
    }
  }
  return null;
}

// ── Per instrument/timeframe importer ─────────────────────────────────────────

async function importPair(
  instrument:    string,
  dukaPair:      string,
  timeframe:     string,
  dukaTimeframe: DukaTimeframe,
): Promise<number> {
  process.stdout.write(`  ${instrument.padEnd(10)} ${timeframe.padEnd(4)} ... `);

  // Check what's already in DB — resume from last candle
  const existing = await tsdb
    .select({ maxTime: sql<string>`MAX(time)`, minTime: sql<string>`MIN(time)` })
    .from(candles)
    .where(sql`instrument = ${instrument} AND timeframe = ${timeframe}`);

  const lastTime  = existing[0]?.maxTime ? new Date(existing[0].maxTime) : null;
  const firstTime = existing[0]?.minTime ? new Date(existing[0].minTime) : null;

  // Determine what ranges need fetching:
  // 1. Backfill: FROM → firstTime (if we don't have data back to FROM)
  // 2. Forward:  lastTime+1min → TO (if data is stale)
  type Range = { from: Date; to: Date; label: string };
  const ranges: Range[] = [];

  if (!lastTime) {
    // No data at all — full fetch
    ranges.push({ from: FROM, to: TO, label: "full" });
  } else {
    // Gap at start (e.g. DB has 2021→now but we want 2015→now)
    if (firstTime && firstTime > new Date(FROM.getTime() + 86_400_000)) {
      ranges.push({ from: FROM, to: new Date(firstTime.getTime() - 60_000), label: "backfill" });
    }
    // Gap at end
    const resumeFrom = new Date(lastTime.getTime() + 60_000);
    if (resumeFrom < TO) {
      ranges.push({ from: resumeFrom, to: TO, label: "resume" });
    }
  }

  if (ranges.length === 0) {
    console.log("already up to date");
    return 0;
  }

  const chunkMonths = CHUNK_MONTHS[dukaTimeframe] ?? 12;
  let total = 0;
  let firstBar: string | null = null;
  let lastBar:  string | null = null;

  for (const range of ranges) {
    let cursor = range.from;

    while (cursor < range.to) {
      const chunkEnd = new Date(Math.min(addMonths(cursor, chunkMonths).getTime(), range.to.getTime()));

      const bars = await fetchChunk(dukaPair, dukaTimeframe, cursor, chunkEnd);

      if (bars && bars.length > 0) {
        const rows = bars.map((bar) => ({
          time:       new Date(bar[0]!),
          instrument,
          timeframe,
          open:       bar[1]!.toString(),
          high:       bar[2]!.toString(),
          low:        bar[3]!.toString(),
          close:      bar[4]!.toString(),
          volume:     (bar[5] ?? 0).toString(),
        }));

        const CHUNK = 500;
        for (let i = 0; i < rows.length; i += CHUNK) {
          await tsdb.insert(candles).values(rows.slice(i, i + CHUNK)).onConflictDoNothing();
        }

        total += rows.length;
        if (!firstBar) firstBar = rows[0]!.time.toISOString().slice(0, 10);
        lastBar = rows[rows.length - 1]!.time.toISOString().slice(0, 10);

        // Advance cursor past last received bar
        cursor = new Date(rows[rows.length - 1]!.time.getTime() + 60_000);
      } else {
        // No data in this window (holiday/weekend gap) — advance past it
        cursor = chunkEnd;
      }

      // Polite delay between chunks
      if (cursor < range.to) await sleep(CHUNK_DELAY_MS);
    }
  }

  if (total > 0) {
    console.log(`${total.toLocaleString()} candles  (${firstBar} → ${lastBar})`);
  } else {
    console.log("no data returned");
  }

  return total;
}

// ── Main ───────────────────────────────────────────────────────────────────────

async function run() {
  // CLI args: optional --pair EURUSD and/or --tf M5
  const args = process.argv.slice(2);

  let pairArg: string | null = null;
  let tfArg:   string | null = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pair" && args[i + 1]) pairArg = args[++i]!.toUpperCase();
    if (args[i] === "--tf"   && args[i + 1]) tfArg   = args[++i]!.toUpperCase();
  }

  const pairsToRun = pairArg
    ? Object.entries(FOREX_PAIRS).filter(([k]) => k === pairArg)
    : Object.entries(FOREX_PAIRS);

  const tfsToRun = tfArg
    ? Object.entries(TIMEFRAMES).filter(([k]) => k === tfArg)
    : Object.entries(TIMEFRAMES);

  if (pairsToRun.length === 0) {
    console.error(`Unknown pair: ${pairArg}`);
    process.exit(1);
  }

  const total_combos = pairsToRun.length * tfsToRun.length;

  console.log("\n╔══════════════════════════════════════════════╗");
  console.log("║   APEX — Dukascopy Historical Import        ║");
  console.log("╚══════════════════════════════════════════════╝");
  console.log(`\n  Pairs      : ${pairArg ?? "all 26"}`);
  console.log(`  Timeframes : ${tfArg ?? "M5, M30, H1, H4, D1"}`);
  console.log(`  From       : 2015-01-01`);
  console.log(`  Combos     : ${total_combos}`);
  console.log(`  Resumable  : yes — safe to re-run anytime\n`);

  let total = 0;
  let combo = 0;

  for (const [instrument, dukaPair] of pairsToRun) {
    for (const [timeframe, dukaTimeframe] of tfsToRun) {
      combo++;
      const count = await importPair(instrument, dukaPair, timeframe, dukaTimeframe);
      total += count;
      // Pause between timeframes to stay under rate limit
      if (combo < total_combos) await sleep(TF_DELAY_MS);
    }
  }

  console.log(`\n✅ Done. Total candles written: ${total.toLocaleString()}`);
  console.log(`Run 'pnpm check:data' to verify.\n`);
  process.exit(0);
}

run().catch((err) => { console.error("Import failed:", err); process.exit(1); });
