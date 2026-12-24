"""Historical prices shared by scanner, research and runtime execution.

Only public price data is cached. Callers always receive their own frame so
indicator calculation cannot corrupt another strategy's input.
"""
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

import pandas as pd
import yfinance as yf

_CACHE = {}


def strategy_interval(config=None):
    config = config or {}
    strategy = config.get("strategyJson") or config.get("strategy_json") or {}
    timeframe = strategy.get("executable", {}).get("timeframe", {}).get("primary", "1D")
    intervals = {"1H": "1h", "4H": "4h", "1D": "1d", "1W": "1wk"}
    if timeframe not in intervals:
        raise ValueError(f"Unsupported strategy timeframe: {timeframe}")
    return intervals[timeframe]


def annualization_periods(config=None, symbol=None, dates=None):
    config = config or {}
    symbol = str(symbol or config.get("symbol") or "")
    singapore = symbol.upper().endswith(".SI") or str(config.get("market") or "").upper() in {"SG", "SGX", "XSES"}
    # XSES has two sessions totaling seven hours (09-12 and 13-17).
    hours = 7 if singapore else 6.5
    interval = strategy_interval(config)
    if dates is not None and interval in {"1h", "4h"}:
        observed = pd.DatetimeIndex(pd.to_datetime(list(dates), utc=True, format="mixed"))
        counts = pd.Series(observed.normalize()).value_counts()
        if len(counts) >= 3:
            return 252 * float(counts.median())
    return {"1h": 252 * hours, "4h": 252 * 2, "1d": 252, "1wk": 52}[strategy_interval(config)]


def get_historical_data(symbol: str, period: str = "6mo", interval: str = "1d", start=None, end=None):
    ttl = max(0, float(os.getenv("MARKET_DATA_CACHE_TTL_SECONDS", "60")))
    key = json.dumps([2, symbol, period, interval, str(start), str(end)])
    cached = _CACHE.get(key)
    if cached and time.time() - cached[0] < ttl:
        return cached[1].copy(deep=True)
    cache_dir = Path(os.getenv("MARKET_DATA_CACHE_DIR", Path(__file__).parent / "runtime" / "market-data"))
    cache_path = cache_dir / (hashlib.sha256(key.encode()).hexdigest() + ".json")
    if ttl:
        try:
            if time.time() - cache_path.stat().st_mtime < ttl:
                frame = pd.read_json(cache_path, orient="table")
                _remember(key, frame)
                return frame.copy(deep=True)
        except (OSError, ValueError, KeyError):
            pass
    kwargs = {"tickers": symbol, "interval": "1h" if interval == "4h" else interval,
              "auto_adjust": True, "progress": False, "timeout": 20}
    if start or end:
        kwargs.update({name: value for name, value in (("start", start), ("end", end)) if value is not None})
    else:
        kwargs["period"] = period
    frame = yf.download(**kwargs)
    if frame.empty:
        raise ValueError(f"No {interval} data found for {symbol}; check provider history limits for this timeframe.")
    frame = frame.reset_index()
    frame.columns = [col.lower() if isinstance(col, str) else col[0].lower() for col in frame.columns]
    if "datetime" in frame.columns:
        frame = frame.rename(columns={"datetime": "date"})
    if interval == "4h":
        # Restart at each local session, so DST and overnight gaps cannot shift bars.
        index = pd.DatetimeIndex(frame["date"])
        exchange_zone = "Asia/Singapore" if symbol.upper().endswith(".SI") else "America/New_York"
        index = index.tz_localize(exchange_zone) if index.tz is None else index.tz_convert(exchange_zone)
        frame["date"] = index
        frame = pd.concat([
            session.set_index("date").resample("4h", origin="start")
            .agg({"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"})
            .dropna(subset=["close"]).reset_index()
            for _, session in frame.groupby(frame["date"].dt.date, sort=True)
        ], ignore_index=True)
    _remember(key, frame)
    if ttl:
        temp_name = None
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=cache_dir, delete=False) as temp:
                temp_name = temp.name
                temp.write(frame.to_json(orient="table", date_format="iso"))
            os.replace(temp_name, cache_path)
            # Bound disk use too, including expired keys that are never read again.
            files = sorted(cache_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
            for old in files[256:]:
                old.unlink(missing_ok=True)
        except OSError:
            pass  # Public-data caching must not make a scan fail.
        finally:
            if temp_name:
                Path(temp_name).unlink(missing_ok=True)
    return frame.copy(deep=True)


def _remember(key, frame):
    _CACHE[key] = (time.time(), frame)
    while len(_CACHE) > 256:
        _CACHE.pop(next(iter(_CACHE)))
