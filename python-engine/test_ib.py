"""Manual broker diagnostic. Never connect during test discovery."""

if __name__ == "__main__":
    from ib_client import get_stock_price

    print(get_stock_price("AAPL"))
