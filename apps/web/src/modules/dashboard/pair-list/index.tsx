"use client";

import { PairTile } from "@apex/ui";
import type { Signal } from "@apex/types";

// ── Major pairs — USD on one side ─────────────────────────────────────────────
const MAJOR_PAIRS = [
  "EURUSD", "GBPUSD", "USDJPY", "USDCHF",
  "AUDUSD", "USDCAD", "NZDUSD",
] as const;

// ── Minor pairs — no USD ──────────────────────────────────────────────────────
const EUR_CROSSES  = ["EURGBP", "EURJPY", "EURCHF", "EURAUD", "EURCAD"] as const;
const GBP_CROSSES  = ["GBPJPY", "GBPCHF", "GBPAUD", "GBPCAD"] as const;
const JPY_CROSSES  = ["AUDJPY", "CADJPY", "CHFJPY", "NZDJPY"] as const;
const OTHER_MINORS = ["AUDNZD", "AUDCAD", "AUDCHF", "NZDCAD", "NZDCHF", "CADCHF"] as const;

type PairListProps = {
  signals: Signal[];
  activePair: string;
  onSelect: (instrument: string) => void;
};

type SectionProps = {
  label:     string;
  pairs:     readonly string[];
  signals:   Signal[];
  activePair: string;
  onSelect:  (instrument: string) => void;
};

function PairSection({ label, pairs, signals, activePair, onSelect }: SectionProps) {
  const signalsFor = (instrument: string) =>
    signals.filter((s) => s.instrument === instrument);

  return (
    <div>
      <p className="px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-widest text-text-muted">
        {label}
      </p>
      {pairs.map((inst) => (
        <PairTile
          key={inst}
          instrument={inst}
          signals={signalsFor(inst)}
          isActive={activePair === inst}
          onClick={() => onSelect(inst)}
        />
      ))}
    </div>
  );
}

export default function PairList({ signals, activePair, onSelect }: PairListProps) {
  return (
    <aside className="w-52 shrink-0 border-r border-surface-border bg-surface overflow-y-auto">
      <div className="p-2 space-y-0.5">
        <PairSection
          label="Majors"
          pairs={MAJOR_PAIRS}
          signals={signals}
          activePair={activePair}
          onSelect={onSelect}
        />
        <div className="my-1 border-t border-surface-border" />
        <PairSection
          label="EUR Crosses"
          pairs={EUR_CROSSES}
          signals={signals}
          activePair={activePair}
          onSelect={onSelect}
        />
        <div className="my-1 border-t border-surface-border" />
        <PairSection
          label="GBP Crosses"
          pairs={GBP_CROSSES}
          signals={signals}
          activePair={activePair}
          onSelect={onSelect}
        />
        <div className="my-1 border-t border-surface-border" />
        <PairSection
          label="JPY Crosses"
          pairs={JPY_CROSSES}
          signals={signals}
          activePair={activePair}
          onSelect={onSelect}
        />
        <div className="my-1 border-t border-surface-border" />
        <PairSection
          label="Other Minors"
          pairs={OTHER_MINORS}
          signals={signals}
          activePair={activePair}
          onSelect={onSelect}
        />
      </div>
    </aside>
  );
}
