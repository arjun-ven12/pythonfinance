// Shared deterministic validation for read-only deployed soak observations.
function validateObservation({ health, status, now = Date.now() }) {
  if (health?.status !== 'ok' || health.database !== 'available') throw Error('Deployment/database health is unverified.');
  if (health.liveDispatchGate !== false || status?.deploymentLiveEnabled !== false) throw Error('Deployment live gate is enabled or unverified; paper-only acceptance aborted.');
  const c = status.control;
  if (c?.mode !== 'PAPER_AUTONOMOUS' || c.status !== 'ACTIVE' || c.accountId !== 'INTERNAL_PAPER') throw Error('Paper controller is not active on Internal Paper.');
  const reconciledAt = Date.parse(c.lastReconciledAt);
  if (!Number.isFinite(reconciledAt) || now - reconciledAt > 90000 || reconciledAt > now + 1000) throw Error('Paper reconciliation heartbeat is stale or invalid.');
}
module.exports = { validateObservation };
