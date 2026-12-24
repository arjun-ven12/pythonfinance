from types import SimpleNamespace
from unittest.mock import Mock

import pytest

import ibkr_broker_action as bridge
import walk_forward_engine as walk
from market_data import annualization_periods


def test_exchange_specific_intraday_annualization():
    hourly = {"strategyJson": {"executable": {"timeframe": {"primary": "1H"}}}}
    assert annualization_periods(hourly, symbol="AAPL") == 252 * 6.5
    assert annualization_periods(hourly, symbol="D05.SI") == 252 * 7
    assert annualization_periods() == 252


def test_walk_forward_compounds_and_requires_non_overlapping_test_windows(monkeypatch):
    summary = walk.calculate_summary([
        {"phase": "TEST", "returnPct": 100}, {"phase": "TEST", "returnPct": -50},
    ])
    assert summary["oosReturn"] == 0
    assert summary["meanOosWindowReturn"] == 25
    assert summary["oosSharpe"] is None
    assert summary["rating"] == "Insufficient evidence"
    with pytest.raises(ValueError, match="non-overlapping"):
        walk.run_walk_forward({"windows": [
            {"phase": "TEST", "startDate": "2025-01-01", "endDate": "2025-01-15"},
            {"phase": "TEST", "startDate": "2025-01-15", "endDate": "2025-01-31"},
        ]})


def test_training_selects_parameters_without_seeing_validation_or_test(monkeypatch):
    seen = []
    def segment(symbol, start, end, config, phase, index):
        parameter = config["strategy_config"]["choice"]
        seen.append((phase, parameter))
        return {"phase": phase, "returnPct": 10, "sharpe": parameter if phase == "TRAIN" else -parameter,
                "tradeCount": 10, "maxDrawdown": 2, "metrics": {}}
    monkeypatch.setattr(walk, "run_segment", segment)
    result = walk.run_walk_forward({
        "parameterCandidates": [{"choice": 1}, {"choice": 2}],
        "windows": [
            {"phase": "TRAIN", "startDate": "2024-01-01", "endDate": "2024-06-30"},
            {"phase": "VALIDATE", "startDate": "2024-07-01", "endDate": "2024-12-31"},
            {"phase": "TEST", "startDate": "2025-01-01", "endDate": "2025-06-30"},
        ],
    })
    assert seen == [("TRAIN", 1), ("TRAIN", 2), ("VALIDATE", 2), ("TEST", 2)]
    assert result["summary"]["trainingMethod"] == "TRAIN_ONLY_PARAMETER_SELECTION"


def test_paper_account_confirmation_does_not_trust_ports_or_mixed_accounts():
    assert bridge.infer_account_mode([], "paper", 7497) == "unknown"
    assert bridge.infer_account_mode(["DU123", "U456"], "paper", 7497) == "unknown"
    assert bridge.infer_account_mode(["DU123"], "live", 7496) == "paper"


def test_native_bracket_stages_parent_and_transmits_only_last_child():
    from ib_insync import LimitOrder, MarketOrder
    ids = iter([100, 105, 107])
    ib = SimpleNamespace(client=SimpleNamespace(getReqId=lambda: next(ids)))
    args = SimpleNamespace(side="BUY", quantity=3, stop_loss=95, take_profit=120,
                           trailing_distance=None, client_order_id="approved-1")
    parent = MarketOrder("BUY", 3, account="DU123")
    orders = bridge.protective_orders(ib, args, parent, LimitOrder)
    assert [order.transmit for order in orders] == [False, False, True]
    assert [order.orderType for order in orders] == ["MKT", "LMT", "STP"]
    assert all(order.parentId == 100 for order in orders[1:])
    assert all(order.account == "DU123" for order in orders)
    assert orders[2].auxPrice == 95
    assert orders[1].lmtPrice == 120


def test_modify_rejects_foreign_client_and_invalid_quantity(monkeypatch):
    match = SimpleNamespace(order=SimpleNamespace(orderId=3, clientId=2, account="DU123", parentId=0),
                            orderStatus=SimpleNamespace(filled=1))
    ib = SimpleNamespace(reqOpenOrders=lambda: [match])
    monkeypatch.setattr(bridge, "fetch_account_snapshot", lambda *_: {"accountMode": "paper", "managedAccounts": ["DU123"]})
    args = SimpleNamespace(broker_order_id="3", client_id=1, quantity=2, limit_price=None, stop_price=None)
    with pytest.raises(RuntimeError, match="not owned"):
        bridge.action_modify_order(ib, args)
    args.client_id = 2
    args.quantity = 1
    with pytest.raises(ValueError, match="already filled"):
        bridge.action_modify_order(ib, args)


