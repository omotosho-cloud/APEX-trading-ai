# MT5 data ingestion (Windows)

This first-stage collector reads from an already installed and logged-in MetaTrader 5 desktop terminal. It is **read-only**: it does not submit, modify, or close orders, and it refuses to run unless the active account is a demo account.

## 1. Prepare the terminal

1. Open MetaTrader 5 and log in to your broker's **demo** account.
2. Open Market Watch and make sure XAUUSD, EURUSD and GBPUSD are visible. If the broker uses suffixes (for example, `XAUUSD.a`), the collector can resolve a unique prefix match automatically.
3. In MT5, open a chart for each requested instrument/timeframe if the broker has not downloaded enough history yet. MT5 only exposes history available to the terminal; the chart-history limit can also constrain the returned bars.

## 2. Install the Python connector

Use a 64-bit Windows Python installation compatible with the installed MT5 terminal:

```powershell
py -m pip install --upgrade MetaTrader5
```

The official package connects to the local terminal through the MT5 Python integration. Do not put your account password in source code or commit it to the repository.

## 3. Export a first dataset

From the repository root:

```powershell
py apps/api/scripts/mt5_export.py --output C:\\apex-data --symbols XAUUSD EURUSD GBPUSD --timeframes M15 H1 H4 --bars 3000
```

If your broker uses a non-standard symbol name and automatic resolution is ambiguous, specify it explicitly:

```powershell
py apps/api/scripts/mt5_export.py --output C:\\apex-data --symbol-map XAUUSD=XAUUSD.a --symbol-map EURUSD=EURUSD --symbol-map GBPUSD=GBPUSD
```

The script exports only completed candles (it deliberately skips MT5 bar position 0, which is still forming). It validates chronological ordering and OHLC relationships before writing.

Expected files:

- `XAUUSD_M15.csv`, `XAUUSD_H1.csv`, `XAUUSD_H4.csv`
- Equivalent files for EURUSD and GBPUSD
- `mt5_export_manifest.json`: resolved broker symbols and instrument contract metadata
- `mt5_live_ticks.json`: a one-time bid/ask snapshot for each instrument

All candle timestamps and tick timestamps are written as UTC ISO-8601 values. Keep the manifest with the exported files; broker symbol names and contract specifications matter for later risk and sizing work.

## 4. Import into APEX

After the export succeeds, configure `MT5_DATA_PATH=C:\\apex-data` in the API environment and run:

```powershell
pnpm --filter @apex/api import:mt5
pnpm --filter @apex/api check:data
```

The existing importer reads the candle CSV files. The manifest and tick snapshot are retained as source evidence but are not yet persisted in the candle table. Do not treat this first-stage import as proof of a live streaming feed or as permission to enable live execution.

## 5. What this milestone proves (and does not prove)

A successful export proves that this Windows machine can read broker demo candles and quotes through its MT5 terminal. It does not yet prove continuous ingestion, feed freshness monitoring, spread-aware backtesting, strategy profitability, or paper-order lifecycle correctness. Those are separate milestones.

The official MT5 Python API documents terminal initialization, symbol metadata, bar retrieval, and tick retrieval:
- https://www.mql5.com/en/docs/python_metatrader5
- https://www.mql5.com/en/docs/python_metatrader5/mt5initialize_py
- https://www.mql5.com/en/docs/python_metatrader5/mt5copyratesrange_py
