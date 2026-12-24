import argparse
import json
import math
from copy import deepcopy
from datetime import datetime, timedelta, timezone

from backtest import run_backtest, calculate_sharpe_ratio, calculate_return_series
from market_data import annualization_periods, strategy_interval


def parse_date(value):
    if not value:
        return None
    return datetime.strptime(value, "%Y-%m-%d")


def metric(result, key, default=0):
    value = result.get(key)
    try:
        number = float(value)
        return number if math.isfinite(number) else default
    except (TypeError, ValueError):
        return default


def to_json_safe(value):
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if hasattr(value, "item"):
        try:
            return to_json_safe(value.item())
        except (TypeError, ValueError):
            pass
    if isinstance(value, dict):
        return {str(key): to_json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_json_safe(item) for item in value]
    return value


def run_segment(symbol, start_date, end_date, config, phase, index):
    result = run_backtest(
        symbol=symbol,
        initial_cash=float(config.get("initial_cash", 1000)),
        period=config.get("period", "5y"),
        risk_per_trade=float(config.get("risk_per_trade", 0.01)),
        horizon_profile=config.get("horizon_profile"),
        strategy_config=config.get("strategy_config"),
        start_date=start_date,
        end_date=end_date,
        benchmark_symbol=config.get("benchmark", "SPY"),
    )
    return {
        "segmentIndex": index,
        "phase": phase,
        "startDate": start_date.isoformat() if hasattr(start_date, "isoformat") else start_date,
        "endDate": end_date.isoformat() if hasattr(end_date, "isoformat") else end_date,
        "returnPct": result.get("total_return_pct"),
        "sharpe": result.get("sharpe_ratio"),
        "maxDrawdown": result.get("max_drawdown_pct"),
        "tradeCount": result.get("completed_trades"),
        "metrics": to_json_safe(result),
    }


def date_diff_days(start_date, end_date):
    return max(1, (end_date - start_date).days + 1)


def add_days(date_value, days):
    return date_value + timedelta(days=int(days))


def build_mode_windows(config):
    explicit_windows = config.get("windows")
    if explicit_windows:
        return [
            {
                "phase": window.get("phase", "TEST"),
                "startDate": parse_date(window.get("startDate")),
                "endDate": parse_date(window.get("endDate")),
            }
            for window in explicit_windows
            if window.get("startDate") and window.get("endDate")
        ]

    train_start = parse_date(config.get("trainStart"))
    train_end = parse_date(config.get("trainEnd"))
    validate_start = parse_date(config.get("validateStart"))
    validate_end = parse_date(config.get("validateEnd"))
    test_start = parse_date(config.get("testStart"))
    test_end = parse_date(config.get("testEnd"))
    mode = str(config.get("mode") or "ANCHORED").upper()

    if not all([train_start, train_end, validate_start, validate_end, test_start, test_end]):
        return []

    train_length = date_diff_days(train_start, train_end)
    validate_length = date_diff_days(validate_start, validate_end)
    if not (train_start <= train_end < validate_start <= validate_end < test_start <= test_end):
        raise ValueError("Walk-forward train, validation and test dates must be ordered and non-overlapping.")
    test_length = int(config.get("testWindowDays") or min(validate_length, date_diff_days(test_start, test_end)))
    if test_length <= 0:
        raise ValueError("testWindowDays must be positive.")
    overall_end = test_end
    windows = []

    if mode == "ANCHORED":
        windows.extend([
            {"phase": "TRAIN", "startDate": train_start, "endDate": train_end},
            {"phase": "VALIDATE", "startDate": validate_start, "endDate": validate_end},
        ])
        current_test_start = test_start
        segment_index = 0
        while current_test_start <= overall_end:
            current_test_end = min(add_days(current_test_start, test_length - 1), overall_end)
            windows.append({
                "phase": "TEST",
                "startDate": current_test_start,
                "endDate": current_test_end,
                "segmentIndex": segment_index,
            })
            current_test_start = add_days(current_test_end, 1)
            segment_index += 1
        return windows

    train_anchor_start = train_start
    cycle = 0
    current_validate_start = validate_start
    current_test_start = test_start

    while current_test_start <= overall_end:
        if mode == "EXPANDING":
            current_train_start = train_anchor_start
            current_train_end = current_validate_start - timedelta(days=1)
        elif mode == "ROLLING":
            current_train_end = current_validate_start - timedelta(days=1)
            current_train_start = current_train_end - timedelta(days=train_length - 1)
        else:  # WINDOW_SHIFT
            block_start = train_anchor_start + timedelta(days=cycle * (train_length + validate_length + test_length))
            current_train_start = block_start
            current_train_end = block_start + timedelta(days=train_length - 1)
            current_validate_start = current_train_end + timedelta(days=1)
            current_test_start = current_validate_start + timedelta(days=validate_length)

        current_validate_end = current_validate_start + timedelta(days=validate_length - 1)
        current_test_end = min(current_test_start + timedelta(days=test_length - 1), overall_end)

        if current_test_start > overall_end or current_train_start > current_train_end:
            break

        windows.extend([
            {"phase": "TRAIN", "startDate": current_train_start, "endDate": current_train_end},
            {"phase": "VALIDATE", "startDate": current_validate_start, "endDate": current_validate_end},
            {"phase": "TEST", "startDate": current_test_start, "endDate": current_test_end},
        ])

        cycle += 1
        if mode == "EXPANDING":
            current_validate_start = current_test_start
            current_test_start = current_test_end + timedelta(days=1)
        elif mode == "ROLLING":
            current_validate_start = current_validate_start + timedelta(days=test_length)
            current_test_start = current_test_start + timedelta(days=test_length)
        else:
            continue

    return windows


