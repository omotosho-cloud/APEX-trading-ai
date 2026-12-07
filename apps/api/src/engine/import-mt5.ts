import "dotenv/config";
import { tsdb } from "../db/client.js";
import { candles } from "../db/schema/index.js";
import { and, eq, gte, lte } from "drizzle-orm";
import { readFileSync, existsSync } from "fs";
import { basename, join } from "path";

const DATA_PATH = process.env.MT5_DATA_PATH ?? "C:\\apex-data";
const SUPPORTED_INSTRUMENTS = new Set(["XAUUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "NZDUSD"]);
const SUPPORTED_TIMEFRAMES = ["M5", "M15", "M30", "H1", "H4"] as const;
const APPLY_IMPORT = process.argv.includes("--apply");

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

type SeriesComparison = {
  instrument: string;
  timeframe: string;
  parsed: number;
  newRows: CandleRow[];
  identical: number;
  different: Array<{
    time: string;
    differences: Array<{ field: string; database: string; mt5: string }>;
  }>;
};

function parseAndValidateCSV(filepath: string, instrument: string, timeframe: string, expected: ManifestSeries): CandleRow[] {
  const content = readFileSync(filepath, "utf-8").replace(/^\uFEFF/, "");
  const lines = content.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.shift() !== "time,open,high,low,close,volume") throw new Error("Unexpected CSV header.");

  const rows: CandleRow[] = [];
  let previousTime = 0;
  for (const [index, line] of lines.entries()) {
    const parts = line.split(",");
    if (parts.length !== 6) throw new Error("Malformed CSV row " + (index + 2) + ": expected 6 columns.");
    const [timeText, openText, highText, lowText, closeText, volumeText] = parts;
    if (!timeText || !openText || !highText || !lowText || !closeText || !volumeText) {
      throw new Error("Missing value in CSV row " + (index + 2) + ".");
    }

    const timestamp = Date.parse(timeText);
    const values = [openText, highText, lowText, closeText, volumeText].map(Number);
    const open = values[0]!;
    const high = values[1]!;
    const low = values[2]!;
    const close = values[3]!;
    const volume = values[4]!;

    if (!Number.isFinite(timestamp) || (!timeText.endsWith("+00:00") && !timeText.endsWith("Z"))) {
      throw new Error("Invalid UTC timestamp in CSV row " + (index + 2) + ": " + timeText);
    }
    if (timestamp <= previousTime) throw new Error("Duplicate or out-of-order timestamp in CSV row " + (index + 2) + ".");
    if (values.some((value) => !Number.isFinite(value)) || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0) {
      throw new Error("Invalid numeric value in CSV row " + (index + 2) + ".");
    }
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      throw new Error("Invalid OHLC relationship in CSV row " + (index + 2) + ".");
    }

    previousTime = timestamp;
    rows.push({
      time: new Date(timestamp), instrument, timeframe,
      open: open.toString(), high: high.toString(), low: low.toString(),
      close: close.toString(), volume: volume.toString(),
    });
  }

  if (rows.length !== expected.count) throw new Error("Manifest expects " + expected.count + " rows but CSV contains " + rows.length + ".");
  const first = rows[0]?.time.toISOString();
  const last = rows.at(-1)?.time.toISOString();
  if (first !== new Date(expected.first_candle_utc).toISOString() || last !== new Date(expected.last_candle_utc).toISOString()) {
    throw new Error("CSV first/last timestamps do not match the export manifest.");
  }
  return rows;
}

function normalized(value: string | number): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new Error("Encountered a non-finite database candle value.");
  return numeric.toFixed(8);
}

async function compareSeries(instrument: string, timeframe: string, rows: CandleRow[]): Promise<SeriesComparison> {
  const existing = await tsdb.select().from(candles).where(and(
    eq(candles.instrument, instrument),
    eq(candles.timeframe, timeframe),
    gte(candles.time, rows[0]!.time),
    lte(candles.time, rows.at(-1)!.time),
  ));
  const byTimestamp = new Map(existing.map((row) => [row.time.toISOString(), row]));
  const newRows: CandleRow[] = [];
  const different: Array<{
    time: string;
    differences: Array<{ field: string; database: string; mt5: string }>;
  }> = [];
  let identical = 0;

  for (const row of rows) {
    const stored = byTimestamp.get(row.time.toISOString());
    if (!stored) {
      newRows.push(row);
      continue;
    }
    const differences = (["open", "high", "low", "close", "volume"] as const)
      .filter((field) => normalized(stored[field]) !== normalized(row[field]))
      .map((field) => ({
        field,
        database: String(stored[field]),
        mt5: String(row[field]),
      }));
    if (differences.length) different.push({ time: row.time.toISOString(), differences });
    else identical += 1;
  }
  return { instrument, timeframe, parsed: rows.length, newRows, identical, different };
}

