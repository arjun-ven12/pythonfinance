const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { accessError } = require("./entitlements");

const states = new Set(["ACTIVE", "TRIALING", "PAST_DUE", "CANCELLED", "EXPIRED"]);
const methods = ["checkout", "portal", "cancel", "verifyWebhook", "reconcile"];

function loadBillingProvider(env = process.env) {
  if (!env.BILLING_PROVIDER_MODULE) return null;
  if (!path.isAbsolute(env.BILLING_PROVIDER_MODULE)) throw new Error("BILLING_PROVIDER_MODULE must be an absolute path.");
  return require(env.BILLING_PROVIDER_MODULE).createBillingProvider(env);
}

function createBilling({ prisma, provider = null, env = process.env }) {
  const prices = { monthly: env.BILLING_PRO_MONTHLY_PRICE_ID, annual: env.BILLING_PRO_ANNUAL_PRICE_ID };
  const enabled = Boolean(provider);
  const redirect = enabled ? new URL(env.BILLING_RETURN_URL) : null;
  if (enabled && (
    !/^[\w-]{1,48}$/.test(provider.name || "") ||
    methods.some((method) => typeof provider[method] !== "function") ||
    !prices.monthly || !prices.annual || prices.monthly === prices.annual ||
    redirect.protocol !== "https:" || redirect.username || redirect.password
  )) throw new Error("Billing provider, return URL or price identifiers are invalid.");

  function requireProvider() {
    if (!enabled) throw accessError("FEATURE_UNAVAILABLE", { feature: "billing" });
  }

  async function current(userId) {
    return prisma.run((db) => db.userSubscription.findUnique({ where: { userId } }));
  }

  async function checkout(userId, interval, requestKey = randomUUID()) {
    requireProvider();
    if (!Object.hasOwn(prices, interval) || !/^[\w.:-]{1,128}$/.test(requestKey)) throw accessError("INVALID_REQUEST");
    const previous = await current(userId);
    if (previous && previous.provider !== provider.name) throw accessError("FEATURE_UNAVAILABLE");
    if (previous && !["CANCELLED", "EXPIRED"].includes(previous.state)) {
      throw accessError("INVALID_REQUEST", {}, "Manage your existing subscription in the billing portal.");
    }
    return provider.checkout({
      userId, customerId: previous?.customerId, priceId: prices[interval],
      returnUrl: redirect.href, idempotencyKey: `checkout:${userId}:${interval}:${requestKey}`,
    });
  }

  async function manage(userId, method) {
    requireProvider();
    const previous = await current(userId);
    if (!previous || previous.provider !== provider.name) throw accessError("RESOURCE_OWNERSHIP_VIOLATION");
    const options = { customerId: previous.customerId, subscriptionId: previous.subscriptionId, returnUrl: redirect.href };
    if (method === "portal") return provider.portal(options);
    if (method === "cancel") {
      await provider.cancel(options);
      return { pendingVerification: true };
    }
    return apply(await provider.reconcile(options), userId);
  }

  async function apply(event, expectedUserId) {
    const { id, type, userId, customerId, subscriptionId, state, priceId, interval, periodEnd, cancelAtEnd, revision } = event || {};
    const eventStrings = [id, type, userId, customerId, subscriptionId];
    const end = new Date(periodEnd);
    if (eventStrings.some((value) => typeof value !== "string" || !value || value.length > 200) ||
      (expectedUserId && userId !== expectedUserId) || !states.has(state) ||
      !Object.hasOwn(prices, interval) || priceId !== prices[interval] ||
      !periodEnd || !Number.isFinite(end.getTime()) || typeof cancelAtEnd !== "boolean" ||
      !/^\d{1,18}$/.test(String(revision))) throw accessError("INVALID_REQUEST", {}, "Invalid billing snapshot.");

    const version = BigInt(revision);
    return prisma.run((db) => db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"billing:" + provider.name + ":" + customerId}, 0))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"subscription:" + userId}, 0))`;
      const eventKey = { provider: provider.name, eventId: id };
      const recorded = await tx.billingEvent.findUnique({ where: { provider_eventId: eventKey } });
      if (recorded) return { received: true, duplicate: true };

      const [user, existing] = await Promise.all([
        tx.user.findUnique({ where: { id: userId }, select: { id: true } }),
        tx.userSubscription.findUnique({ where: { userId } }),
      ]);
      if (!user || (existing && (existing.provider !== provider.name || existing.customerId !== customerId))) {
        throw accessError("RESOURCE_OWNERSHIP_VIOLATION");
      }
      const disposition = existing && existing.revision >= version ? "STALE" : "APPLIED";
      if (disposition === "APPLIED") {
        const data = { planKey: "pro", provider: provider.name, customerId, subscriptionId,
          state, interval, periodEnd: end, cancelAtEnd, revision: version };
        await tx.userSubscription.upsert({ where: { userId }, create: { userId, ...data }, update: data });
      }
      await tx.billingEvent.create({ data: { ...eventKey, userId, type, disposition } });
      return { received: true, disposition };
    }));
  }

  async function webhook(rawBody, headers) {
    requireProvider();
    if (!Buffer.isBuffer(rawBody)) throw accessError("INVALID_REQUEST");
    let event;
    try {
      event = await provider.verifyWebhook(rawBody, headers);
    } catch {
      throw accessError("INVALID_REQUEST", {}, "Webhook verification failed.");
    }
    return event == null ? { received: true, ignored: true } : apply(event);
  }

  return { enabled, checkout, manage, webhook };
}

module.exports = { createBilling, loadBillingProvider };
