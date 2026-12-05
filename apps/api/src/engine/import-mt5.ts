import "dotenv/config";
import { tsdb } from "../db/client.js";
import { candles } from "../db/schema/index.js";
import { readFileSync, existsSync } from "fs";
import { basename, join } from "path";

const DATA_PATH = process.env.MT5_DATA_PATH ?? "C:\\apex-data";
const SUPPORTED_TIMEFRAMES = new Set(["M15", "H1", "H4"]);

type ManifestSeries = {
  file: string;
  count: number;
  first_candle_utc: string;
  last_candle_utc: string;
};

type ExportManifest = {
  account_mode: string;
  generated_at_utc: string;
  symbols: Record<string, {
    broker_symbol: string;
    series: Record<string, ManifestSeries>;
  }>;
};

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

function parseAndValidateCSV(
  filepath: string,
  instrument: string,
  timeframe: string,
  expected: ManifestSeries,
): CandleRow[] {
  const content = readFileSync(filepath, "utf-8").replace(/^\uFEFF/, "");
  const lines = content.split(/\r?\n/).filter((line) => line.length > 0);

  if (lines.shift() !== "time,open,high,low,close,volume") {
    throw new Error("Unexpected CSV header.");
  }

  const rows: CandleRow[] = [];
  let previousTime = 0;

  for (const [index, line] of lines.entries()) {
    const parts = line.split(",");
    if (parts.length !== 6) {
      throw new Error(`Malformed CSV row ${index + 2}: expected 6 columns.`);
    }

    const [timeText, openText, highText, lowText, closeText, volumeText] = parts;
    if (!timeText || !openText || !highText || !lowText || !closeText || !volumeText) {
      throw new Error(`Missing value in CSV row ${index + 2}.`);
    }

    const timestamp = Date.parse(timeText);
    const values = [openText, highText, lowText, closeText, volumeText].map(Number);
    const open = values[0]!;
    const high = values[1]!;
    const low = values[2]!;
    const close = values[3]!;
    const volume = values[4]!;

    if (!Number.isFinite(timestamp) || !timeText.endsWith("+00:00") && !timeText.endsWith("Z")) {
      throw new Error(`Invalid UTC timestamp in CSV row ${index + 2}: ${timeText}`);
    }
    if (timestamp <= previousTime) {
      throw new Error(`Duplicate or out-of-order timestamp in CSV row ${index + 2}.`);
    }
    if (values.some((value) => !Number.isFinite(value)) ||
        open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0) {
      throw new Error(`Invalid numeric value in CSV row ${index + 2}.`);
    }
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      throw new Error(`Invalid OHLC relationship in CSV row ${index + 2}.`);
    }

    previousTime = timestamp;
    rows.push({
      time: new Date(timestamp),
      instrument,
      timeframe,
      open: open.toString(),
      high: high.toString(),
      low: low.toString(),
      close: close.toString(),
      volume: volume.toString(),
    });
  }

  if (rows.length !== expected.count) {
    throw new Error(`Manifest expects ${expected.count} rows but CSV contains ${rows.length}.`);
  }

  const first = rows[0]?.time.toISOString();
  const last = rows.at(-1)?.time.toISOString();
  if (
    first !== new Date(expected.first_candle_utc).toISOString() ||
    last !== new Date(expected.last_candle_utc).toISOString()
  ) {
    throw new Error("CSV first/last timestamps do not match the export manifest.");
  }

  return rows;
}

async function insertRows(rows: CandleRow[]): Promise<number> {
  const CHUNK = 500;
  let inserted = 0;

  for (let i = 0; i < rows.length; i += CHUNK) {
    const result = await tsdb
      .insert(candles)
      .values(rows.slice(i, i + CHUNK))
      .onConflictDoNothing()
      .returning({ time: candles.time });
    inserted += result.length;
  }

  return inserted;
}

async function run() {
  if (!existsSync(DATA_PATH)) {
    throw new Error(`Data path not found: ${DATA_PATH}. Run the MT5 exporter first.`);
  }

  const manifestPath = join(DATA_PATH, "mt5_export_manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Export manifest not found: ${manifestPath}. Refusing to scan CSV files without a manifest.`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as ExportManifest;
  if (manifest.account_mode !== "demo") {
    throw new Error("Safety stop: the MT5 export manifest is not marked as a demo account.");
  }
  if (!manifest.generated_at_utc || !manifest.symbols || Object.keys(manifest.symbols).length === 0) {
    throw new Error("Export manifest is missing its generation time or symbol series.");
  }

  console.log("\nAPEX — MT5 manifest-verified historical import");
  console.log(`Source: ${DATA_PATH}`);
  console.log(`Manifest generated: ${manifest.generated_at_utc}`);

  // Validate every manifest-listed file before writing any rows to the database.
  const pending: CandleRow[][] = [];
  for (const [rawInstrument, symbol] of Object.entries(manifest.symbols)) {
    const instrument = rawInstrument.toUpperCase();
    if (!/^[A-Z0-9]{1,12}$/.test(instrument) || !symbol.series) {
      throw new Error(`Invalid instrument entry in manifest: ${rawInstrument}`);
    }

    for (const [rawTimeframe, summary] of Object.entries(symbol.series)) {
      const timeframe = rawTimeframe.toUpperCase();
      if (!SUPPORTED_TIMEFRAMES.has(timeframe)) {
        throw new Error(`Unsupported MT5 timeframe in manifest: ${timeframe}`);
      }
      if (!summary.file || basename(summary.file) !== summary.file || !Number.isInteger(summary.count) || summary.count <= 0) {
        throw new Error(`Invalid file metadata for ${instrument} ${timeframe}.`);
      }

      const filepath = join(DATA_PATH, summary.file);
      if (!existsSync(filepath)) {
        throw new Error(`Manifest-listed CSV is missing: ${filepath}`);
      }

      const rows = parseAndValidateCSV(filepath, instrument, timeframe, summary);
      pending.push(rows);
      console.log(`  Validated ${instrument.padEnd(8)} ${timeframe.padEnd(4)} ${rows.length.toLocaleString()} candles`);
    }
  }

  let parsed = 0;
  let inserted = 0;
  for (const rows of pending) {
    const count = await insertRows(rows);
    parsed += rows.length;
    inserted += count;
    const first = rows[0]!.time.toISOString().slice(0, 10);
    const last = rows.at(-1)!.time.toISOString().slice(0, 10);
    console.log(`  Imported ${rows[0]!.instrument.padEnd(8)} ${rows[0]!.timeframe.padEnd(4)} parsed=${rows.length} inserted=${count} (${first} → ${last})`);
  }

  console.log(`\nImport finished. Parsed: ${parsed.toLocaleString()} | Newly inserted: ${inserted.toLocaleString()} | Existing/skipped: ${(parsed - inserted).toLocaleString()}\n`);
}

run().catch((error) => {
  console.error("\nMT5 import failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
