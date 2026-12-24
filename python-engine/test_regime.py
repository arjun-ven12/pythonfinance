import pandas as pd
import pytest

import regime


@pytest.mark.parametrize(
    ("close", "ema_20", "ema_50", "volatility", "expected"),
    [
        (110, 100, 90, 0.02, ("BULL_MARKET", 1.0, True)),
        (85, 100, 90, 0.04, ("BEAR_MARKET", 0.5, False)),
        (110, 100, 90, 0.03, ("HIGH_VOLATILITY", 0.5, True)),
        (95, 100, 90, 0.02, ("NEUTRAL_MARKET", 0.75, True)),
    ],
)
def test_classifies_latest_market_regime(
    monkeypatch, close, ema_20, ema_50, volatility, expected
):
    bars = pd.DataFrame(
        [{"close": close, "ema_20": ema_20, "ema_50": ema_50, "volatility_20": volatility}]
    )

    def get_history(symbol, period):
        assert (symbol, period) == ("SPY", "1y")
        return bars

    monkeypatch.setattr(regime, "get_historical_data", get_history)
    monkeypatch.setattr(regime, "add_indicators", lambda history: history)

    label, multiplier, allow_buys = expected
    assert regime.detect_market_regime() == {
        "regime": label,
        "risk_multiplier": multiplier,
        "allow_new_buys": allow_buys,
    }
