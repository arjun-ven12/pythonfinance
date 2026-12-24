import { useEffect, useEffectEvent } from "react";

// Synchronize external snapshots after commit, coalescing renders and cancelling
// pending synchronization when dependencies change or the component unmounts.
export default function useDeferredEffect(callback, dependencies) {
  const synchronize = useEffectEvent(callback);
  useEffect(() => {
    let cancelled = false;
    let cleanup;
    queueMicrotask(() => { if (!cancelled) cleanup = synchronize(); });
    return () => { cancelled = true; cleanup?.(); };
    // The caller's dependency list is checked via additionalEffectHooks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, dependencies);
}