def test_four_hour_bars_restart_at_each_exchange_session_across_dst(monkeypatch):
    import pandas as pd
    import market_data
    timestamps = list(pd.date_range("2025-03-07 09:30", periods=7, freq="h", tz="America/New_York"))
    timestamps += list(pd.date_range("2025-03-10 09:30", periods=7, freq="h", tz="America/New_York"))
    frame = pd.DataFrame({"Open": 100, "High": 102, "Low": 99, "Close": 101, "Volume": 1000},
                         index=pd.DatetimeIndex(timestamps, name="Datetime"))
    monkeypatch.setenv("MARKET_DATA_CACHE_TTL_SECONDS", "0")
    monkeypatch.setattr(market_data.yf, "download", lambda **_: frame)
    result = market_data.get_historical_data("TEST", interval="4h")
    assert list(result["date"].dt.hour) == [9, 13, 9, 13]
    assert len(result) == 4


def test_combined_equity_path_measures_actual_oos_drawdown():
    summary = walk.calculate_summary([
        {"phase": "TEST", "returnPct": 100, "metrics": {"initial_cash": 100, "equity_curve": [{"equity": 200}]}},
        {"phase": "TEST", "returnPct": -50, "metrics": {"initial_cash": 100, "equity_curve": [{"equity": 50}]}},
    ])
    assert summary["oosReturn"] == 0
    assert summary["oosDrawdown"] == 50
    assert summary["oosSharpe"] is not None


def test_manual_broker_exit_cannot_oversell_or_leave_linked_exit_orders(monkeypatch):
    snapshot = {"accountMode": "paper", "managedAccounts": ["DU123"],
                "positions": [{"symbol": "AAPL", "quantity": 1}], "openOrders": []}
    monkeypatch.setattr(bridge, "fetch_account_snapshot", lambda *_: snapshot)
    args = SimpleNamespace(side="SELL", symbol="AAPL", quantity=2)
    ib = Mock()
    with pytest.raises(ValueError, match="exceeds"):
        bridge.action_place_paper_order(ib, args, None, None)
    args.quantity = 1
    snapshot["openOrders"] = [{"symbol": "AAPL", "parentId": 10}]
    with pytest.raises(ValueError, match="linked protective"):
        bridge.action_place_paper_order(ib, args, None, None)
    ib.placeOrder.assert_not_called()


def test_partial_bracket_submission_cancels_staged_parent(monkeypatch):
    from ib_insync import MarketOrder, LimitOrder
    snapshot = {"accountMode": "paper", "managedAccounts": ["DU123"], "positions": [], "openOrders": []}
    monkeypatch.setattr(bridge, "fetch_account_snapshot", lambda *_: snapshot)
    monkeypatch.setattr(bridge, "build_contract", lambda *_: object())
    ids = iter([10, 11, 12])
    ib = Mock()
    ib.client.getReqId.side_effect = lambda: next(ids)
    staged = SimpleNamespace(order=MarketOrder("BUY", 1))
    ib.placeOrder.side_effect = [staged, RuntimeError("Gateway disconnected")]
    args = SimpleNamespace(side="BUY", symbol="AAPL", quantity=1, order_type="MARKET", limit_price=None,
                           stop_loss=95, take_profit=120, trailing_distance=None, client_order_id="approved")
    with pytest.raises(RuntimeError, match="Gateway disconnected"):
        bridge.action_place_paper_order(ib, args, MarketOrder, LimitOrder)
    ib.cancelOrder.assert_called_once_with(staged.order)


@pytest.mark.parametrize("status,expected", [
    ("Inactive", "NOT_WORKING"), ("Cancelled", "NOT_WORKING"), ("PendingSubmit", "PENDING_ACKNOWLEDGEMENT"),
    ("PreSubmitted", "ACKNOWLEDGED"), ("Submitted", "ACKNOWLEDGED"),
])
def test_stop_requires_actual_broker_acknowledgement(status, expected):
    parent = SimpleNamespace(orderStatus=SimpleNamespace(status="Submitted", filled=0))
    stop = SimpleNamespace(orderStatus=SimpleNamespace(status=status, filled=0))
    success, mode, state = bridge.submission_acknowledgement([parent, stop])
    assert state == expected
    assert success is (expected == "ACKNOWLEDGED")
    assert mode == ("BROKER_NATIVE" if success else "UNCONFIRMED")


