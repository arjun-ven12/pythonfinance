const crypto = require("node:crypto");
const { canonical, policyHash, fail } = require("./executionPolicy");
const REQUIRED_CHECKS = ["brokerConnection", "accountIdentity", "marketPermissions", "freshMarketData", "nativeStop", "partialFills", "cancelReplace", "timeoutRecovery", "restartRecovery", "reconciliation", "paperSoak"];
function verifyAuthorization(envelope, { userId, mode, policy, env = process.env, now = Date.now() }) {
  if (env.LIVE_TRADING_ENABLED !== "true") throw fail("Deployment live trading is disabled.", "LIVE_DISABLED");
  if (!env.LIVE_OPERATOR_PUBLIC_KEY || !env.RENDER_GIT_COMMIT) throw fail("Operator key and deployment revision are required.", "ACTIVATION_REQUIRED");
  const claims = envelope?.claims;
  let verified = false;
  try { verified = crypto.verify(null, Buffer.from(canonical(claims)), env.LIVE_OPERATOR_PUBLIC_KEY.replace(/\\n/g, "\n"), Buffer.from(envelope.signature, "base64")); } catch { /* fail closed */ }
  if (!verified || claims.userId !== userId || claims.mode !== mode || claims.policyHash !== policyHash(policy) || claims.accountId !== policy.accountId || claims.revision !== env.RENDER_GIT_COMMIT) throw fail("Operator authorization does not match this account, policy and deployment.", "ACTIVATION_REQUIRED");
  const expiry = Date.parse(claims.expiresAt); const issued = Date.parse(claims.issuedAt);
  if (!Number.isFinite(expiry) || !Number.isFinite(issued) || issued > now + 1000 || now >= expiry || expiry - issued > 86400000 || now - issued > 86400000) throw fail("Operator authorization is expired or invalid.", "ACTIVATION_REQUIRED");
  if (claims.explicitActivation !== `ACTIVATE ${mode} ${policy.accountId}` || REQUIRED_CHECKS.some((key) => claims.acceptance?.[key] !== "PASSED") || !/^[a-f0-9]{64}$/.test(claims.acceptanceEvidenceHash || "") || claims.acceptance?.realBrokerVerified !== true || !Number.isFinite(claims.acceptance?.soakDurationMs) || claims.acceptance.soakDurationMs < 86400000) throw fail("Signed real-account acceptance and a completed 24-hour paper soak are required.", "ACCEPTANCE_REQUIRED");
  return claims;
}
const permits = new WeakMap();
function issuePermit({ accountId, action, intentId }) { const permit = Object.freeze({}); permits.set(permit, { accountId, action, intentId }); return permit; }
function consumePermit(permit, { accountId, action }) {
  const claims = permits.get(permit); permits.delete(permit);
  if (!claims || claims.accountId !== String(accountId) || claims.action !== action) throw fail("Live dispatch requires a one-use server permit.", "DISPATCH_DENIED");
  return claims;
}
module.exports = { REQUIRED_CHECKS, verifyAuthorization, issuePermit, consumePermit };
