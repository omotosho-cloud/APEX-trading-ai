import "dotenv/config";
import { tsdb } from "../db/client.js";
import { candles } from "../db/schema/index.js";
import { sql } from "drizzle-orm";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";

// Default path — override with: MT5_DATA_PATH=C:\your\path pnpm import:mt5
const DATA_PATH = process.env.MT5_DATA_PATH ?? "C:\\apex-data";

type CandleRow = {
  time: Date;
  instrument: string;
  timeframe: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
};

function parseCSV(filepath: string, instrument: string, timeframe: string): CandleRow[] {
  const content = readFileSync(filepath, "utf-8");
  // Normalise Windows line endings
  const lines = content.replace(/\r/g, "").trim().split("\n");

  // Skip header
  const rows: CandleRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;

    // MT5 exports with comma or semicolon separators
    const sep   = line.includes(";") ? ";" : ",";
    const parts = line.split(sep);
    if (parts.length < 6) continue;

    const [timeStr, open, high, low, close, volume] = parts;
    if (!timeStr || !open || !high || !low || !close) continue;

    // MT5 exports time as "2024.01.15 09:00" — convert dots to dashes
    // and add T separator so Date constructor parses it correctly
    const normalized = timeStr.trim().replace(/\./g, "-").replace(" ", "T");
    const time = new Date(normalized);
    if (isNaN(time.getTime())) continue;

    rows.push({
      time,
      instrument,
      timeframe,
      open:   parseFloat(open.trim()).toString(),
      high:   parseFloat(high.trim()).toString(),
      low:    parseFloat(low.trim()).toString(),
      close:  parseFloat(close.trim()).toString(),
      volume: parseFloat((volume ?? "0").trim()).toString(),
    });
  }

  return rows;
}

async function insertRows(rows: CandleRow[]) {
  const CHUNK = 200; // smaller chunks = shorter-lived connections
  const MAX_RETRIES = 5;
  const RETRY_DELAY_MS = 3_000;

  for (let i = 0; i < rows.length; i += CHUNK) {
    const batch = rows.slice(i, i + CHUNK);
    let attempt = 0;

    while (true) {
      try {
        await tsdb
          .insert(candles)
          .values(batch)
          .onConflictDoNothing();
        break; // success — move to next chunk
      } catch (err) {
        attempt++;
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt >= MAX_RETRIES) throw new Error(`chunk ${i}–${i + CHUNK} failed after ${MAX_RETRIES} retries: ${msg}`);
        // Brief pause before retry — gives Neon time to recover
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
      }
    }
  }
}

async function run() {
  if (!existsSync(DATA_PATH)) {
    console.error(`\n❌ Data path not found: ${DATA_PATH}`);
    console.error(`   Run the MT5 export script first, or set MT5_DATA_PATH env var\n`);
    process.exit(1);
  }

  const files = readdirSync(DATA_PATH).filter((f) => f.endsWith(".csv"));

  if (files.length === 0) {
    console.error(`\n❌ No CSV files found in: ${DATA_PATH}\n`);
    process.exit(1);
  }

  console.log(`\n╔══════════════════════════════════════════════╗`);
  console.log(`║       APEX — MT5 Historical Import          ║`);
  console.log(`╚══════════════════════════════════════════════╝`);
  console.log(`\n  Source: ${DATA_PATH}`);
  console.log(`  Files found: ${files.length}\n`);

  let totalCandles = 0;

  for (const file of files.sort()) {
    // Expect filename format: EURUSD_H4.csv
    const name = file.replace(".csv", "");
    const parts = name.split("_");
    if (parts.length < 2) {
      console.log(`  ⚠️  Skipping unrecognised filename: ${file}`);
      continue;
    }

    const instrument = parts[0]!.toUpperCase();
    const timeframe  = parts[1]!.toUpperCase();

    process.stdout.write(`  ${instrument.padEnd(10)} ${timeframe.padEnd(4)} ... `);

    try {
      const rows = parseCSV(join(DATA_PATH, file), instrument, timeframe);
      if (rows.length === 0) { console.log("0 rows parsed — check CSV format"); continue; }

      // Resume: skip rows already in DB (find last inserted time)
      const existing = await tsdb
        .select({ maxTime: sql<string>`MAX(time)` })
        .from(candles)
        .where(sql`instrument = ${instrument} AND timeframe = ${timeframe}`);

      const lastTime = existing[0]?.maxTime ? new Date(existing[0].maxTime) : null;
      const toInsert = lastTime
        ? rows.filter((r) => r.time > lastTime)
        : rows;

      if (toInsert.length === 0) {
        console.log(`already up to date (${rows.length.toLocaleString()} rows in DB)`);
        continue;
      }

      if (lastTime) {
        process.stdout.write(`(resuming from ${lastTime.toISOString().slice(0,10)}, ${toInsert.length.toLocaleString()} new rows) `);
      }

      await insertRows(toInsert);
      totalCandles += toInsert.length;
      console.log(`${toInsert.length.toLocaleString()} candles  (${toInsert[0]!.time.toISOString().slice(0,10)} → ${toInsert[toInsert.length-1]!.time.toISOString().slice(0,10)})`);
    } catch (err) {
      console.error(`FAILED — ${err instanceof Error ? err.message : err}`);
    }
  }

  console.log(`\n  ✅ Import complete. Total candles written: ${totalCandles.toLocaleString()}`);
  console.log(`  Run 'pnpm check:data' to verify, then 'pnpm backtest:live'\n`);
  process.exit(0);
}

run().catch((err) => { console.error("Import failed:", err); process.exit(1); });
