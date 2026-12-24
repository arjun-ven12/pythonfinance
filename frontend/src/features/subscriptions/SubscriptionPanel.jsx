import { useState } from "react";
import { platformRequest, useEntitlements } from "./entitlementContext";
import { UsageIndicator } from "./FeatureAccess";

const RESOURCE_EXPORTS = {
  strategies: "Saved strategies", strategyVersions: "Strategy versions",
  projects: "Research projects", reports: "Reports", notes: "Notes", questions: "Research questions",
  theses: "Theses", backtests: "Backtests", backtestTrades: "Backtest trades", stress: "Monte Carlo and stress tests",
  walkForward: "Walk-forward results", paperTrades: "Paper trades", matrixProposals: "Strategy allocation proposals",
  portfolioProposals: "Portfolio proposals",
};

export default function SubscriptionPanel() {
  const { capabilities, error, refresh } = useEntitlements();
  const [interval, setInterval] = useState("monthly");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [exportType, setExportType] = useState("strategies");
  const [exportPage, setExportPage] = useState({ kind: null, next: null });
  if (!capabilities) return <p role="status">{error || "Loading your subscription…"}</p>;
  const { plans, features, plan, limits, usage, resetsAt, billingAvailable, subscription } = capabilities;
  const checkoutAllowed = !subscription || ["CANCELLED", "EXPIRED"].includes(subscription.state);

  async function billingAction(action) {
    setBusy(true);
    setMessage("");
    try {
      const result = await platformRequest(`/subscription/${action}`, {
        method: "POST", data: action === "checkout" ? { interval } : {},
      });
      if (result.url) {
        const destination = new URL(result.url);
        if (destination.protocol !== "https:") throw new Error("Invalid billing destination.");
        window.location.assign(destination.href);
      } else {
        await refresh();
        setMessage("Billing status refreshed.");
      }
    } catch (failure) {
      setMessage(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function exportData(after = null) {
    setBusy(true);
    setMessage("");
    try {
      const query = after ? `?after=${encodeURIComponent(after)}` : "";
      const result = await platformRequest(`/account/research-export/${exportType}${query}`);
      const file = new Blob([JSON.stringify(result.items, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(file);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `quants-trade-${exportType}-${Date.now()}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportPage({ kind: exportType, next: result.next });
    } catch (failure) {
      setMessage(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="subscription-workspace">
    <section className="subscription-card">
      <h2>Your subscription <span className="plan-tag">{plan === "pro" ? "Pro" : "Free"}</span></h2>
      {subscription && <p>{subscription.state.toLowerCase().replaceAll("_", " ")} · {subscription.interval}
        {subscription.cancelAtEnd ? ` · Ends ${new Date(subscription.periodEnd).toLocaleDateString()}` : ""}</p>}
      <div className="subscription-usage-grid">
        {Object.keys(usage).filter((quota) => quota in limits && quota !== "virtualPortfolios").map((quota) => <UsageIndicator key={quota} quota={quota} />)}
      </div>
      <p>Monthly allowances reset {new Date(resetsAt).toLocaleDateString(undefined, { timeZone: "UTC" })} (UTC).</p>
      {billingAvailable && <footer>
        {checkoutAllowed ? <>
          <label>Billing cycle <select value={interval} onChange={(event) => setInterval(event.target.value)}>
            <option value="monthly">Monthly</option><option value="annual">Annual</option>
          </select></label>
          <button type="button" disabled={busy} onClick={() => billingAction("checkout")}>Continue to checkout</button>
        </> : <>
          <button type="button" disabled={busy} onClick={() => billingAction("portal")}>Manage billing</button>
          <button type="button" disabled={busy} onClick={() => billingAction("reconcile")}>Refresh billing status</button>
        </>}
      </footer>}
      {!billingAvailable && <p>Paid checkout is currently unavailable.</p>}
      {message && <p role="status">{message}</p>}
    </section>
    <section className="subscription-card">
      <h2>Export saved work</h2>
      <footer>
        <label>Data to export <select value={exportType} onChange={(event) => setExportType(event.target.value)}>
          {Object.entries(RESOURCE_EXPORTS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></label>
        <button type="button" disabled={busy} onClick={() => exportData()}>Download JSON</button>
        {exportPage.kind === exportType && exportPage.next &&
          <button type="button" disabled={busy} onClick={() => exportData(exportPage.next)}>Download next page</button>}
      </footer>
    </section>
    <div className="subscription-plans" aria-label="Compare plans">
      {[...plans].sort((a, b) => a.key.localeCompare(b.key)).map((item) => <section key={item.key} className="subscription-card subscription-plan">
        <h2>{item.name} {plan === item.key && <span className="plan-tag">Current plan</span>}</h2>
        <p>{item.key === "free" ? "Build, backtest and paper trade your first strategies." :
          "Includes Free features and adds advanced research workflows."}</p>
        <div className="subscription-usage-grid">
          {Object.keys(item.limits).filter((key) => key !== "virtualPortfolios").map((quota) => <UsageIndicator key={quota} quota={quota} plan={item.key} />)}
        </div>
        <ul>{Object.values(features).filter((feature) => feature.requiredPlan === item.key).map((feature) => <li key={feature.key}>
          <strong>{feature.name}</strong>
          {(!feature.available || feature.status !== "operational") && <span className="plan-tag">
            {["roadmap", "partial"].includes(feature.status) ? "In development" : "Unavailable"}
          </span>}
          <p>{feature.description}</p>
        </li>)}</ul>
      </section>)}
    </div>
  </div>;
}
