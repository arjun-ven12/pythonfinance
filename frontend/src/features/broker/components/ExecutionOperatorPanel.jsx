import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL, apiFetch } from "../../../services/apiClient";
import ConfirmDialog from "../../../components/common/ConfirmDialog";

const initialPolicy = { symbols: [], markets: ["US"], strategyVersionIds: [], accountId: "", currency: "USD",
  maxOrderNotional: 500, maxPositionNotional: 1000, maxDailyNotional: 2000, maxDailyOrders: 5,
  maxOpenPositions: 3, maxDailyLossPct: 1, maxDrawdownPct: 3, maxGrossExposurePct: 30,
  maxRiskPerTradePct: 0.5, maxQuoteAgeMs: 15000, maxSpreadBps: 30, maxSlippageBps: 20,
  protection: "BROKER_STOP_MONITORED_TARGET", acceptProtectionGap: false, acceptMonitoredTarget: false, acceptMarketExit: false };
const limits = { maxOrderNotional: "Maximum order value", maxPositionNotional: "Maximum position value", maxDailyNotional: "Daily order-value budget",
  maxDailyOrders: "Maximum daily entries", maxOpenPositions: "Maximum open positions", maxGrossExposurePct: "Maximum gross exposure (%)",
  maxDailyLossPct: "Maximum daily loss (%)", maxDrawdownPct: "Maximum drawdown (%)", maxRiskPerTradePct: "Maximum stop risk per trade (%)" };
