from regime_engine import summarize_trades_by_regime
import json
from datetime import datetime
from walk_forward_engine import build_mode_windows, calculate_summary
from walk_forward_engine import run_walk_forward


def test_walk_forward_summary_tracks_return_decay():
    summary = calculate_summary([
        {"phase": "TRAIN", "startDate": "2021-01-01", "endDate": "2022-01-01", "returnPct": 20, "sharpe": 1.2, "maxDrawdown": -8},
        {"phase": "VALIDATE", "startDate": "2022-01-02", "endDate": "2023-01-02", "returnPct": 10, "sharpe": 0.9, "maxDrawdown": -9},
        {"phase": "TEST", "startDate": "2023-01-03", "endDate": "2024-01-03", "returnPct": 5, "sharpe": 0.4, "maxDrawdown": -12,
         "tradeCount": 5, "metrics": {"initial_cash": 100, "equity_curve": [{"equity": 100}, {"equity": 105}]}},
    ])

    assert summary["isReturn"] == 15
    assert summary["oosReturn"] == 5
    assert abs(summary["returnDecay"] - 10) < 0.02
    assert summary["comparisonBasis"] == "ANNUALIZED_WINDOW_RETURNS"
    assert summary["stabilityScore"] > 0
    assert summary["outOfRegimeStability"]["pass"] is False


def test_regime_summary_calculates_expectancy_and_strength():
    regimes = summarize_trades_by_regime([
        {"pnl": 10, "return_pct": 5, "regime": "BULL_LOW_VOL"},
        {"pnl": -5, "return_pct": -2.5, "regime": "BULL_LOW_VOL"},
        {"pnl": 3, "return_pct": 1.25, "regime": "SIDEWAYS"},
    ])

    bull = next(item for item in regimes if item["regime"] == "BULL_LOW_VOL")
    assert bull["tradeCount"] == 2
    assert bull["expectancy"] == 2.5
    assert bull["profitFactor"] == 2
    assert bull["returnPct"] == 1.25
    assert bull["drawdownPct"] == 2.5


def test_walk_forward_modes_generate_distinct_window_sequences():
    base = {
        "trainStart": "2020-01-01",
        "trainEnd": "2020-12-31",
        "validateStart": "2021-01-01",
        "validateEnd": "2021-06-30",
        "testStart": "2021-07-01",
        "testEnd": "2022-12-31",
    }

    anchored = build_mode_windows({**base, "mode": "ANCHORED"})
    rolling = build_mode_windows({**base, "mode": "ROLLING"})
    window_shift = build_mode_windows({**base, "mode": "WINDOW_SHIFT"})

    assert len(anchored) != len(window_shift)
    assert anchored[0]["startDate"] == rolling[0]["startDate"]
    assert rolling[3]["startDate"] != anchored[2]["startDate"]


def test_walk_forward_output_is_json_serializable(monkeypatch):
    def fake_run_backtest(*_args, **_kwargs):
        return {
            "total_return_pct": 1.0,
            "sharpe_ratio": 0.5,
            "max_drawdown_pct": -2.0,
            "completed_trades": 3,
            "equity_curve": [
                {"date": datetime(2020, 1, 21), "equity": 1000},
                {"date": datetime(2020, 1, 22), "equity": 1010},
            ],
            "completed_trade_log": [
                {
                    "entry_date": datetime(2020, 1, 21),
                    "exit_date": datetime(2020, 1, 22),
                    "pnl": 10,
                }
            ],
        }

    monkeypatch.setattr("walk_forward_engine.run_backtest", fake_run_backtest)

    payload = {
        "symbol": "AAPL",
        "mode": "ANCHORED",
        "trainStart": "2020-01-01",
        "trainEnd": "2020-01-10",
        "validateStart": "2020-01-11",
        "validateEnd": "2020-01-20",
        "testStart": "2020-01-21",
        "testEnd": "2020-01-30",
    }

    result = run_walk_forward(payload)
    assert json.dumps(result)