type DatabaseIntegrityIssue = {
  time: string;
  instrument: string;
  timeframe: string;
  reasons: string[];
  values: { open: string; high: string; low: string; close: string; volume: string };
};

function databaseIntegrityIssues(rows: Array<{
  time: Date;
  instrument: string;
  timeframe: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}>): DatabaseIntegrityIssue[] {
  const issues: DatabaseIntegrityIssue[] = [];
  for (const row of rows) {
    const open = Number(row.open);
    const high = Number(row.high);
    const low = Number(row.low);
    const close = Number(row.close);
    const volume = Number(row.volume);
    const reasons: string[] = [];

    if (![open, high, low, close, volume].every(Number.isFinite)) reasons.push("non-finite value");
    else {
      if (open <= 0 || high <= 0 || low <= 0 || close <= 0) reasons.push("non-positive OHLC");
      if (high < Math.max(open, close, low)) reasons.push("high below another OHLC value");
      if (low > Math.min(open, close, high)) reasons.push("low above another OHLC value");
      if (volume < 0) reasons.push("negative volume");
    }

    if (reasons.length) {
      issues.push({
        time: row.time.toISOString(),
        instrument: row.instrument,
        timeframe: row.timeframe,
        reasons,
        values: {
          open: String(row.open), high: String(row.high), low: String(row.low),
          close: String(row.close), volume: String(row.volume),
        },
      });
    }
  }
  return issues;
}

async function insertRows(rows: CandleRow[]): Promise<number> {
  const CHUNK = 500;
  let inserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const result = await tsdb.insert(candles).values(rows.slice(i, i + CHUNK))
      .onConflictDoNothing().returning({ time: candles.time });
    inserted += result.length;
  }
  return inserted;
}

