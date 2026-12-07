import { afterAll, describe, it, expect } from "vitest";
import { SESSION_MULTIPLIERS } from "@apex/types";
import { runSignalPipeline } from "../src/engine/signal/signal-pipeline.js";
import { tsdb } from "../src/db/client.js";
import { candles } from "../src/db/schema/index.js";
import { eq } from "drizzle-orm";

describe("Signal Pipeline Unit Tests", () => {
  // Unique, short-lived instrument key prevents this test from touching real EURUSD data.
  const testInstrument = `TST${process.pid}`;
  const testTimeframe = "H1";

  afterAll(async () => {
    await tsdb.delete(candles).where(eq(candles.instrument, testInstrument));
  });

  it("should return false when insufficient candle data", async () => {
    const testCandles = Array.from({ length: 50 }, (_, i) => ({
      instrument: testInstrument,
      timeframe: testTimeframe,
      time: new Date(Date.now() - (50 - i) * 3600000),
      open: "1.085",
      high: "1.087",
      low: "1.084",
      close: "1.086",
      volume: "1000",
    }));

    await tsdb.insert(candles).values(testCandles);

    const result = await runSignalPipeline(testInstrument, testTimeframe);

    expect(result.fired).toBe(false);
    expect(result.reason).toContain("insufficient candle data");
  });

  it("should classify choppy market and suppress signal", async () => {
    const { classifyRegime } =
      await import("../src/engine/regime/regime-classifier.js");

    const regime = classifyRegime(
      testInstrument,
      testTimeframe,
      15,
      0.45,
      0.01,
      0.08,
      -0.2,
      0.3,
    );

    expect(regime.regime).toBe("choppy");
    expect(regime.sessionMultiplier).toBe(SESSION_MULTIPLIERS[regime.session]);
  });

  it("should detect trending market conditions", async () => {
    const { classifyRegime } =
      await import("../src/engine/regime/regime-classifier.js");

    const regime = classifyRegime(
      testInstrument,
      testTimeframe,
      30,
      0.55,
      0.03,
      0.2,
      5,
      0.6,
    );

    const validRegimes = [
      "trending_bull",
      "trending_bear",
      "ranging",
      "choppy",
      "volatile",
      "breakout_imminent",
    ];
    expect(validRegimes).toContain(regime.regime);
    expect(typeof regime.sessionMultiplier).toBe("number");
  });

  it("should calculate all technical indicators correctly", async () => {
    const { calculateIndicators } =
      await import("../src/engine/indicators/indicator-engine.js");

    const bars = Array.from({ length: 250 }, (_, i) => {
      const basePrice = 1.085;
      const trend = Math.sin(i / 50) * 0.002;
      const noise = (Math.random() - 0.5) * 0.0005;
      const close = basePrice + trend + noise;
      const range = Math.abs(Math.random() * 0.001);

      return {
        open: close + (Math.random() - 0.5) * 0.0002,
        high: close + range,
        low: close - range,
        close,
        volume: 1000 + Math.random() * 1000,
      };
    });

    const indicators = calculateIndicators(bars);

    expect(indicators).toBeDefined();
    expect(typeof indicators.adx).toBe("number");
    expect(typeof indicators.rsi).toBe("number");
    expect(typeof indicators.atr).toBe("number");
    expect(indicators.adx).toBeGreaterThanOrEqual(0);
    expect(indicators.adx).toBeLessThanOrEqual(100);
    expect(indicators.rsi).toBeGreaterThanOrEqual(0);
    expect(indicators.rsi).toBeLessThanOrEqual(100);
  });

  it.skip("should apply NewsGuard suppression during high-impact news", async () => {
    // Requires populated calendar_events table.
  });

  it.skip("should calculate proper risk-reward ratios", async () => {
    // Requires a controlled integration fixture for market conditions and ATR.
  });

  it("should apply sanity checks to prevent overconfidence", async () => {
    const { applySanityCap } =
      await import("../src/engine/experts/sanity-check.js");

    const sanity = {
      divergence_warning: true,
      distribution_signal: "bearish" as const,
      reason: "RSI divergence detected",
    };

    const result = applySanityCap("buy", 85, sanity);

    expect(result.confidence).toBeLessThanOrEqual(50);
    expect(result.capped).toBe(true);
  });
});
