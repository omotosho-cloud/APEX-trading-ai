const FEATURES = [
  {
    icon: "📐",
    title: "HTF Structure Analysis",
    desc: "H4 defines the real trend. Higher Highs + Higher Lows = bullish. Lower Lows + Lower Highs = bearish. Only trades in the direction of H4 structure are taken.",
  },
  {
    icon: "💧",
    title: "Liquidity Sweep Detection",
    desc: "M5 breaks against H4 trend are identified as stop hunts, not real reversals. Price sweeping below a swing low in a bullish H4 structure is a buy opportunity.",
  },
  {
    icon: "⚖️",
    title: "Fair Value Gap Entry",
    desc: "After a liquidity sweep, the impulse candle leaves an imbalance (FVG). Entry is triggered when price returns to fill the gap — a high-probability continuation setup.",
  },
  {
    icon: "🧠",
    title: "Mixture-of-Experts AI",
    desc: "6 expert agents vote in parallel — HTF FVG (40% weight), Technical, Smart Money, Macro, Quant, and Sentiment. Signal only fires when consensus is reached.",
  },
  {
    icon: "🛡️",
    title: "NewsGuard Protection",
    desc: "Automatically suppresses signals 30 minutes before and after high-impact events — NFP, CPI, FOMC, GDP, Central Bank decisions. Protects against news volatility spikes.",
  },
  {
    icon: "📱",
    title: "Telegram Alerts",
    desc: "Instant signal alerts to your Telegram for high-confidence setups (≥70%). Full entry, SL, TP levels, R:R ratio, and AI narrative in every message.",
  },
];

export default function LandingFeatures() {
  return (
    <section id="features" className="mx-auto max-w-6xl px-4 pb-24">
      <div className="text-center mb-12">
        <h2 className="text-3xl font-bold text-text-primary mb-3">
          Institutional logic. Retail access.
        </h2>
        <p className="text-text-secondary max-w-xl mx-auto">
          APEX reads markets the way institutions do — structure, liquidity, and imbalance —
          then delivers actionable signals across 26 forex pairs.
        </p>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {FEATURES.map((f) => (
          <div
            key={f.title}
            className="bg-surface-card border border-surface-border rounded-xl p-5 hover:border-primary/40 transition-colors"
          >
            <div className="text-2xl mb-3">{f.icon}</div>
            <h3 className="font-semibold text-text-primary mb-2">{f.title}</h3>
            <p className="text-sm text-text-secondary leading-relaxed">{f.desc}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
