import { useState } from "react";
import { platformRequest, useEntitlements } from "./entitlementContext";

export default function SubscriptionAdmin() {
  const { capabilities, refresh } = useEntitlements() || {};
  const [accounts, setAccounts] = useState([]);
  const [selected, setSelected] = useState("");
  const [account, setAccount] = useState(null);
  const [audit, setAudit] = useState(null);
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  const [plan, setPlan] = useState("free");
  const [limit, setLimit] = useState("savedStrategies");
  const [value, setValue] = useState("");
  const [featureKey, setFeatureKey] = useState("strategy.studio");
  const [days, setDays] = useState("7");
  const [reason, setReason] = useState("");

  async function perform(work) {
    setPending(true);
    setFeedback("");
    try {
      await work();
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setPending(false);
    }
  }

  const getAccount = (id) => platformRequest(`/admin/subscriptions/users/${encodeURIComponent(id)}`);
  if (!capabilities) return null;
  const feature = capabilities.features[featureKey];

  return <section className="subscription-card subscription-admin">
    <h2>Subscription administration</h2>
    <footer>
      <button disabled={pending} type="button" onClick={() => perform(async () => setAccounts(await platformRequest("/admin/subscriptions/users")))}>Load accounts</button>
      {accounts.length === 50 && <button disabled={pending} type="button" onClick={() => perform(async () => {
        setAccounts(await platformRequest(`/admin/subscriptions/users?after=${encodeURIComponent(accounts.at(-1).id)}`));
      })}>Next accounts</button>}
      <button disabled={pending} type="button" onClick={() => perform(async () => setAudit(await platformRequest("/admin/subscriptions/audit")))}>Load audit history</button>
    </footer>
    <label>Account <select value={selected} onChange={(event) => {
      const id = event.target.value;
      setSelected(id);
      setAccount(null);
      if (id) void perform(async () => setAccount(await getAccount(id)));
    }}>
      <option value="">Select an account</option>
      {accounts.map((user) => <option key={user.id} value={user.id}>{user.email} · {user.subscription?.state || "Free"}</option>)}
    </select></label>
    {account && <details>
      <summary>Account entitlements, usage and billing events</summary>
      <p>Effective plan {account.capabilities.plan}</p>
      <p>Usage {Object.entries(account.capabilities.usage).map(([key, amount]) => `${key} ${amount}`).join(" · ")}</p>
      <ul>{Object.values(account.capabilities.features).map((item) => <li key={item.key}>{item.name} · {item.allowed ? "Allowed" : "Restricted"}</li>)}</ul>
      <ul>{account.overrides.map((override) => <li key={override.featureKey}>{override.featureKey} · {override.allowed ? "Granted" : "Denied"} · {override.reason} · {new Date(override.expiresAt).toLocaleDateString()}</li>)}</ul>
      <ul>{account.events.map((event) => <li key={`${event.provider}:${event.eventId}`}>{event.type} · {event.disposition} · {new Date(event.receivedAt).toLocaleString()}</li>)}</ul>
    </details>}
    <form onSubmit={(event) => {
      event.preventDefault();
      void perform(async () => {
        await platformRequest(`/admin/subscriptions/plans/${plan}`, { method: "PATCH", data: { limits: { [limit]: Number(value) } } });
        await refresh();
        setFeedback("Plan allowance saved.");
      });
    }}>
      <h3>Plan allowance</h3>
      <footer>
        <label>Plan <select value={plan} onChange={(event) => setPlan(event.target.value)}><option value="free">Free</option><option value="pro">Pro</option></select></label>
        <label>Allowance <select value={limit} onChange={(event) => setLimit(event.target.value)}>
          {Object.keys(capabilities.limits).map((key) => <option key={key}>{key}</option>)}
        </select></label>
        <label>New limit <input type="number" min="0" step="1" value={value} required onChange={(event) => setValue(event.target.value)} /></label>
        <button type="submit" disabled={pending}>Save allowance</button>
      </footer>
    </form>
    <h3>Feature availability and overrides</h3>
    <footer>
      <label>Feature <select value={featureKey} onChange={(event) => setFeatureKey(event.target.value)}>
        {Object.values(capabilities.features).filter((item) => item.status === "operational").map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}
      </select></label>
      <button disabled={pending} type="button" onClick={() => perform(async () => {
        await platformRequest(`/admin/subscriptions/features/${featureKey}`, { method: "PATCH", data: { available: !feature.available } });
        await refresh();
        setFeedback("Feature availability saved.");
      })}>{feature.available ? "Disable feature" : "Enable feature"}</button>
    </footer>
    {selected && <footer>
      <label>Days <input type="number" value={days} min="1" max="90" onChange={(event) => setDays(event.target.value)} /></label>
      <label>Reason <input value={reason} maxLength="500" onChange={(event) => setReason(event.target.value)} /></label>
      {[true, false].map((allowed) => <button key={String(allowed)} disabled={pending || !reason.trim() || !(Number(days) >= 1 && Number(days) <= 90)} type="button" onClick={() => perform(async () => {
        await platformRequest(`/admin/subscriptions/users/${encodeURIComponent(selected)}/overrides/${featureKey}`, {
          method: "PUT", data: { allowed, expiresAt: new Date(Date.now() + Number(days) * 86400_000).toISOString(), reason },
        });
        setAccount(await getAccount(selected));
        setFeedback("Temporary override saved.");
      })}>{allowed ? "Grant access" : "Deny access"}</button>)}
    </footer>}
    {audit && <details open><summary>Recent audited changes</summary><ul>{audit.map((entry) => <li key={entry.id}>
      {new Date(entry.createdAt).toLocaleString()} · {entry.action} · {entry.actorId} · {entry.target}
    </li>)}</ul></details>}
    {feedback && <p role="status">{feedback}</p>}
  </section>;
}
