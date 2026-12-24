const { fail } = require('./executionPolicy');
// A validation cannot gain a new lifetime when a later dependency finally returns.
function dispatchDeadline(snapshot, quote, policy, validatedAt) {
  const deadline = Math.min(Date.parse(snapshot.timestamp) + 30000,
    Date.parse(quote.timestamp) + policy.maxQuoteAgeMs, validatedAt + 5000);
  if (!Number.isFinite(deadline)) throw fail('Dispatch freshness cannot be verified.', 'STALE_MARKET_DATA');
  return deadline;
}
function assertDispatchWindow(deadline, now) {
  if (!Number.isFinite(deadline) || now >= deadline) throw fail('Risk validation expired before broker dispatch.', 'DISPATCH_EXPIRED');
}
module.exports = { dispatchDeadline, assertDispatchWindow };
