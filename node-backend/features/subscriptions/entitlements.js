const catalog = require("./catalog.json");

const errors = {
  AUTHENTICATION_REQUIRED: [401, "Authentication required."],
  INSUFFICIENT_PERMISSIONS: [403, "You do not have permission to perform this action."],
  SUBSCRIPTION_REQUIRED: [403, "Upgrade your subscription to use this feature."],
  USAGE_LIMIT_EXCEEDED: [429, "Your plan allowance has been reached."],
  FEATURE_UNAVAILABLE: [503, "This feature is currently unavailable."],
  RESOURCE_OWNERSHIP_VIOLATION: [404, "The requested resource was not found."],
  DUPLICATE_REQUEST: [409, "This request has already been submitted."],
  INVALID_REQUEST: [400, "Invalid request."],
};

function accessError(code, details = {}, message) {
  const [statusCode, defaultMessage] = errors[code];
  return Object.assign(new Error(message || defaultMessage), { code, statusCode, details });
}

function effectivePlan(subscription, now) {
  if (
    subscription?.planKey === "pro" &&
    ["ACTIVE", "TRIALING"].includes(subscription.state) &&
    new Date(subscription.periodEnd) > now
  ) return "pro";
  return "free";
}

function utcMonth(now) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function createEntitlements({ prisma, clock = () => new Date() }) {
  async function context(db, userId, { inspect = false } = {}) {
    if (!userId) throw accessError("AUTHENTICATION_REQUIRED");
    const now = clock();
    const [user, subscription, plans, flags, grants, overrides] = await Promise.all([
      db.user.findUnique({ where: { id: userId }, select: { verificationStatus: true, role: true } }),
      db.userSubscription.findUnique({ where: { userId } }),
      db.subscriptionPlan.findMany(),
      db.platformFeature.findMany(),
      db.planEntitlement.findMany(),
      db.userFeatureOverride.findMany({ where: { userId, expiresAt: { gt: now } } }),
    ]);
    if (!user) throw accessError("AUTHENTICATION_REQUIRED");
    const verified = user.verificationStatus === "VERIFIED";
    if (!verified && !inspect) throw accessError("INSUFFICIENT_PERMISSIONS");
    const plan = effectivePlan(subscription, now);
    const limits = plans.find((row) => row.key === plan)?.limits;
    if (!limits) throw accessError("FEATURE_UNAVAILABLE");
    const features = Object.fromEntries(Object.entries(catalog.features).map(([key, definition]) => {
      const [name, defaultPlan, status, , description, quotas = []] = definition;
      const requiredPlan = grants.filter((grant) => grant.featureKey === key)
        .map((grant) => grant.planKey)
        .filter((key) => Object.hasOwn(catalog.plans, key))
        .sort((left, right) => catalog.plans[left].rank - catalog.plans[right].rank)[0];
      const configured = flags.some((flag) => flag.key === key && flag.available);
      const available = Boolean(requiredPlan && status === "operational" && configured);
      const override = overrides.find((row) => row.featureKey === key);
      const planAllowed = catalog.plans[plan].rank >= (catalog.plans[requiredPlan]?.rank ?? Infinity);
      const upgradeRequired = available && override == null && !planAllowed;
      return [key, { key, name, requiredPlan: requiredPlan || defaultPlan, status, description, available,
        allowed: verified && available && (override?.allowed ?? planAllowed), upgradeRequired,
        limits: Object.fromEntries(quotas.map((quota) => [quota, limits[quota]])) }];
    }));
    return { plan, limits, features, subscription, role: user.role, now };
  }

  function assertInContext(ctx, key, requiredRole) {
    const feature = ctx.features[key];
    if (!feature?.available) throw accessError("FEATURE_UNAVAILABLE", { feature: key });
    if (requiredRole && ctx.role !== requiredRole) throw accessError("INSUFFICIENT_PERMISSIONS");
    if (feature.upgradeRequired) throw accessError("SUBSCRIPTION_REQUIRED", { feature: key, requiredPlan: feature.requiredPlan });
    if (!feature.allowed) throw accessError("INSUFFICIENT_PERMISSIONS", { feature: key });
    return feature;
  }

  const getContext = (userId) => prisma.run((db) => context(db, userId));
  const assert = async (userId, key, requiredRole) => assertInContext(await getContext(userId), key, requiredRole);
  const requestContext = Symbol("request entitlements");
  const middleware = (key, requiredRole) => async (req, _res, next) => {
    req[requestContext] ||= getContext(req.user?.id);
    assertInContext(await req[requestContext], key, requiredRole);
    next();
  };

  function owned(model, parameter = "id") {
    return async (req, _res, next) => {
      const row = await prisma.run((db) => db[model].findFirst({
        where: { id: req.params[parameter], userId: req.user.id }, select: { id: true },
      }));
      if (!row) throw accessError("RESOURCE_OWNERSHIP_VIOLATION");
      next();
    };
  }

  async function capabilities(userId, options) {
    return prisma.run(async (db) => {
      const { plan, limits, features, subscription, now } = await context(db, userId, options);
      const periodStart = utcMonth(now);
      const [usage, concurrentBacktests, savedStrategies, customAlerts, onboarding] = await Promise.all([
        db.usageReservation.groupBy({ by: ["bucket"], where: {
          userId, periodStart, amount: { gt: 0 }, OR: [{ state: "COMMITTED" }, { state: "RESERVED", expiresAt: { gt: now } }],
        }, _sum: { amount: true } }),
        db.usageReservation.count({ where: { userId, bucket: "backtests", state: "RESERVED", expiresAt: { gt: now } } }),
        db.strategyExperiment.count({ where: { userId } }),
        db.alertRule.count({ where: { userId } }),
        db.onboardingProfile.findUnique({ where: { userId } }),
      ]);
      const subscriptionDetails = subscription && {
        state: subscription.state, interval: subscription.interval,
        periodEnd: subscription.periodEnd, cancelAtEnd: subscription.cancelAtEnd,
      };
      return { plan, limits, features, subscription: subscriptionDetails,
        usage: { backtests: 0, aiRequests: 0, ...Object.fromEntries(usage.map((row) => [row.bucket, row._sum.amount])),
          concurrentBacktests, savedStrategies, customAlerts, virtualPortfolios: 1 },
        periodStart, resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
        onboarding: onboarding?.answers || null };
    });
  }

  return { context, getContext, assert, assertInContext, middleware, owned, capabilities };
}

module.exports = { createEntitlements, accessError, effectivePlan, utcMonth };
