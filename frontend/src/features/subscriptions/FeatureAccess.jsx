import { LockKeyhole } from "lucide-react";
import { useEntitlements } from "./entitlementContext";

export function FeatureAccess({ feature, children, onUpgrade }) {
  const platform = useEntitlements();
  const access = platform?.capabilities?.features?.[feature];
  if (!platform || access?.allowed) return children;
  if (!access) return <p role="status">{platform.error || "Checking feature access…"}</p>;

  return (
    <section className="subscription-card feature-lock">
      <LockKeyhole aria-hidden="true" size={18} />
      <div>
        <h3>{access.name} {access.upgradeRequired && <span className="plan-tag">Pro</span>}</h3>
        <p>{access.description}</p>
        <p>{access.upgradeRequired ? "Included with Pro." :
          access.status === "roadmap" || access.status === "partial" ? "In development." : "Currently unavailable."}</p>
        {access.upgradeRequired && (onUpgrade
          ? <button type="button" onClick={onUpgrade}>Compare plans</button>
          : <a href="/subscription">Compare plans</a>)}
      </div>
    </section>
  );
}

const usageLabels = {
  savedStrategies: "Saved strategies", backtests: "Backtest jobs this month",
  concurrentBacktests: "Concurrent backtests", monteCarloPaths: "Paths per Monte Carlo run",
  aiRequests: "AI provider requests this month", customAlerts: "Custom alert rules",
  virtualPortfolios: "Virtual portfolios",
};

export function UsageIndicator({ quota, plan }) {
  const data = useEntitlements()?.capabilities;
  const limits = plan ? data?.plans.find(({ key }) => key === plan)?.limits : data?.limits;
  if (limits?.[quota] == null) return null;
  const used = plan ? null : data?.usage?.[quota];
  return <span className="subscription-usage">
    {usageLabels[quota]} <strong>{used == null ? limits[quota] : `${used} / ${limits[quota]}`}</strong>
  </span>;
}