async function request(path, body) {
  const response = await apiFetch(`${API_BASE_URL}/api/execution/${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || "Execution request failed."); return result;
}
export default function ExecutionOperatorPanel() {
  const initialized = useRef(false);
  const pendingMutations = useRef(0);
  const [data, setData] = useState(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("PAPER_AUTONOMOUS"); const [policy, setPolicy] = useState(initialPolicy);
  const [authorization, setAuthorization] = useState(""); const [approvalId, setApprovalId] = useState("");
  const [confirm, setConfirm] = useState(null); const [strategies, setStrategies] = useState([]);
  const [reductions, setReductions] = useState({});
  const [observedAt, setObservedAt] = useState(0);
  const refresh = useCallback(async () => { setObservedAt(Date.now()); try { const next = await request("status"); setData(next); if (!initialized.current && next.control) { initialized.current = true; setMode(next.control.mode); setPolicy({ ...initialPolicy, ...next.control.policy }); } } catch (e) { setError(e.message); } finally { setObservedAt(Date.now()); } }, []);
  useEffect(() => { let active = true; request("strategies").then((value) => { if (active) setStrategies(value); }).catch(() => {}); return () => { active = false; }; }, []);
  useEffect(() => { let active = true; const update = () => { if (active) void refresh(); }; update(); const timer = setInterval(update, 5000); return () => { active = false; clearInterval(timer); }; }, [refresh]);
  async function act(path, body) { pendingMutations.current++; setBusy(true); setError(""); try { const result = await request(path, body); await refresh(); return result; } catch (e) { setError(e.message); return null; } finally { pendingMutations.current--; setBusy(pendingMutations.current > 0); } }
  const c = data?.control; const live = c?.mode?.startsWith("LIVE_"); const s = c?.snapshot;
  const snapshotAge = observedAt - Date.parse(c?.lastReconciledAt);
  const snapshotFresh = Number.isFinite(snapshotAge) && snapshotAge >= -1000 && snapshotAge <= 30000;
  const update = (key, value) => setPolicy((current) => ({ ...current, [key]: value }));
  const positions = s?.positions || [];
  const gross = positions.reduce((sum, p) => sum + Math.abs(Number(p.marketValue)), 0);
  const dailyLossPct = s && c?.dayStartEquity ? Math.max(0, (c.dayStartEquity - s.equity) / c.dayStartEquity * 100) : 0;
  const drawdownPct = s && c?.highWaterEquity ? Math.max(0, (c.highWaterEquity - s.equity) / c.highWaterEquity * 100) : 0;
  return <section className="strategy-lab-card" aria-label="Execution operator console" style={{ border: `2px solid ${live ? "#dc2626" : "#15803d"}`, marginBottom: 20, padding: 16 }}>
    <h2>Execution operator console</h2>
    <p role="status"><strong>{live ? "LIVE • REAL MONEY" : "PAPER"}</strong> · {c?.mode || "Not configured"} · {c?.status || "DISABLED"}</p>
    <p>Deployment live gate: <strong>{data?.deploymentLiveEnabled ? "enabled; signed account acceptance still required" : "DISABLED"}</strong></p>
    {error && <p role="alert">{error}</p>}{c?.lastError && <p role="alert">{c.lastError}</p>}
    {live && s && !snapshotFresh && <p>Broker snapshot is stale; connection and protection require reconciliation.</p>}
    <button type="button" disabled={!c} onClick={() => act("stop", {})} style={{ background: "#b91c1c", color: "white" }}>Emergency stop — halt new entries</button>
    <button type="button" disabled={busy || !c} onClick={() => act("reconcile", {})}>Reconcile account</button>
    <p>Native stops are preserved on a stop. Pending entries are cancelled when broker state and authorization permit. This does not automatically liquidate positions.</p>
    <dl className="strategy-evidence-metrics">
      <div><dt>Account / currency</dt><dd>{c?.accountId || "—"} / {c?.currency || "—"}</dd></div>
      <div><dt>Authenticated</dt><dd>{s?.authenticated && snapshotFresh ? "Verified at reconciliation" : "Unverified / stale"}</dd></div>
      <div><dt>Equity</dt><dd>{s?.equity ?? "—"}</dd></div><div><dt>Available capital</dt><dd>{s ? Math.min(s.cash, s.buyingPower) : "—"}</dd></div>
      <div><dt>Gross exposure</dt><dd>{s ? positions.reduce((sum, p) => sum + Math.abs(Number(p.marketValue)), 0).toFixed(2) : "—"}</dd></div>
      <div><dt>Daily performance</dt><dd>{s && c?.dayStartEquity ? (s.equity - c.dayStartEquity).toFixed(2) : "—"}</dd></div>
      <div><dt>Since activation</dt><dd>{s && c?.baselineEquity ? (s.equity - c.baselineEquity).toFixed(2) : "—"}</dd></div>
      <div><dt>Last reconciliation</dt><dd>{c?.lastReconciledAt ? new Date(c.lastReconciledAt).toLocaleString() : "Never"}</dd></div>
      <div><dt>Protection confirmed</dt><dd>{s?.positionsProtected === true && snapshotFresh ? "Yes, at last reconciliation" : live ? "Unverified / pending" : "Software monitored"}</dd></div>
      <div><dt>Exposure utilization</dt><dd>{s ? `${(gross / s.equity * 100).toFixed(2)}% / ${c.policy.maxGrossExposurePct}%` : "—"}</dd></div>
      <div><dt>Daily loss utilization</dt><dd>{c ? `${dailyLossPct.toFixed(2)}% / ${c.policy.maxDailyLossPct}%` : "—"}</dd></div>
      <div><dt>Drawdown utilization</dt><dd>{c ? `${drawdownPct.toFixed(2)}% / ${c.policy.maxDrawdownPct}%` : "—"}</dd></div>
      <div><dt>Position utilization</dt><dd>{c ? `${positions.length} / ${c.policy.maxOpenPositions}` : "—"}</dd></div>
      <div><dt>Active strategy versions</dt><dd>{c?.policy.strategyVersionIds.join(", ") || "None"}</dd></div>
      <div><dt>Broker fees</dt><dd>{s?.feeStatus || (live ? "Unverified" : "Simulated")}</dd></div>
    </dl>
    <details><summary>Mode, strategies and risk limits</summary>
      <label>Execution mode<select value={mode} onChange={(e) => setMode(e.target.value)}><option value="PAPER_AUTONOMOUS">Paper autonomous</option><option value="LIVE_SUPERVISED">Live supervised</option><option value="LIVE_AUTONOMOUS">Live autonomous</option></select></label>
      <label>Execution account ID<input value={policy.accountId} onChange={(e) => update("accountId", e.target.value)} /></label>
      <label>Account currency<select value={policy.currency} onChange={(e) => update("currency", e.target.value)}><option>USD</option><option>SGD</option></select></label>
      <label>Permitted symbols<input value={policy.symbols.join(",")} onChange={(e) => update("symbols", e.target.value.toUpperCase().split(",").map((v) => v.trim()).filter(Boolean))} /></label>
      <label>Permitted markets<input value={policy.markets.join(",")} onChange={(e) => update("markets", e.target.value.toUpperCase().split(",").map((v) => v.trim()).filter(Boolean))} /></label>
      <label>Approved strategy versions<select multiple value={policy.strategyVersionIds} onChange={(e) => update("strategyVersionIds", [...e.target.selectedOptions].map((o) => o.value))}>{strategies.map((v) => <option key={v.id} value={v.id}>{v.experiment?.name || v.id} · v{v.version}</option>)}</select></label>
      {Object.entries(limits).map(([key, label]) => <label key={key}>{label}<input type="number" min="0" step="any" value={policy[key]} onChange={(e) => update(key, Number(e.target.value))} /></label>)}
      {mode.startsWith("LIVE_") && <label><input type="checkbox" checked={policy.acceptProtectionGap && policy.acceptMonitoredTarget && policy.acceptMarketExit} onChange={(e) => setPolicy((p) => ({ ...p, acceptProtectionGap: e.target.checked, acceptMonitoredTarget: e.target.checked, acceptMarketExit: e.target.checked }))} />I accept the entry-fill-to-stop interval and application-managed target limitations, including market exit slippage and outages. Native linked orders have not been assumed.</label>}
      <button type="button" disabled={busy || c?.status === "ACTIVE"} onClick={() => act("configure", { mode, policy: { ...policy, accountId: mode === "PAPER_AUTONOMOUS" ? "INTERNAL_PAPER" : policy.accountId } })}>Save disabled configuration</button>
      <p>Current policy fingerprint: {data?.policyHash || "—"}</p>
      <button type="button" disabled={!c} onClick={() => { const url = URL.createObjectURL(new Blob([JSON.stringify({ control: { userId: c.userId, mode: c.mode, accountId: c.accountId, policy: c.policy } }, null, 2)], { type: "application/json" })); const link = document.createElement("a"); link.href = url; link.download = "execution-status.json"; link.click(); URL.revokeObjectURL(url); }}>Download activation input</button>
      {c?.mode?.startsWith("LIVE_") && <label>Signed activation document<textarea value={authorization} onChange={(e) => setAuthorization(e.target.value)} placeholder="Paste the separately signed operator activation document" /></label>}
      <button type="button" disabled={busy || !c || (live && !data?.deploymentLiveEnabled)} onClick={() => { try { void act("activate", { authorization: live ? JSON.parse(authorization) : undefined }); } catch { setError("Activation document must be valid JSON."); } }}>Activate configured mode</button>
    </details>
    {live && <details><summary>Supervised live order</summary><p>Select an existing approved proposal. Executing authorizes its entry, native stop, and specified monitored exit lifecycle.</p>
      <label>Approved proposal ID<input value={approvalId} onChange={(e) => setApprovalId(e.target.value)} /></label>
      <button disabled={busy || c.status !== "ACTIVE"} type="button" onClick={async () => { const intent = await act("intents", { approvalId }); if (intent) setConfirm(intent); }}>Prepare approved live order</button>
    </details>}
    <h3>Positions and protection</h3>
    <ul>{positions.map((p) => { const parent = data?.intents?.find((i) => i.symbol === p.symbol && i.purpose === "ENTRY" && i.filledQuantity > 0 && i.protectionState !== "CLOSED"); return <li key={p.symbol}>{p.symbol}: {p.quantity} shares · {Number(p.marketValue).toFixed(2)} {live && parent && <>
      <button type="button" disabled={busy} onClick={() => setConfirm({ ...parent, operation: "close" })}>Close {p.symbol}</button>
      <label>Reduction shares for {p.symbol}<input type="number" min="1" max={p.quantity} value={reductions[p.symbol] || ""} onChange={(e) => setReductions((current) => ({ ...current, [p.symbol]: e.target.value }))} /></label>
      <button type="button" disabled={busy || !(Number(reductions[p.symbol]) > 0 && Number(reductions[p.symbol]) <= p.quantity)} onClick={() => setConfirm({ ...parent, operation: "close", reductionQuantity: Number(reductions[p.symbol]) })}>Reduce {p.symbol}</button>
      <button type="button" disabled={busy} onClick={() => setConfirm({ ...parent, operation: "repair" })}>Repair {p.symbol} stop</button>
    </>}</li>; })}</ul>
    <h3>Orders and execution activity</h3>
    <table><thead><tr><th>Symbol</th><th>Side / quantity</th><th>State</th><th>Protection</th></tr></thead><tbody>{data?.intents?.map((i) => <tr key={i.id}><td>{i.symbol}</td><td>{i.side} {i.quantity} ({i.filledQuantity} filled)</td><td>{i.state}</td><td>{i.protectionState}</td></tr>)}</tbody></table>
    <h3>Recent broker fills</h3>
    <ul>{data?.fills?.map((f) => <li key={f.id}>{f.symbol} · {f.side} {f.quantity} at {f.price} · commission {f.commission ?? "pending broker reporting"}</li>)}</ul>
    <ul>{data?.events?.slice(0, 10).map((e) => <li key={e.id}>{new Date(e.createdAt).toLocaleString()} · {e.severity} · {e.message}</li>)}</ul>
    <ConfirmDialog open={Boolean(confirm)} title="Authorize real-money execution" tone="warning" confirmLabel="Execute live order" cancelLabel="Cancel"
      message={confirm?.operation ? `${confirm.operation === "close" ? confirm.reductionQuantity ? `Reduce ${confirm.reductionQuantity} shares using the monitored market-exit sequence for` : "Close the remaining position using the monitored market-exit sequence for" : "Retry a rejected native stop for"} ${confirm.symbol} in account ${confirm.accountId}. Current broker state and authorization must pass. Remaining shares regain a native stop.` : confirm ? `${confirm.side} ${confirm.quantity} ${confirm.symbol} ${confirm.side === "SELL" ? `through the monitored market-exit sequence (reference ${confirm.limitPrice}; execution price is not guaranteed)` : `at limit ${confirm.limitPrice}` } in account ${confirm.accountId}. Stop ${confirm.stopPrice}; target ${confirm.targetPrice}. This sends real broker orders and authorizes their protective lifecycle.` : ""}
      onCancel={() => setConfirm(null)} onConfirm={async () => { const item = confirm; setConfirm(null); if (item.operation) await act(`positions/${item.id}/${item.operation === "close" ? "close" : "retry-protection"}`, { confirmation: item.reductionQuantity ? `REDUCE LIVE ${item.symbol} ${item.reductionQuantity}` : `${item.operation === "close" ? "CLOSE LIVE" : "REPAIR STOP"} ${item.symbol}`, ...(item.reductionQuantity ? { quantity: item.reductionQuantity } : {}) }); else await act(`intents/${item.id}/authorize`, { confirmation: `EXECUTE LIVE ${item.id}` }); }} />
  </section>;
}
