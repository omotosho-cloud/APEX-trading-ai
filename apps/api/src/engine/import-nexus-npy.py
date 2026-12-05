"""
Import NEXUS-AI .npy candle data into APEX's Neon database.

Array layout per NEXUS config (FEATURES_PER_CANDLE = 8):
  col 0: open
  col 1: high
  col 2: low
  col 3: close
  col 4: volume
  col 5: atr_14
  col 6: spread
  col 7: return

Timestamps: separate _timestamps.npy file, Unix epoch seconds (float64)

Available pairs:  EURUSD, GBPUSD, USDJPY, GBPJPY (skip XAUUSD — not in APEX)
Available TFs:    M15, H1, H4

Usage:
  cd apps/api
  pip install numpy psycopg2-binary python-dotenv
  python src/engine/import-nexus-npy.py
"""

import os
import sys
import numpy as np
import psycopg2
from psycopg2.extras import execute_values
from datetime import datetime, timezone
from dotenv import load_dotenv

# Force UTF-8 output on Windows
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# ── Config ─────────────────────────────────────────────────────────────────────

# Load from apps/api/.env
load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), "../../.env"))

NEXUS_EXPORTS = r"C:\Users\SATISFY\github\NEXUS-AI\data\exports"

DATABASE_URL = os.getenv("DATABASE_URL") or os.getenv("TIMESCALE_URL")
if not DATABASE_URL:
    print("ERROR: DATABASE_URL not found in .env")
    sys.exit(1)

# NEXUS feature indices
OPEN_IDX   = 0
HIGH_IDX   = 1
LOW_IDX    = 2
CLOSE_IDX  = 3
VOL_IDX    = 4
# cols 5,6,7 are atr/spread/return — we don't need them for OHLCV backtest

# Pairs to import (XAUUSD skipped — not in APEX forex instrument list)
PAIRS = ["EURUSD", "GBPUSD", "USDJPY", "GBPJPY"]

# NEXUS TF → APEX TF name
# M15 data in NEXUS is mapped to both M15 in APEX
TIMEFRAMES = ["M15", "H1", "H4"]

# Chunk size for DB inserts
CHUNK = 2000

# ── DB ─────────────────────────────────────────────────────────────────────────

def get_conn():
    return psycopg2.connect(DATABASE_URL)

def upsert_chunk(conn, rows: list) -> int:
    if not rows:
        return 0
    with conn.cursor() as cur:
        execute_values(
            cur,
            """
            INSERT INTO candles (time, instrument, timeframe, open, high, low, close, volume)
            VALUES %s
            ON CONFLICT (time, instrument, timeframe) DO NOTHING
            """,
            rows,
            template="(%s, %s, %s, %s, %s, %s, %s, %s)",
            page_size=CHUNK,
        )
    conn.commit()
    return len(rows)

# ── Loader ─────────────────────────────────────────────────────────────────────

def load_pair_timeframe(pair: str, tf: str) -> int:
    ohlcv_path = os.path.join(NEXUS_EXPORTS, f"{pair}_{tf}.npy")
    ts_path    = os.path.join(NEXUS_EXPORTS, f"{pair}_{tf}_timestamps.npy")

    if not os.path.exists(ohlcv_path):
        print(f"  {pair:<10} {tf:<5} SKIP — {ohlcv_path} not found")
        return 0
    if not os.path.exists(ts_path):
        print(f"  {pair:<10} {tf:<5} SKIP — timestamps file not found")
        return 0

    ohlcv      = np.load(ohlcv_path)      # shape: (n_bars, 8)
    timestamps = np.load(ts_path)          # shape: (n_bars,) — Unix epoch seconds

    n_bars = min(len(ohlcv), len(timestamps))
    print(f"  {pair:<10} {tf:<5} {n_bars:>8,} bars loaded", end="", flush=True)

    if n_bars == 0:
        print(" — empty")
        return 0

    # Debug: show first row to verify format
    if ohlcv.ndim == 2:
        sample = ohlcv[0]
        print(f"\n    [debug] shape={ohlcv.shape}, row[0]={sample[:5]}, ts[0]={timestamps[0]}", end="")

    conn    = get_conn()
    total   = 0
    skipped = 0
    rows    = []

    for i in range(n_bars):
        ts  = float(timestamps[i])
        bar = ohlcv[i]

        o = float(bar[OPEN_IDX])
        h = float(bar[HIGH_IDX])
        l = float(bar[LOW_IDX])
        c = float(bar[CLOSE_IDX])
        v = float(bar[VOL_IDX])

        # Minimal sanity — only reject truly invalid bars
        # High/low inversion is the main real error to catch
        if not np.isfinite(o) or not np.isfinite(h) or not np.isfinite(l) or not np.isfinite(c):
            skipped += 1
            continue
        if o <= 0 or h <= 0 or l <= 0 or c <= 0:
            skipped += 1
            continue
        if h < l:  # only hard constraint — high must be >= low
            skipped += 1
            continue
        if not (0 < ts < 2_100_000_000):
            skipped += 1
            continue

        dt = datetime.fromtimestamp(ts, tz=timezone.utc)

        rows.append((
            dt, pair, tf,
            round(o, 8), round(h, 8), round(l, 8), round(c, 8), round(v, 8),
        ))

        if len(rows) >= CHUNK:
            total += upsert_chunk(conn, rows)
            rows = []

    # Flush remainder
    if rows:
        total += upsert_chunk(conn, rows)

    conn.close()

    date_first = datetime.fromtimestamp(float(timestamps[0]),  tz=timezone.utc).strftime("%Y-%m-%d")
    date_last  = datetime.fromtimestamp(float(timestamps[-1]), tz=timezone.utc).strftime("%Y-%m-%d")
    print(f"  →  {total:>8,} written, {skipped} skipped  ({date_first} → {date_last})")
    return total

# ── Main ───────────────────────────────────────────────────────────────────────

def main():
    print("\n==========================================================")
    print("   APEX -- Import NEXUS-AI .npy candle data")
    print("==========================================================")
    print(f"\n  Source : {NEXUS_EXPORTS}")
    print(f"  Pairs  : {', '.join(PAIRS)}")
    print(f"  TFs    : {', '.join(TIMEFRAMES)}")
    print(f"  DB     : {DATABASE_URL[:40]}...\n")

    # Test connection
    try:
        c = get_conn(); c.close()
        print("  OK: Database connection\n")
    except Exception as e:
        print(f"  ❌ DB connection failed: {e}")
        sys.exit(1)

    grand_total = 0

    for pair in PAIRS:
        print(f"\n  ── {pair} ──────────────────────────────────────────────")
        for tf in TIMEFRAMES:
            try:
                n = load_pair_timeframe(pair, tf)
                grand_total += n
            except Exception as e:
                print(f"  {pair:<10} {tf:<5} ERROR: {e}")

    print(f"\n\n  Done. Total rows inserted: {grand_total:,}")
    print("\n  Run backtests:")
    print("    pnpm backtest:htf-fvg  --instrument EURUSD")
    print("    pnpm backtest:multi-tf --instrument EURUSD")
    print("    pnpm backtest:pullback --instrument EURUSD")
    print("    pnpm backtest:htf-fvg  --instrument GBPUSD")
    print("    pnpm backtest:htf-fvg  --instrument USDJPY\n")

if __name__ == "__main__":
    main()
