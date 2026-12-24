const express = require("express");
const catalog = require("./catalog.json");
const { accessError } = require("./entitlements");
const { questions, validateAnswers, recommend } = require("./onboarding");
const { getDefaultStrategyStorageService } = require("../strategyLab/services/strategyStorage.service");

function createSubscriptionRouter({ prisma, entitlements, billing, requireAdmin }) {
  const router = express.Router();
  router.use(["/subscription", "/onboarding", "/account/research-export", "/admin/subscriptions"], (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  const reply = (work) => async (req, res) => res.json(await work(req));

  router.get("/subscription/capabilities", reply(async (req) => {
    const result = await entitlements.capabilities(req.user.id);
    const plans = await prisma.run((db) => db.subscriptionPlan.findMany());
    return { ...result, plans, billingAvailable: billing.enabled, recommendations: recommend(result.onboarding) };
  }));
  router.post("/subscription/checkout", reply((req) => billing.checkout(req.user.id, req.body?.interval, req.get("Idempotency-Key"))));
  for (const action of ["portal", "cancel", "reconcile"]) {
    router.post(`/subscription/${action}`, reply((req) => billing.manage(req.user.id, action)));
  }

  router.get("/onboarding", reply(() => questions));
  router.put("/onboarding", reply(async (req) => {
    const answers = validateAnswers(req.body);
    const { id: userId } = req.user;
    await prisma.run((db) => db.onboardingProfile.upsert({ where: { userId }, create: { userId, answers }, update: { answers } }));
    return { answers, recommendations: recommend(answers) };
  }));

  const exportModels = {
    strategies: "strategyExperiment", strategyVersions: "strategyVersion",
    projects: "researchProject", reports: "researchReport", notes: "researchNote", questions: "researchQuestion",
    theses: "researchThesis", backtests: "strategyRun", backtestTrades: "strategyRunTrade",
    stress: "strategyStressResult", walkForward: "walkForwardRun", paperTrades: "paperTrade",
    portfolioProposals: "portfolioProposal", matrixProposals: "matrixProposal",
  };
  router.get("/account/research-export/:kind", entitlements.middleware("account.export"), reply(async (req) => {
    if (!Object.hasOwn(exportModels, req.params.kind)) throw accessError("INVALID_REQUEST");
    const userId = req.user.id;
    const cursor = typeof req.query.after === "string" ? req.query.after : "";
    const rows = await prisma.run((db) => db[exportModels[req.params.kind]].findMany({
      where: { userId, ...(cursor && { id: { gt: cursor } }) }, orderBy: { id: "asc" }, take: 51,
    }));
    const items = rows.slice(0, 50);
    const strategyKind = req.params.kind;
    if (strategyKind === "strategies" || strategyKind === "strategyVersions") {
      const storage = getDefaultStrategyStorageService();
      const hydrate = strategyKind === "strategies" ? storage.hydrateStrategyExperimentRecord : storage.hydrateStrategyVersionRecord;
      return {
        items: items.map((record) => {
          const { id, experimentId, name, description, status, version, settingsJson, strategyJson, createdAt, updatedAt } = hydrate(record);
          return { id, experimentId, name, description, status, version, settingsJson, strategyJson, createdAt, updatedAt };
        }),
        next: rows.length === 51 ? rows[49].id : null,
      };
    }
    return { items, next: rows.length === 51 ? rows[49].id : null };
  }));

  router.use("/admin/subscriptions", requireAdmin);
  router.get("/admin/subscriptions/users", reply((req) => prisma.run((db) => db.user.findMany({
    where: typeof req.query.after === "string" ? { id: { gt: req.query.after } } : {},
    select: { id: true, email: true, name: true, role: true, verificationStatus: true,
      subscription: { select: { state: true, planKey: true, interval: true, periodEnd: true } } },
    orderBy: { id: "asc" }, take: 50,
  }))));
  router.get("/admin/subscriptions/users/:id", reply(async (req) => {
    const userId = req.params.id;
    const [capabilities, overrides, events] = await Promise.all([
      entitlements.capabilities(userId, { inspect: true }),
      prisma.run((db) => db.userFeatureOverride.findMany({ where: { userId } })),
      prisma.run((db) => db.billingEvent.findMany({ where: { userId }, orderBy: { receivedAt: "desc" }, take: 100 })),
    ]);
    return { capabilities, overrides, events };
  }));
  router.get("/admin/subscriptions/audit", reply(() => prisma.run((db) =>
    db.subscriptionAudit.findMany({ orderBy: { createdAt: "desc" }, take: 100 }))));

  function audited(action, target, req, work) {
    return prisma.run((db) => db.$transaction(async (tx) => {
      const result = await work(tx);
      await tx.subscriptionAudit.create({ data: { actorId: req.user.id, action, target, details: { result } } });
      return result;
    }));
  }

  router.patch("/admin/subscriptions/plans/:key", reply(async (req) => {
    const key = req.params.key;
    if (!Object.hasOwn(catalog.plans, key)) throw accessError("INVALID_REQUEST");
    const changes = Object.entries(req.body?.limits || {});
    if (!changes.length || changes.some(([name, value]) => !Object.hasOwn(catalog.plans[key].limits, name) ||
      !Number.isSafeInteger(value) || value < 0 || value > 100_000 || (name === "monteCarloPaths" && value > 10_000))) {
      throw accessError("INVALID_REQUEST");
    }
    return audited("PLAN_LIMITS_CHANGED", key, req, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"plan:" + key}, 0))`;
      const { limits } = await tx.subscriptionPlan.findUniqueOrThrow({ where: { key } });
      return tx.subscriptionPlan.update({ where: { key }, data: { limits: { ...limits, ...Object.fromEntries(changes) } } });
    });
  }));
  router.patch("/admin/subscriptions/features/:key", reply((req) => {
    const { key } = req.params;
    const { available } = req.body || {};
    if (!Object.hasOwn(catalog.features, key) || typeof available !== "boolean" ||
      (available && catalog.features[key][2] !== "operational")) throw accessError("INVALID_REQUEST");
    return audited("FEATURE_AVAILABILITY_CHANGED", key, req, (tx) => tx.platformFeature.update({ where: { key }, data: { available } }));
  }));
  router.put("/admin/subscriptions/users/:id/overrides/:key", reply((req) => {
    const { id: userId, key: featureKey } = req.params;
    const { allowed, expiresAt, reason } = req.body || {};
    const expiry = new Date(expiresAt);
    const now = Date.now();
    if (!Object.hasOwn(catalog.features, featureKey) || catalog.features[featureKey][2] !== "operational" ||
      typeof allowed !== "boolean" || !Number.isFinite(expiry.getTime()) || expiry <= now || expiry > now + 90 * 86400_000 ||
      typeof reason !== "string" || !reason.trim() || reason.length > 500) throw accessError("INVALID_REQUEST");
    const data = { allowed, expiresAt: expiry, reason: reason.trim() };
    return audited("FEATURE_OVERRIDE_CHANGED", userId, req, async (tx) => {
      const row = await tx.userFeatureOverride.upsert({
        where: { userId_featureKey: { userId, featureKey } }, create: { userId, featureKey, ...data }, update: data,
      });
      return { ...row, expiresAt: row.expiresAt.toISOString() };
    });
  }));

  return router;
}

module.exports = { createSubscriptionRouter };
