"""Interactive single-symbol analysis using the same engine as the scanner."""
from indicators import add_indicators
from market_data import get_historical_data
from strategy import generate_signal_from_row
from risk import calculate_position_size, calculate_stop_loss_take_profit


def analyze(symbol, account_size, risk_per_trade):
    frame = add_indicators(get_historical_data(symbol))
    row = frame.iloc[-1]
    result = generate_signal_from_row(row)
    stop, target = calculate_stop_loss_take_profit(float(row["close"]), float(row["atr_14"]))
    return {**result, "stop_loss": stop, "take_profit": target,
            "quantity": calculate_position_size(account_size, risk_per_trade, float(row["close"]), stop)}


if __name__ == "__main__":
    result = analyze(input("Enter stock symbol: ").strip().upper(),
                     float(input("Account size: ")), float(input("Risk per trade (e.g. 0.01): ")))
    for key, value in result.items():
        print(f"{key}: {value}")