def annualized_window_return(segment):
    try:
        start = datetime.fromisoformat(str(segment["startDate"]).replace("Z", "+00:00"))
        end = datetime.fromisoformat(str(segment["endDate"]).replace("Z", "+00:00"))
        start = start.replace(tzinfo=timezone.utc) if start.tzinfo is None else start.astimezone(timezone.utc)
        end = end.replace(tzinfo=timezone.utc) if end.tzinfo is None else end.astimezone(timezone.utc)
        days = (end - start).total_seconds() / 86400
        value = float(segment["returnPct"])
        if not math.isfinite(value) or value < -100 or days <= 0:
            return None
        result = -100 if value == -100 else math.expm1(math.log1p(value / 100) * 365.25 / days) * 100
        return result if math.isfinite(result) else None
    except (KeyError, TypeError, ValueError, OverflowError):
        return None


def compare_window_returns(segments):
    before = [annualized_window_return(item) for item in segments if item["phase"] in {"TRAIN", "VALIDATE"}]
    after = [annualized_window_return(item) for item in segments if item["phase"] == "TEST"]
    available = bool(before and after) and all(value is not None for value in before + after)
    training = sum(before) / len(before) if available else None
    oos = sum(after) / len(after) if available else None
    retention = (oos - training) / abs(training) * 100 if available and training != 0 else None
    return {"comparisonBasis": "ANNUALIZED_WINDOW_RETURNS", "comparisonAvailable": available,
            "inSampleAnnualizedReturn": training, "oosAnnualizedWindowReturn": oos,
            "returnDecay": training - oos if available else None,
            "overfitRatio": abs(training / oos) if available and oos != 0 else None,
            "outOfRegimeStability": {"trainReturn": training, "outOfRegimeReturn": oos,
                                     "returnDecayPct": retention, "pass": retention > -50,
                                     "comparisonBasis": "ANNUALIZED_WINDOW_RETURNS"} if retention is not None else None}


def calculate_summary(segments, periods_per_year=252):
    training = [item for item in segments if item["phase"] in {"TRAIN", "VALIDATE"}]
    tests = [item for item in segments if item["phase"] == "TEST"]
    is_return = sum(metric(item, "returnPct") for item in training) / max(1, len(training))
    mean_oos = sum(metric(item, "returnPct") for item in tests) / max(1, len(tests))
    balance = 100.0
    equity = [balance]
    complete_curves = bool(tests)
    for segment in tests:
        measured_return = metric(segment, "returnPct", None)
        if measured_return is None or measured_return < -100:
            raise ValueError("Invalid walk-forward return.")
        result = segment.get("metrics") or {}
        curve = result.get("equity_curve") or []
        initial = metric(result, "initial_cash", 0)
        if curve and initial > 0:
            values = [metric(point, "equity", -1) for point in curve]
            if any(value < 0 or not math.isfinite(value) for value in values):
                raise ValueError("Invalid walk-forward equity curve.")
            equity.extend(balance * value / initial for value in values)
        else:
            complete_curves = False
        balance *= max(0, 1 + measured_return / 100)
        if abs(equity[-1] - balance) > 1e-9:
            equity.append(balance)
    oos_return = round(balance - 100, 10) if tests else None
    peak = equity[0]
    drawdown = 0.0
    for value in equity:
        peak = max(peak, value)
        drawdown = max(drawdown, (peak - value) / peak * 100 if peak else 0)
    # Window averages remain explicit diagnostics; they are not path statistics.
    oos_drawdown = drawdown if complete_curves else None
    oos_sharpe = calculate_sharpe_ratio(calculate_return_series(equity), periods_per_year) if complete_curves else None
    comparison = compare_window_returns(segments)
    return_decay = comparison["returnDecay"]
    sufficient = bool(comparison["comparisonAvailable"] and complete_curves) and any(metric(item, "tradeCount", 0) > 0 for item in tests)
    stability = max(0, min(100, 85 - abs(return_decay) - max(0, drawdown - 15))) if sufficient else 0
    return {
        "isReturn": is_return, "meanOosWindowReturn": mean_oos if tests else None,
        "oosReturn": oos_return, "oosSharpe": oos_sharpe, "oosDrawdown": oos_drawdown,
        "meanOosWindowSharpe": sum(metric(item, "sharpe") for item in tests) / max(1, len(tests)),
        "worstWindowDrawdown": max((abs(metric(item, "maxDrawdown")) for item in tests), default=0),
        **comparison,
        "returnDecay": return_decay, "stabilityScore": stability,
        "rating": "Insufficient evidence" if not sufficient else "Stable" if stability >= 75 else "Moderate" if stability >= 55 else "Fragile",
        "aggregationMethod": "COMPOUNDED_DISJOINT_TEST_WINDOWS",
        "completeEquityCurves": complete_curves,
    }


