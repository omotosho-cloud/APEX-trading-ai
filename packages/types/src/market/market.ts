import { z } from "zod";

export const CandleSchema = z.object({
  time: z.string().datetime(),
  instrument: z.string(),
  timeframe: z.string(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number(),
});
export type Candle = z.infer<typeof CandleSchema>;

export const CalendarEventSchema = z.object({
  id: z.string().uuid(),
  event_time: z.string().datetime(),
  currency: z.string(),
  impact: z.enum(["low", "medium", "high"]),
  title: z.string(),
  forecast: z.string().nullable(),
  previous: z.string().nullable(),
  fetched_at: z.string().datetime(),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

export const FOREX_PAIRS = [
  "EURUSD", "GBPUSD", "USDJPY", "USDCHF",
  "AUDUSD", "USDCAD", "NZDUSD",
  "EURGBP", "EURJPY", "GBPJPY",
] as const;

export const CRYPTO_PAIRS = [
  "BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT",
] as const;

// ── Deriv Synthetic Indices ───────────────────────────────────────────────────
// Volatility Indices: algorithmically generated, defined volatility levels
export const VOLATILITY_PAIRS = [
  "R_10",   // Volatility 10 Index
  "R_25",   // Volatility 25 Index
  "R_50",   // Volatility 50 Index
  "R_75",   // Volatility 75 Index
  "R_100",  // Volatility 100 Index
] as const;

// 1-second tick variants — same underlying as above but higher frequency
export const VOLATILITY_1S_PAIRS = [
  "1HZ10V",  // Volatility 10 (1s)
  "1HZ25V",  // Volatility 25 (1s)
  "1HZ50V",  // Volatility 50 (1s)
  "1HZ75V",  // Volatility 75 (1s)
  "1HZ100V", // Volatility 100 (1s)
] as const;

// Crash/Boom: spike instruments — sharp price spikes at defined average intervals
export const CRASH_BOOM_PAIRS = [
  "CRASH300N",  // Crash 300
  "CRASH500",   // Crash 500
  "CRASH1000",  // Crash 1000
  "BOOM300N",   // Boom 300
  "BOOM500",    // Boom 500
  "BOOM1000",   // Boom 1000
] as const;

// Step Index: moves in fixed increments of 0.10
export const STEP_PAIRS = [
  "stpRNG", // Step Index
] as const;

// Range Break: breaks out of a range at defined average intervals
export const RANGE_BREAK_PAIRS = [
  "RDBULL",  // Range Break 100
  "RDBEAR",  // Range Break 200
] as const;

export const SYNTHETIC_PAIRS = [
  ...VOLATILITY_PAIRS,
  ...VOLATILITY_1S_PAIRS,
  ...CRASH_BOOM_PAIRS,
  ...STEP_PAIRS,
  ...RANGE_BREAK_PAIRS,
] as const;

export const ALL_INSTRUMENTS = [
  ...FOREX_PAIRS,
  ...CRYPTO_PAIRS,
  ...SYNTHETIC_PAIRS,
] as const;

export type Instrument = typeof ALL_INSTRUMENTS[number];

// Classify instrument family at runtime
export function isSynthetic(instrument: string): boolean {
  return (SYNTHETIC_PAIRS as readonly string[]).includes(instrument);
}
export function isForex(instrument: string): boolean {
  return (FOREX_PAIRS as readonly string[]).includes(instrument);
}
export function isCrypto(instrument: string): boolean {
  return (CRYPTO_PAIRS as readonly string[]).includes(instrument);
}

export const TIMEFRAMES = ["M5", "M15", "M30", "H1", "H4", "D1", "W1"] as const;

// ── Pip / point values per lot ────────────────────────────────────────────────
// Synthetics use "points" not pips. Deriv contract sizes vary; these are
// approximations for lot-size calculations. Update when you know exact
// contract specs from your Deriv account type.
export const PIP_VALUE_PER_LOT: Record<string, number> = {
  // Forex
  EURUSD: 10.0, GBPUSD: 10.0, USDJPY: 9.09,
  USDCHF: 10.0, AUDUSD: 10.0, USDCAD: 7.69,
  NZDUSD: 10.0, GBPJPY: 9.09, EURJPY: 9.09,
  EURGBP: 10.0,
  // Crypto
  BTCUSDT: 1.0, ETHUSDT: 1.0, BNBUSDT: 1.0,
  SOLUSDT: 1.0, XRPUSDT: 1.0,
  // Volatility Indices (1 point = $1 per standard contract on Deriv)
  R_10: 1.0, R_25: 1.0, R_50: 1.0, R_75: 1.0, R_100: 1.0,
  "1HZ10V": 1.0, "1HZ25V": 1.0, "1HZ50V": 1.0, "1HZ75V": 1.0, "1HZ100V": 1.0,
  // Crash/Boom (same contract structure as Volatility)
  CRASH300N: 1.0, CRASH500: 1.0, CRASH1000: 1.0,
  BOOM300N: 1.0, BOOM500: 1.0, BOOM1000: 1.0,
  // Step Index
  stpRNG: 1.0,
  // Range Break
  RDBULL: 1.0, RDBEAR: 1.0,
};

// ── Typical spread in points ──────────────────────────────────────────────────
// Synthetics have fixed spreads defined by Deriv; values below are approximate.
export const TYPICAL_SPREAD: Record<string, number> = {
  // Forex (in pips)
  EURUSD: 0.1, GBPUSD: 0.2, USDJPY: 0.1,
  USDCHF: 0.2, AUDUSD: 0.2, USDCAD: 0.3,
  NZDUSD: 0.3, EURGBP: 0.2, EURJPY: 0.3,
  GBPJPY: 0.5,
  // Crypto
  BTCUSDT: 8.0, ETHUSDT: 0.5,
  BNBUSDT: 0.1, SOLUSDT: 0.05, XRPUSDT: 0.001,
  // Volatility Indices (in points)
  R_10: 0.2, R_25: 0.5, R_50: 1.0, R_75: 2.0, R_100: 4.0,
  "1HZ10V": 0.2, "1HZ25V": 0.5, "1HZ50V": 1.0, "1HZ75V": 2.0, "1HZ100V": 4.0,
  // Crash/Boom (spikes dominate so spread is secondary)
  CRASH300N: 1.0, CRASH500: 1.0, CRASH1000: 0.5,
  BOOM300N: 1.0, BOOM500: 1.0, BOOM1000: 0.5,
  // Step Index (moves in 0.10 increments)
  stpRNG: 0.1,
  // Range Break
  RDBULL: 2.0, RDBEAR: 2.0,
};

// ── Entry buffer ──────────────────────────────────────────────────────────────
// How far price can move from entry before the signal is considered expired.
// Synthetics use point-based buffers rather than pip-based.
export const ENTRY_BUFFER: Record<string, number> = {
  // Forex
  EURUSD: 0.0005, GBPUSD: 0.0005, USDJPY: 0.0005,
  USDCHF: 0.0005, AUDUSD: 0.0005, USDCAD: 0.0005,
  NZDUSD: 0.0005, EURGBP: 0.0005, EURJPY: 0.0010,
  GBPJPY: 0.0010,
  // Crypto
  BTCUSDT: 50.0, ETHUSDT: 5.0,
  BNBUSDT: 0.5, SOLUSDT: 0.1, XRPUSDT: 0.001,
  // Volatility Indices (buffer = ~1 ATR at the M5 level, roughly)
  R_10: 0.5, R_25: 1.0, R_50: 2.0, R_75: 5.0, R_100: 10.0,
  "1HZ10V": 0.5, "1HZ25V": 1.0, "1HZ50V": 2.0, "1HZ75V": 5.0, "1HZ100V": 10.0,
  // Crash/Boom (wide buffer to accommodate spike behaviour)
  CRASH300N: 5.0, CRASH500: 5.0, CRASH1000: 3.0,
  BOOM300N: 5.0, BOOM500: 5.0, BOOM1000: 3.0,
  // Step Index
  stpRNG: 0.5,
  // Range Break
  RDBULL: 5.0, RDBEAR: 5.0,
};
