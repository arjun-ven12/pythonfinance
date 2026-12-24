function executionPrice(payload, { maxAgeMs = 20 * 60_000, now = Date.now() } = {}) {
  const price = Number(payload?.quote?.last ?? payload?.marketData?.last);
  const timestamp = Date.parse(payload?.lastUpdated ?? payload?.marketData?.timestamp);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timestamp) || timestamp > now + 60_000 || now - timestamp > maxAgeMs || payload?.isStale || payload?.source === "SCANNER_CACHE") {
    throw new Error("A fresh execution quote is required; cached scanner or stale prices cannot fill an order.");
  }
  return price;
}
module.exports = { executionPrice };
