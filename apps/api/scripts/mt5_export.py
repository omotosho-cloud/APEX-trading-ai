#!/usr/bin/env python3
"""Export completed MT5 candles and current bid/ask snapshots for APEX.

Requires the official MetaTrader5 Python package and a logged-in MT5 desktop
terminal. This collector is intentionally read-only and refuses real accounts.
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import MetaTrader5 as mt5

TIMEFRAMES = {
    "M5": mt5.TIMEFRAME_M5,
    "M15": mt5.TIMEFRAME_M15,
    "M30": mt5.TIMEFRAME_M30,
    "H1": mt5.TIMEFRAME_H1,
    "H4": mt5.TIMEFRAME_H4,
}
SUPPORTED_SYMBOLS = ("XAUUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "NZDUSD")
DEFAULT_SYMBOLS = SUPPORTED_SYMBOLS
DEFAULT_TIMEFRAMES = ("M5", "M15", "M30", "H1", "H4")


def utc_iso(timestamp: int | float) -> str:
    return datetime.fromtimestamp(timestamp, tz=timezone.utc).isoformat(timespec="seconds")


def normalize_symbol(value: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", value.upper())


def resolve_symbol(target: str, available: list[Any], explicit: str | None = None) -> Any:
    requested = explicit or target
    exact = [item for item in available if normalize_symbol(item.name) == normalize_symbol(requested)]
    if len(exact) == 1:
        return exact[0]

    if not explicit:
        prefix = [item for item in available if normalize_symbol(item.name).startswith(normalize_symbol(target))]
        if len(prefix) == 1:
            return prefix[0]
        if len(prefix) > 1:
            names = ", ".join(item.name for item in prefix[:12])
            raise RuntimeError(
                f"Ambiguous broker symbols for {target}: {names}. "
                "Pass an explicit --symbol-map TARGET=BROKER_SYMBOL."
            )

    if len(exact) > 1:
        names = ", ".join(item.name for item in exact)
        raise RuntimeError(f"Multiple exact matches for {requested}: {names}")

    suggestions = [
        item.name for item in available
        if normalize_symbol(target) in normalize_symbol(item.name)
    ][:12]
    suffix = f" Possible matches: {', '.join(suggestions)}" if suggestions else ""
    raise RuntimeError(
        f"Could not resolve {target} to broker symbol {requested}.{suffix} "
        "Check Market Watch or pass --symbol-map TARGET=BROKER_SYMBOL."
    )


def parse_symbol_map(values: list[str]) -> dict[str, str]:
    result: dict[str, str] = {}
    for value in values:
        if "=" not in value:
            raise ValueError(f"Invalid --symbol-map '{value}'. Expected TARGET=BROKER_SYMBOL.")
        target, broker_symbol = value.split("=", 1)
        if not target.strip() or not broker_symbol.strip():
            raise ValueError(f"Invalid --symbol-map '{value}'. Both names are required.")
        result[target.strip().upper()] = broker_symbol.strip()
    return result


def validate_rates(rates: Any, target: str, timeframe: str) -> list[Any]:
    if rates is None:
        raise RuntimeError(f"MT5 returned no rates for {target} {timeframe}: {mt5.last_error()}")
    rows = list(rates)
    if not rows:
        raise RuntimeError(f"No candle history returned for {target} {timeframe}.")

    previous_time = 0
    for row in rows:
        timestamp = int(row["time"])
        values = [float(row[key]) for key in ("open", "high", "low", "close")]
        open_price, high, low, close = values
        if timestamp <= previous_time:
            raise RuntimeError(f"Duplicate or out-of-order candle timestamp in {target} {timeframe}.")
        if any(value <= 0 for value in values):
            raise RuntimeError(f"Non-positive OHLC value in {target} {timeframe} at {utc_iso(timestamp)}.")
        if high < max(open_price, close, low) or low > min(open_price, close, high):
            raise RuntimeError(f"Invalid OHLC relationship in {target} {timeframe} at {utc_iso(timestamp)}.")
        previous_time = timestamp
    return rows


def write_candles(output_dir: Path, target: str, timeframe: str, rates: list[Any]) -> dict[str, Any]:
    path = output_dir / f"{target}_{timeframe}.csv"
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(("time", "open", "high", "low", "close", "volume"))
        for row in rates:
            writer.writerow((
                utc_iso(int(row["time"])),
                repr(float(row["open"])),
                repr(float(row["high"])),
                repr(float(row["low"])),
                repr(float(row["close"])),
                str(int(row["tick_volume"])),
            ))
    return {
        "file": path.name,
        "count": len(rates),
        "first_candle_utc": utc_iso(int(rates[0]["time"])),
        "last_candle_utc": utc_iso(int(rates[-1]["time"])),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only MT5 exporter for APEX's six instruments")
    parser.add_argument("--output", type=Path, default=Path(r"C:\apex-data"))
    parser.add_argument("--symbols", nargs="+", choices=SUPPORTED_SYMBOLS, default=list(DEFAULT_SYMBOLS))
    parser.add_argument("--timeframes", nargs="+", choices=tuple(TIMEFRAMES), default=list(DEFAULT_TIMEFRAMES))
    parser.add_argument("--bars", type=int, default=3000, help="Completed candles per symbol/timeframe")
    parser.add_argument("--terminal", type=str, help="Optional path to terminal64.exe")
    parser.add_argument(
        "--symbol-map", action="append", default=[],
        help="Explicit broker mapping, e.g. XAUUSD=XAUUSD.a (repeatable)",
    )
    args = parser.parse_args()

    if args.bars < 210:
        parser.error("--bars must be at least 210; APEX indicators need sufficient history.")

    try:
        symbol_map = parse_symbol_map(args.symbol_map)
    except ValueError as error:
        parser.error(str(error))

    initialized = mt5.initialize(args.terminal) if args.terminal else mt5.initialize()
    if not initialized:
        print(f"MT5 initialize failed: {mt5.last_error()}", file=sys.stderr)
        return 1

    try:
        terminal = mt5.terminal_info()
        account = mt5.account_info()
        if terminal is None or account is None:
            raise RuntimeError(f"Unable to read terminal/account state: {mt5.last_error()}")
        if not terminal.connected:
            raise RuntimeError("MT5 terminal is not connected to the broker.")
        if account.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO:
            raise RuntimeError(
                "Safety stop: this exporter only runs on a DEMO account. "
                "Switch MT5 to your demo account before running it."
            )

        available = list(mt5.symbols_get() or [])
        if not available:
            raise RuntimeError(f"No broker symbols are available: {mt5.last_error()}")

        args.output.mkdir(parents=True, exist_ok=True)
        manifest: dict[str, Any] = {
            "source": "MetaTrader 5 desktop terminal",
            "account_mode": "demo",
            "server": account.server,
            "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "terminal_version": mt5.version(),
            "requested_symbols": args.symbols,
            "timeframes": args.timeframes,
            "bars_requested_per_series": args.bars,
            "symbols": {},
        }
        live_ticks: dict[str, Any] = {}

        for target in args.symbols:
            target = target.upper()
            symbol = resolve_symbol(target, available, symbol_map.get(target))
            if not mt5.symbol_select(symbol.name, True):
                raise RuntimeError(f"Could not select {symbol.name}: {mt5.last_error()}")

            info = mt5.symbol_info(symbol.name)
            tick = mt5.symbol_info_tick(symbol.name)
            if info is None:
                raise RuntimeError(f"Could not read symbol metadata for {symbol.name}: {mt5.last_error()}")
            if tick is None or tick.bid <= 0 or tick.ask <= 0 or tick.ask < tick.bid:
                raise RuntimeError(f"Invalid or unavailable bid/ask tick for {symbol.name}: {mt5.last_error()}")

            manifest["symbols"][target] = {
                "broker_symbol": symbol.name,
                "digits": info.digits,
                "point": info.point,
                "trade_tick_size": info.trade_tick_size,
                "trade_tick_value": info.trade_tick_value,
                "contract_size": info.trade_contract_size,
                "volume_min": info.volume_min,
                "volume_max": info.volume_max,
                "volume_step": info.volume_step,
                "currency_base": info.currency_base,
                "currency_profit": info.currency_profit,
                "currency_margin": info.currency_margin,
                "series": {},
            }
            live_ticks[target] = {
                "broker_symbol": symbol.name,
                "time_utc": utc_iso(int(tick.time)),
                "bid": float(tick.bid),
                "ask": float(tick.ask),
                "spread_price": float(tick.ask - tick.bid),
                "spread_points": float((tick.ask - tick.bid) / info.point) if info.point else None,
            }

            for timeframe in args.timeframes:
                # Position 0 is the forming candle. Position 1 is the latest completed candle.
                rates = mt5.copy_rates_from_pos(symbol.name, TIMEFRAMES[timeframe], 1, args.bars)
                validated = validate_rates(rates, target, timeframe)
                summary = write_candles(args.output, target, timeframe, validated)
                manifest["symbols"][target]["series"][timeframe] = summary
                print(
                    f"{target:8} {timeframe:4} {summary['count']:>6} bars "
                    f"{summary['first_candle_utc']} -> {summary['last_candle_utc']}"
                )

        (args.output / "mt5_export_manifest.json").write_text(
            json.dumps(manifest, indent=2), encoding="utf-8"
        )
        (args.output / "mt5_live_ticks.json").write_text(
            json.dumps(live_ticks, indent=2), encoding="utf-8"
        )
        print(f"\nExport complete: {args.output.resolve()}")
        print("No orders were submitted. Only completed candles and read-only quotes were collected.")
        return 0
    except Exception as error:
        print(f"MT5 export failed: {error}", file=sys.stderr)
        return 1
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