async function run() {
  if (!existsSync(DATA_PATH)) throw new Error("Data path not found: " + DATA_PATH + ". Run the MT5 exporter first.");
  const manifestPath = join(DATA_PATH, "mt5_export_manifest.json");
  if (!existsSync(manifestPath)) throw new Error("Export manifest not found: " + manifestPath + ". Refusing to scan CSV files without a manifest.");

  const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as ExportManifest;
  if (manifest.account_mode !== "demo") throw new Error("Safety stop: the MT5 export manifest is not marked as a demo account.");
  if (!manifest.generated_at_utc || !manifest.symbols || Object.keys(manifest.symbols).length !== SUPPORTED_INSTRUMENTS.size) {
    throw new Error("Manifest must contain all six supported instruments and a generation timestamp.");
  }

  console.log("\\nAPEX — MT5 historical candle comparison");
  console.log("Source: " + DATA_PATH);
  console.log("Manifest generated: " + manifest.generated_at_utc);
  console.log(APPLY_IMPORT
    ? "Mode: APPLY (insert missing rows only; existing differences block the import)"
    : "Mode: DRY RUN (database is read-only)");

  const comparisons: SeriesComparison[] = [];
  for (const [rawInstrument, symbol] of Object.entries(manifest.symbols)) {
    const instrument = rawInstrument.toUpperCase();
    if (!SUPPORTED_INSTRUMENTS.has(instrument) || !symbol.series) {
      throw new Error("Unsupported or malformed instrument entry in manifest: " + rawInstrument);
    }

    for (const timeframe of SUPPORTED_TIMEFRAMES) {
      const summary = symbol.series[timeframe];
      if (!summary) throw new Error("Manifest is missing required series: " + instrument + " " + timeframe);
      if (!summary.file || basename(summary.file) !== summary.file || !Number.isInteger(summary.count) || summary.count <= 0) {
        throw new Error("Invalid file metadata for " + instrument + " " + timeframe + ".");
      }
      const filepath = join(DATA_PATH, summary.file);
      if (!existsSync(filepath)) throw new Error("Manifest-listed CSV is missing: " + filepath);

      const rows = parseAndValidateCSV(filepath, instrument, timeframe, summary);
      const comparison = await compareSeries(instrument, timeframe, rows);
      comparisons.push(comparison);
      console.log(
        "  " + instrument.padEnd(8) + " " + timeframe.padEnd(4) +
        " parsed=" + comparison.parsed.toLocaleString() +
        " new=" + comparison.newRows.length.toLocaleString() +
        " same=" + comparison.identical.toLocaleString() +
        " different=" + comparison.different.length.toLocaleString(),
      );
      if (comparison.different.length) {
        const fieldCounts = new Map<string, number>();
        for (const conflict of comparison.different) {
          for (const difference of conflict.differences) {
            fieldCounts.set(difference.field, (fieldCounts.get(difference.field) ?? 0) + 1);
          }
        }
        console.log(
          "    Field mismatch counts: " +
          ["open", "high", "low", "close", "volume"]
            .filter((field) => fieldCounts.has(field))
            .map((field) => field + "=" + fieldCounts.get(field))
            .join(" "),
        );
      }
      for (const conflict of comparison.different.slice(0, 3)) {
        console.log("    DIFFERENCE " + conflict.time);
        for (const difference of conflict.differences) {
          console.log(
            "      " + difference.field +
            ": database=" + difference.database +
            " mt5=" + difference.mt5,
          );
        }
      }
      if (comparison.different.length > 3) {
        console.log("    ... " + (comparison.different.length - 3) + " additional differing candles");
      }
    }
  }

  // Read-only audit of existing database rows in the imported ranges.
  const integrityRows = await Promise.all(comparisons.map(async (comparison) => {
    const first = comparison.newRows[0]?.time ??
      (comparison.different[0] ? new Date(comparison.different[0].time) : null);
    // Use the manifest's full source range, not just timestamps with differences.
    const symbol = manifest.symbols[comparison.instrument];
    const summary = symbol?.series[comparison.timeframe];
    if (!summary) return [];
    const csvPath = join(DATA_PATH, summary.file);
    const sourceRows = parseAndValidateCSV(csvPath, comparison.instrument, comparison.timeframe, summary);
    return tsdb.select().from(candles).where(and(
      eq(candles.instrument, comparison.instrument),
      eq(candles.timeframe, comparison.timeframe),
      gte(candles.time, sourceRows[0]!.time),
      lte(candles.time, sourceRows.at(-1)!.time),
    ));
  }));
  const integrityIssues = databaseIntegrityIssues(integrityRows.flat());
  const issueCounts = new Map<string, number>();
  for (const issue of integrityIssues) {
    const key = issue.instrument + " " + issue.timeframe;
    issueCounts.set(key, (issueCounts.get(key) ?? 0) + 1);
  }
  console.log("\\nExisting database integrity audit (read-only): " +
    integrityIssues.length.toLocaleString() + " invalid candles in overlapping ranges");
  for (const [series, count] of issueCounts) console.log("  " + series.padEnd(13) + count.toLocaleString() + " invalid");
  for (const issue of integrityIssues.slice(0, 10)) {
    console.log("  INVALID " + issue.instrument + " " + issue.timeframe + " " + issue.time +
      ": " + issue.reasons.join("; ") +
      " [O=" + issue.values.open + " H=" + issue.values.high +
      " L=" + issue.values.low + " C=" + issue.values.close +
      " V=" + issue.values.volume + "]");
  }
  if (integrityIssues.length > 10) {
    console.log("  ... " + (integrityIssues.length - 10).toLocaleString() + " additional invalid database candles");
  }

  const parsed = comparisons.reduce((sum, item) => sum + item.parsed, 0);
  const newCount = comparisons.reduce((sum, item) => sum + item.newRows.length, 0);
  const identical = comparisons.reduce((sum, item) => sum + item.identical, 0);
  const different = comparisons.reduce((sum, item) => sum + item.different.length, 0);
  console.log("\\nComparison totals: parsed=" + parsed.toLocaleString() + " new=" + newCount.toLocaleString() +
    " identical=" + identical.toLocaleString() + " different=" + different.toLocaleString());

  if (!APPLY_IMPORT) {
    console.log("Dry run complete. No database rows were written.");
    console.log("Review the comparison before running with --apply.");
    return;
  }
  if (different > 0) {
    throw new Error("Apply stopped: " + different + " existing candles differ from MT5. No rows were inserted. Back up and explicitly resolve these differences before importing.");
  }

  let inserted = 0;
  for (const comparison of comparisons) {
    if (comparison.newRows.length) inserted += await insertRows(comparison.newRows);
  }
  console.log("\\nImport complete. Parsed=" + parsed.toLocaleString() + " inserted=" + inserted.toLocaleString() +
    " already-identical=" + identical.toLocaleString());
}

run().catch((error) => {
  console.error("\\nMT5 import failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