def test_completed_bracket_exit_is_not_reported_as_an_active_stop():
    parent = SimpleNamespace(orderStatus=SimpleNamespace(status="Filled", filled=2))
    target = SimpleNamespace(orderStatus=SimpleNamespace(status="Filled", filled=2))
    stop = SimpleNamespace(orderStatus=SimpleNamespace(status="Cancelled", filled=0))
    assert bridge.submission_acknowledgement([parent, target, stop]) == (True, "POSITION_EXITED", "EXIT_FILLED")
    target.orderStatus.filled = 1
    assert bridge.submission_acknowledgement([parent, target, stop])[0] is False


def test_annualized_comparison_removes_window_length_bias():
    from datetime import datetime
    def segment(phase, start, end):
        days = (datetime.fromisoformat(end) - datetime.fromisoformat(start)).days
        growth = (1.1 ** (days / 365.25) - 1) * 100
        return {"phase": phase, "startDate": start, "endDate": end, "returnPct": growth,
                "tradeCount": 10, "metrics": {"initial_cash": 100, "equity_curve": [{"equity": 100}, {"equity": 100 + growth}]}}
    result = walk.calculate_summary([
        segment("TRAIN", "2020-01-01", "2022-12-31"),
        segment("VALIDATE", "2023-01-01", "2023-12-31"),
        segment("TEST", "2024-01-01", "2024-12-31"),
    ])
    assert result["returnDecay"] == pytest.approx(0, abs=1e-10)
    assert result["inSampleAnnualizedReturn"] == pytest.approx(10)
    assert result["oosAnnualizedWindowReturn"] == pytest.approx(10)
    assert result["rating"] == "Stable"
    assert result["outOfRegimeStability"]["pass"] is True


def test_missing_or_invalid_durations_cannot_generate_a_stability_rating():
    result = walk.calculate_summary([
        {"phase": "TRAIN", "returnPct": 10},
        {"phase": "TEST", "returnPct": 10, "tradeCount": 10,
         "metrics": {"initial_cash": 100, "equity_curve": [{"equity": 110}]}},
    ])
    assert result["returnDecay"] is None
    assert result["rating"] == "Insufficient evidence"
    assert result["outOfRegimeStability"] is None


def broker_submission_fixture(monkeypatch, *, stop_status="PreSubmitted", fail_transmission=False):
    from ib_insync import MarketOrder, LimitOrder
    snapshot = {"accountMode": "paper", "managedAccounts": ["DU123"], "positions": [], "openOrders": []}
    monkeypatch.setattr(bridge, "fetch_account_snapshot", lambda *_: snapshot)
    contract = SimpleNamespace(symbol="TEST", localSymbol="TEST")
    monkeypatch.setattr(bridge, "build_contract", lambda *_: contract)
    ids = iter([10, 11, 12])
    ib = Mock(); ib.client.getReqId.side_effect = lambda: next(ids)
    def send(_, order):
        if order.orderType == "STP" and fail_transmission:
            raise RuntimeError("Disconnected during final transmission")
        return SimpleNamespace(order=order, contract=contract, fills=[],
                               orderStatus=SimpleNamespace(status=stop_status if order.orderType == "STP" else "Submitted", filled=0))
    ib.placeOrder.side_effect = send
    args = SimpleNamespace(side="BUY", symbol="TEST", quantity=1, order_type="MARKET", limit_price=None,
                           stop_loss=95, take_profit=120, trailing_distance=None, client_order_id="approved", timeout=0.4)
    return ib, args, MarketOrder, LimitOrder


def test_bridge_cannot_claim_protection_when_stop_is_inactive(monkeypatch):
    ib, args, market, limit = broker_submission_fixture(monkeypatch, stop_status="Inactive")
    result = bridge.action_place_paper_order(ib, args, market, limit)
    assert result["success"] is False
    assert result["protectionMode"] == "UNCONFIRMED"
    assert result["reconciliationRequired"] is True
    assert result["protectiveOrders"][-1]["brokerOrderId"] == "12"
    ib.cancelOrder.assert_not_called()


def test_uncertain_final_transmission_preserves_stops_for_possible_fills(monkeypatch):
    ib, args, market, limit = broker_submission_fixture(monkeypatch, fail_transmission=True)
    with pytest.raises(RuntimeError, match="final transmission"):
        bridge.action_place_paper_order(ib, args, market, limit)
    ib.cancelOrder.assert_not_called()


def test_acknowledged_stop_is_reported_explicitly(monkeypatch):
    ib, args, market, limit = broker_submission_fixture(monkeypatch)
    result = bridge.action_place_paper_order(ib, args, market, limit)
    assert result["success"] is True
    assert result["protectionMode"] == "BROKER_NATIVE"
    assert result["protectionStatus"] == "ACKNOWLEDGED"
    assert result["reconciliationRequired"] is False
