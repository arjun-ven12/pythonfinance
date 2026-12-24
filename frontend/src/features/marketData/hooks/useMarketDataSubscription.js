import { useEffect, useState } from "react";
import { getMarketDataProvider } from "../services/marketDataService";

export function useLiveQuote(symbol, options = {}) {
  const isDemoMode = Boolean(options.isDemoMode);
  const [payload, setPayload] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!symbol) return undefined;
    const provider = getMarketDataProvider();
    const unsubscribe = provider.subscribeQuote(
      symbol,
      (nextPayload) => {
        if (nextPayload?.error) {
          setError(nextPayload.error);
          return;
        }
        setError("");
        setPayload(nextPayload);
      },
      { isDemoMode }
    );
    return unsubscribe;
  }, [symbol, isDemoMode]);

  return { payload, error };
}

export function useHistoricalBars(symbol, timeframe, options = {}) {
  const isDemoMode = Boolean(options.isDemoMode);
  const [payload, setPayload] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!symbol || !timeframe) return undefined;
    const provider = getMarketDataProvider();
    const unsubscribe = provider.subscribeCandles(
      symbol,
      timeframe,
      (nextPayload) => {
        if (nextPayload?.error) {
          setError(nextPayload.error);
          return;
        }
        setError("");
        setPayload(nextPayload);
      },
      { isDemoMode }
    );
    return unsubscribe;
  }, [symbol, timeframe, isDemoMode]);

  return { payload, error };
}
