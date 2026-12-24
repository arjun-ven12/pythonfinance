import { useCallback, useEffect, useMemo, useState } from "react";
import { EntitlementContext, platformRequest } from "./entitlementContext";
import "./subscriptions.css";

export default function EntitlementProvider({ children }) {
  const [capabilities, setCapabilities] = useState(null);
  const [error, setError] = useState("");
  const refresh = useCallback(async (signal) => {
    try {
      const result = await platformRequest("/subscription/capabilities", { signal });
      if (!signal?.aborted) {
        setCapabilities(result);
        setError("");
      }
    } catch (failure) {
      if (!signal?.aborted) setError(failure.message);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const update = () => { void refresh(controller.signal); };
    update();
    window.addEventListener("focus", update);
    window.addEventListener("quant:usage-change", update);
    return () => {
      controller.abort();
      window.removeEventListener("focus", update);
      window.removeEventListener("quant:usage-change", update);
    };
  }, [refresh]);

  const value = useMemo(() => ({ capabilities, error, refresh }), [capabilities, error, refresh]);
  return <EntitlementContext.Provider value={value}>{children}</EntitlementContext.Provider>;
}