def merge_config(base, updates):
    result = deepcopy(base)
    for key, value in updates.items():
        result[key] = merge_config(result.get(key) or {}, value) if isinstance(value, dict) else deepcopy(value)
    return result


def run_walk_forward(config):
    symbol = config.get("symbol", "AAPL")
    mode = config.get("mode", "ANCHORED")
    windows = build_mode_windows(config)
    if not windows:
        raise ValueError("Walk-forward requires valid train, validation and test windows.")
    previous_test_end = None
    training_end = None
    validation_end = None
    for window in windows:
        if window["phase"] not in {"TRAIN", "VALIDATE", "TEST"} or not window["startDate"] or window["startDate"] > window["endDate"]:
            raise ValueError("Invalid walk-forward window.")
        if window["phase"] == "TRAIN":
            training_end = window["endDate"]
            validation_end = None
        elif window["phase"] == "VALIDATE":
            if training_end and training_end >= window["startDate"]:
                raise ValueError("Training and validation windows must be non-overlapping.")
            validation_end = window["endDate"]
        if window["phase"] == "TEST":
            if any(end and end >= window["startDate"] for end in (training_end, validation_end)):
                raise ValueError("Training, validation and test windows must be non-overlapping.")
            if previous_test_end and window["startDate"] <= previous_test_end:
                raise ValueError("Out-of-sample test windows must be ordered and non-overlapping.")
            previous_test_end = window["endDate"]
    candidates = config.get("parameterCandidates") or []
    if not isinstance(candidates, list) or len(candidates) > 20 or any(not isinstance(value, dict) for value in candidates):
        raise ValueError("parameterCandidates must contain at most 20 strategy configuration objects.")
    for candidate in candidates:
        candidate_strategy = merge_config(config.get("strategy_config") or {}, candidate)
        if strategy_interval(candidate_strategy) != strategy_interval(config.get("strategy_config")):
            raise ValueError("Parameter candidates must share the configured primary timeframe.")
    segments = []
    selected_config = deepcopy(config)
    selected_index = None
    train_end = None
    for index, window in enumerate(windows):
        if window["phase"] == "TRAIN":
            train_end = window["endDate"]
            if candidates:
                trials = []
                for candidate_index, candidate in enumerate(candidates):
                    candidate_config = {**config, "strategy_config": merge_config(config.get("strategy_config") or {}, candidate)}
                    trial = run_segment(symbol, window["startDate"], window["endDate"], candidate_config, "TRAIN", index)
                    if metric(trial, "tradeCount") > 0:
                        trials.append((metric(trial, "sharpe"), candidate_index, candidate_config, trial))
                if not trials:
                    raise ValueError("No parameter candidate produced training trades.")
                _, selected_index, selected_config, segment = max(trials, key=lambda item: item[0])
            else:
                segment = run_segment(symbol, window["startDate"], window["endDate"], selected_config, "TRAIN", index)
        else:
            if candidates and (train_end is None or train_end >= window["startDate"]):
                raise ValueError("Parameter selection requires a strictly earlier training window.")
            segment = run_segment(symbol, window["startDate"], window["endDate"], selected_config, window["phase"], index)
        segment["selectedCandidateIndex"] = selected_index
        segments.append(segment)
    summary = calculate_summary(segments, annualization_periods(config.get("strategy_config"), symbol=symbol))
    summary["trainingMethod"] = "TRAIN_ONLY_PARAMETER_SELECTION" if candidates else "FIXED_STRATEGY_EVALUATION"
    summary["candidateCount"] = len(candidates)
    summary["limitations"] = ["Positions are closed at each test-window boundary; capital is compounded between windows."]
    if not candidates:
        summary["limitations"].append("No parameters were fitted; train and validation windows evaluate the supplied strategy.")
    return {"mode": mode, "segments": segments, "summary": summary}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()
    print(json.dumps(to_json_safe(run_walk_forward(json.loads(args.config)))))


if __name__ == "__main__":
    main()
