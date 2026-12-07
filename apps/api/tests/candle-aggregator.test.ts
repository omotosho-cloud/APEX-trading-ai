import { afterAll, describe, it, expect } from "vitest";
import { CandleAggregator } from "../src/engine/market-data/candle-aggregator.js";

describe("CandleAggregator", () => {
  it("aggregates ordered ticks and emits a completed M5 candle", () => {
    const aggregator = new CandleAggregator();
    const emitted: Array<{ timeframe: string; close: number; high: number; low: number }> = [];
    aggregator.on("candle", (candle) => {
      if (candle.timeframe === "M5") emitted.push(candle);
    });

    const start = new Date("2026-12-07T10:00:00.000Z");
    aggregator.tick("EURUSD", 1.1000, 1, start);
    aggregator.tick("EURUSD", 1.1010, 2, new Date(start.getTime() + 60_000));
    aggregator.tick("EURUSD", 1.0990, 3, new Date(start.getTime() + 2 * 60_000));
    aggregator.tick("EURUSD", 1.1005, 4, new Date(start.getTime() + 5 * 60_000));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      timeframe: "M5",
      close: 1.0990,
      high: 1.1010,
      low: 1.0990,
    });
  });

  it("ignores out-of-order ticks within the active candle", () => {
    const aggregator = new CandleAggregator();
    const emitted: Array<{ timeframe: string; close: number; high: number; low: number }> = [];
    aggregator.on("candle", (candle) => {
      if (candle.timeframe === "M5") emitted.push(candle);
    });

    const start = new Date("2026-12-07T10:00:00.000Z");
    aggregator.tick("EURUSD", 1.1000, 1, start);
    aggregator.tick("EURUSD", 1.1010, 1, new Date(start.getTime() + 3 * 60_000));
    aggregator.tick("EURUSD", 9.0000, 100, new Date(start.getTime() + 2 * 60_000));
    aggregator.tick("EURUSD", 1.1005, 1, new Date(start.getTime() + 5 * 60_000));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      close: 1.1010,
      high: 1.1010,
      low: 1.1000,
    });
  });

  it("ignores invalid prices, volumes, and timestamps", () => {
    const aggregator = new CandleAggregator();
    const emitted: unknown[] = [];
    aggregator.on("candle", (candle) => emitted.push(candle));

    const start = new Date("2026-12-07T10:00:00.000Z");
    aggregator.tick("EURUSD", Number.NaN, 1, start);
    aggregator.tick("EURUSD", 1.1, -1, start);
    aggregator.tick("EURUSD", 1.1, 1, new Date(Number.NaN));
    aggregator.tick("EURUSD", 1.1, 1, start);
    aggregator.tick("EURUSD", 1.2, 1, new Date(start.getTime() + 5 * 60_000));

    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted.every((candle) => {
      const value = candle as { open: number; high: number; low: number; close: number };
      return value.open === 1.1 && value.high === 1.1 && value.low === 1.1 && value.close === 1.1;
    })).toBe(true);
  });
});
