"""Exchange sessions, including holidays, lunch breaks and early closes."""
import argparse
import json
from datetime import datetime, timezone
from functools import lru_cache

import exchange_calendars as calendars
import pandas as pd


@lru_cache(maxsize=8)
def calendar(name):
    return calendars.get_calendar(name)


def is_market_open(market="US", now=None):
    timestamp = pd.Timestamp(now or datetime.now(timezone.utc))
    timestamp = timestamp.tz_localize("UTC") if timestamp.tzinfo is None else timestamp.tz_convert("UTC")
    timestamp = timestamp.floor("min")
    names = ["XNYS", "XSES"] if market == "BOTH" else ["XSES" if market in {"SG", "SGX"} else "XNYS"]
    return any(calendar(name).is_trading_minute(timestamp)
               and not (name == "XSES" and timestamp.tz_convert("Asia/Singapore").hour == 12)
               for name in names)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--market", default="US", choices=["US", "SG", "BOTH"])
    args = parser.parse_args()
    print(json.dumps({"open": bool(is_market_open(args.market))}))
