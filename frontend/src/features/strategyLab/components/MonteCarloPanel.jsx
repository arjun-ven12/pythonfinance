import { useState } from "react";
import { useEntitlements } from "../../subscriptions/entitlementContext";

function fmt(value, suffix = "%") {
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toFixed(2)}${suffix}` : "Not measured";
}

export default function MonteCarloPanel({
  onRun,
  result,
  running,
  selectedExperiment,
}) {
  const { capabilities } = useEntitlements() || {};
  const advanced = capabilities?.features["research.monte_carlo_advanced"].allowed &&
    capabilities?.features["research.stress_testing"].allowed;
  const maxPaths = capabilities?.limits.monteCarloPaths ?? 500;
  const [paths, setPaths] = useState("");
  const count = paths === "" ? Math.min(maxPaths, advanced ? 500 : 100) : Number(paths);
  const stress = result?.stressResult || selectedExperiment?.stressResults?.[0] || null;

  return (
    <section className="strategy-lab-card strategy-evidence-panel">
      <div className="alerts-panel-header">
        <div>
          <h2>{advanced || !capabilities ? "Monte Carlo execution stress" : "Monte Carlo simulation"}</h2>
        </div>
        {advanced && <label>Paths <input type="number" min="1" max={maxPaths} value={count} onChange={(event) => setPaths(event.target.value)} /></label>}
        <button
          disabled={!selectedExperiment || running || !Number.isInteger(count) || count < 1 || count > maxPaths}
          onClick={() => selectedExperiment && onRun(selectedExperiment.id, capabilities ? { simulationCount: count } : {})}
          type="button"
        >
          {running ? "Simulating..." : `Run ${count} paths`}
        </button>
      </div>
      {stress ? (
        <div className="strategy-evidence-metrics">
          <article>
            <span>Best</span>
            <strong>{fmt(stress.bestReturn)}</strong>
          </article>
          <article>
            <span>Median</span>
            <strong>{fmt(stress.medianReturn)}</strong>
          </article>
          <article>
            <span>Worst</span>
            <strong>{fmt(stress.worstReturn)}</strong>
          </article>
          <article>
            <span>20% DD odds</span>
            <strong>{fmt(stress.probability20Drawdown)}</strong>
          </article>
        </div>
      ) : (
        <p className="alerts-empty">
          Run a stress test after a backtest with trades to estimate downside path risk.
        </p>
      )}
    </section>
  );
}
