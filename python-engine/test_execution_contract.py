from unittest.mock import patch

import pre_trade_analyzer as pretrade
from execution_manager import evaluate_execution_route
from paper_execution import build_proposed_order
from position_aware_scanner import build_proposed_order_from_opportunity
from session_calendar import is_market_open


def test_pretrade_accepts_node_portfolio_contract():
    context = {"portfolio_state": {"cash": 100000, "equity": 100000, "positions": {}},
               "scan_results": {"opportunities": [{"symbol": "AAPL", "signal": "BUY", "confidence": 95, "close": 100, "sector": "Technology"}]}}
    with (patch.object(pretrade, "get_market_regime", return_value={"allow_new_buys": True, "risk_multiplier": 1}),
          patch.object(pretrade, "evaluate_news_filter", return_value={"allow_trade": True, "events": []}),
          patch.object(pretrade, "reason_about_news", return_value={"allow_trade": True, "risk_level": "LOW"})):
        result = pretrade.analyze_pre_trade("user-a", "AAPL", "BUY", 1, 100, 95, 110, context=context)
    assert result["allow_trade"]
    assert result["recommendation"] == "EXECUTE"


def test_full_automation_requires_threshold_and_size_limits():
    result = evaluate_execution_route({"entry_price": 100, "quantity": 100}, {"confidence": 75},
                                     {"allow_new_buys": True}, {"execution_mode": "FULL_AUTOMATION"})
    assert result["route"] == "REQUEST_APPROVAL"
    assert not result["eligible_for_auto_execution"]


def test_proposal_preserves_evaluated_size_and_strategy():
    opportunity = {"symbol": "AAPL", "signal": "BUY", "confidence": 95, "close": 100, "atr_14": 2,
                   "strategyVersionId": "routed-version", "strategy_config": {"name": "routed"}}
    opportunity["proposed_order"] = build_proposed_order_from_opportunity(
        opportunity, {"cash": 20000, "equity": 20000}, {"stop_loss_atr_multiple": 3, "take_profit_atr_multiple": 5}, 0.01)
    with patch("paper_execution.get_entry_and_atr", side_effect=AssertionError("Do not refetch evaluated orders")):
        order = build_proposed_order(opportunity, 999999, 0.9, {"allow_new_buys": True})
    assert order["quantity"] == 33
    assert order["stop_loss"] == 94
    assert order["take_profit"] == 110
    assert order["strategyVersionId"] == "routed-version"


def test_session_calendar_observes_holidays_early_close_and_lunch():
    assert not is_market_open("US", "2026-12-25T15:00:00Z")
    assert is_market_open("US", "2026-11-27T17:00:00Z")
    assert not is_market_open("US", "2026-11-27T19:00:00Z")
    assert not is_market_open("SG", "2026-11-02T04:30:00Z")
