const { fail, finite } = require("./executionPolicy");

// History is supplied first, refreshed current orders last. One broker identity
// must have one interpretation everywhere (coverage, reservations and fills).
function normalizeOrders(rows) {
  const orders = new Map();
  for (const row of rows) {
    const id = String(row.brokerOrderId || row.order_id || "");
    if (!id) throw fail("Broker order identity is missing.", "RECONCILIATION_MISMATCH");
    const prior = orders.get(id);
    if (prior) {
      const client = o => String(o.clientOrderId || o.remark || "");
      if (client(prior) && client(row) && client(prior) !== client(row)) throw fail("Conflicting client identities for one broker order.", "RECONCILIATION_MISMATCH");
      const before = Date.parse(prior.updated_time || prior.updatedAt);
      const after = Date.parse(row.updated_time || row.updatedAt);
      if (Number.isFinite(before) && Number.isFinite(after) && before > after) continue;
    }
    orders.set(id, row);
  }
  return [...orders.values()];
}

function trackedRemaining(parent, children) {
  const sold = children.filter(c => c.side === "SELL" && ["STOP", "EXIT"].includes(c.purpose))
    .reduce((sum, c) => sum + finite(c.filledQuantity, "tracked exit fills"), 0);
  const quantity = finite(parent.filledQuantity, "tracked entry fills") - sold;
  if (quantity < -1e-8) throw fail("Tracked exits exceed their entry fills.", "RECONCILIATION_MISMATCH");
  return Math.max(0, quantity);
}

module.exports = { normalizeOrders, trackedRemaining };
