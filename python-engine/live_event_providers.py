"""Finnhub adapters. Missing access or malformed data is explicit unavailability."""
import copy
import os
import time
from datetime import datetime, timedelta

from event_mapper import Event

_CACHE = {}


class FinnhubEventProvider:
    def __init__(self, provider_name):
        self.provider_name = provider_name

    def fetch(self, symbol, as_of):
        started = time.monotonic()
        try:
            import requests
            token = os.getenv("FINNHUB_API_KEY")
            if not token:
                raise ValueError("Finnhub credentials are not configured")
            if self.provider_name == "earnings":
                endpoint, field = "calendar/earnings", "earningsCalendar"
                params = {"symbol": symbol, "from": as_of.date().isoformat(), "to": (as_of + timedelta(days=14)).date().isoformat()}
            elif self.provider_name == "sec_filings":
                endpoint, field = "stock/filings", None
                params = {"symbol": symbol, "from": (as_of - timedelta(days=3)).date().isoformat(), "to": as_of.date().isoformat()}
            else:
                endpoint, field = "calendar/economic", "economicCalendar"
                params = {"from": as_of.date().isoformat(), "to": (as_of + timedelta(days=14)).date().isoformat()}
            cache_key = (endpoint, tuple(sorted(params.items())))
            cached = _CACHE.get(cache_key)
            if cached and time.monotonic() - cached[0] < 300:
                rows = copy.deepcopy(cached[1])
            else:
                response = requests.get("https://finnhub.io/api/v1/" + endpoint, params={**params, "token": token}, timeout=10)
                response.raise_for_status()
                payload = response.json()
                rows = payload.get(field) if field and isinstance(payload, dict) else payload if not field else None
                if not isinstance(rows, list):
                    raise ValueError("Unexpected provider response schema")
                _CACHE[cache_key] = (time.monotonic(), copy.deepcopy(rows))
                while len(_CACHE) > 256:
                    _CACHE.pop(next(iter(_CACHE)))
            events = []
            for row in rows:
                if not isinstance(row, dict):
                    raise ValueError("Invalid event row")
                title = str(row.get("event") or row.get("form") or "Earnings announcement")
                is_fed = any(term in title.lower() for term in ("fomc", "federal reserve", "fed interest"))
                if self.provider_name in {"macro", "fed"}:
                    if (self.provider_name == "fed") != is_fed:
                        continue
                    if row.get("country") not in {"US", "SG"}:
                        continue
                timestamp = row.get("date") or row.get("time") or row.get("filedDate")
                if not timestamp:
                    raise ValueError("Event time is missing")
                when = datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))
                if when.tzinfo:
                    when = when.astimezone().replace(tzinfo=None)
                events.append(Event(source="finnhub:" + self.provider_name, event_type={"earnings": "EARNINGS", "macro": "MACRO", "fed": "FED", "sec_filings": "SEC_FILING"}[self.provider_name], title=title, starts_at=when,
                                    symbol=symbol if self.provider_name in {"earnings", "sec_filings"} else None,
                                    is_major=self.provider_name in {"earnings", "fed"} or str(row.get("impact", "")).lower() == "high"))
            return self._result(True, events, [], started)
        except Exception as error:
            # Do not include provider URLs or request params (which contain credentials).
            return self._result(False, [], [f"{self.provider_name} provider unavailable: {type(error).__name__}"], started)

    def _result(self, success, events, errors, started):
        return {"provider": self.provider_name, "success": success, "events": events, "errors": errors,
                "latencyMs": round((time.monotonic() - started) * 1000, 2)}
