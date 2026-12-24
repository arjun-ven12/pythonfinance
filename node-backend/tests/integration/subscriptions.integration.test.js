const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const express = require("express");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const { PrismaClient } = require("@prisma/client");
const { createEntitlements } = require("../../features/subscriptions/entitlements");
const { createUsage } = require("../../features/subscriptions/usage");
const { createBilling } = require("../../features/subscriptions/billing");
const { createApiPolicy } = require("../../features/subscriptions/apiPolicy");
const { createSubscriptionRouter } = require("../../features/subscriptions/routes");
const { requireRole, requireVerifiedUser } = require("../../middleware/accessControl");
const { errorMiddleware } = require("../../middleware/errorMiddleware");
const { validateAnswers, recommend } = require("../../features/subscriptions/onboarding");
const { WebSocket } = require("ws");
const connection = process.env.INTEGRATION_DATABASE_URL;

test("onboarding recommendations express intent without assigning a subscription", () => {
  const beginner = validateAnswers({ experience: "beginner", objective: "learn", market: "sg", method: "presets", depth: "standard", preference: "free" });
  assert.equal(recommend(beginner).recommendedPlan, "free");
  assert.deepEqual(recommend(beginner).watchlist, ["D05.SI", "O39.SI", "U11.SI"]);
  assert.equal(recommend({ ...beginner, experience: "advanced", depth: "robustness" }).recommendedPlan, "pro");
  assert.throws(() => validateAnswers({ ...beginner, preference: "business" }), { code: "INVALID_REQUEST" });
});

test("PostgreSQL and HTTP enforce subscription access, quotas and provider-backed lifecycle", { skip: !connection }, async (t) => {
  process.env.DATABASE_URL = connection;
  const { authMiddleware, getJwtSecret } = require("../../middleware/authMiddleware");
  const { createScanJobService } = require("../../services/scanJobService");
  const db = new PrismaClient({ datasourceUrl: connection });
  db.run = (work) => work(db);
  const makeUser = (role = "LEVEL_1_USER") => db.user.create({
    data: { name: "Subscription fixture", email: `${randomUUID()}@example.invalid`, passwordHash: "DISABLED", verificationStatus: "VERIFIED", role },
  });
  const [free, owner] = await Promise.all([makeUser(), makeUser("LEVEL_3_OWNER_ADMIN")]);
  t.after(() => db.$disconnect());
  let now = new Date();
  const entitlements = createEntitlements({ prisma: db, clock: () => now });
  const usage = createUsage({ prisma: db, entitlements });
  let providerSnapshot;
  const env = {
    BILLING_PRO_MONTHLY_PRICE_ID: "pro-monthly-test", BILLING_PRO_ANNUAL_PRICE_ID: "pro-annual-test",
    BILLING_RETURN_URL: "https://app.example.invalid/subscription",
  };
  const billing = createBilling({ prisma: db, env, provider: {
    name: "fixture",
    checkout: async ({ userId, priceId }) => ({ url: `https://billing.example.invalid/checkout/${userId}/${priceId}` }),
    portal: async () => ({ url: "https://billing.example.invalid/portal" }),
    cancel: async () => {},
    reconcile: async () => providerSnapshot,
    verifyWebhook: async (bytes, headers) => {
      if (headers["x-test-signature"] !== "fixture-valid") throw new Error("Unverified");
      return JSON.parse(bytes.toString("utf8"));
    },
  } });
  const app = express();
  app.post("/api/billing/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    res.json(await billing.webhook(req.body, req.headers));
  });
  app.use(express.json(), cookieParser(), authMiddleware, requireVerifiedUser);
  app.use("/api", createSubscriptionRouter({ prisma: db, entitlements, billing, requireAdmin: requireRole("LEVEL_3_OWNER_ADMIN") }));
  app.use("/api", createApiPolicy(entitlements));
  app.get("/api/scan-results", (_req, res) => res.json([]));
  app.get("/api/strategy-deployment-allocation", (_req, res) => res.json({ access: true }));
  app.get("/api/strategy-active-set", (_req, res) => res.json({ access: true }));
  app.get("/api/validation", (_req, res) => res.json({ access: true }));
  app.post("/api/research/projects", (_req, res) => res.json({ access: true }));
  app.post("/api/execution/intents/:id/authorize", (_req, res) => res.json({ access: true }));
  app.post("/api/strategy-experiments/:id/run", usage.job("backtest.standard", async (_req, res) => {
    res.json({ completed: true });
  }));
  app.use(errorMiddleware);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const hub = require("../../features/marketData/services/marketDataHub.service")({
    authorize: (userId) => entitlements.assert(userId, "market.data"),
    marketDataService: {},
  });
  hub.attach(server);
  t.after(async () => {
    await hub.stop();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function request(path, user, { method = "GET", data, headers = {} } = {}) {
    const cookie = user ? { Cookie: `trading_access=${jwt.sign({ userId: user.id, tokenType: "access" }, getJwtSecret())}` } : {};
    const response = await fetch(base + path, { method, headers: { ...cookie,
      ...(data === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    return { status: response.status, body: await response.json() };
  }
  async function expectCode(path, user, status, code, options) {
    const response = await request(path, user, options);
    assert.equal(response.status, status);
    assert.equal(response.body.code, code);
  }

  // Existing work predates any subscription row and remains accessible on Free.
  const strategy = await db.strategyExperiment.create({ data: { userId: free.id, name: "Existing strategy" } });
  const foreign = await db.strategyExperiment.create({ data: { userId: owner.id, name: "Owned by another user" } });
  const profile = await request("/subscription/capabilities", free);
  assert.equal(profile.body.plan, "free");
  assert.equal(profile.body.usage.savedStrategies, 1);
  assert.equal(profile.body.features["strategy.studio"].allowed, true);
  assert.equal(profile.body.features["portfolio.multi_strategy"].upgradeRequired, true);
  await expectCode("/scan-results", null, 401, "AUTHENTICATION_REQUIRED");
  assert.equal((await request("/scan-results", free)).status, 200);
  const socketUrl = `ws://127.0.0.1:${server.address().port}/ws/market-data`;
  async function connect(token) {
    const socket = new WebSocket(socketUrl, { headers: token ? { Cookie: `trading_access=${token}` } : {} });
    try {
      const [bytes] = await once(socket, "message");
      return JSON.parse(bytes.toString());
    } finally {
      socket.close();
    }
  }
  assert.equal((await connect()).code, "AUTHENTICATION_REQUIRED");
  const token = jwt.sign({ userId: free.id, tokenType: "access" }, getJwtSecret(), { expiresIn: "5m" });
  assert.equal((await connect(token)).status, "connected");
  await db.userFeatureOverride.create({
    data: { userId: free.id, featureKey: "market.data", allowed: false, reason: "Fixture", expiresAt: new Date(+now + 30_000) },
  });
  assert.equal((await connect(token)).code, "INSUFFICIENT_PERMISSIONS");
  await expectCode("/STRATEGY-DEPLOYMENT-ALLOCATION/", free, 403, "SUBSCRIPTION_REQUIRED");
  await expectCode("/strategy-deployment-allocation", owner, 403, "SUBSCRIPTION_REQUIRED");
  await expectCode("/admin/subscriptions/users", free, 403, "INSUFFICIENT_PERMISSIONS");
  assert.equal((await request("/admin/subscriptions/users", owner)).status, 200);
  const posted = { method: "POST", data: {} };
  await expectCode("/research/projects", free, 403, "SUBSCRIPTION_REQUIRED", posted);
  await expectCode("/strategy-active-set", free, 403, "SUBSCRIPTION_REQUIRED");
  await expectCode("/validation?evaluate=true", free, 403, "SUBSCRIPTION_REQUIRED");
  await expectCode("/execution-settings", free, 503, "FEATURE_UNAVAILABLE", {
    method: "POST", data: { executionSettings: { execution_mode: "FULL_AUTOMATION" } },
  });
  await expectCode(`/strategy-experiments/${foreign.id}/run`, free, 404, "RESOURCE_OWNERSHIP_VIOLATION", posted);

  const created = await Promise.allSettled(Array.from({ length: 5 }, (_, i) =>
    usage.createOwned(free.id, "strategy.studio", "savedStrategies", "strategyExperiment", (tx) =>
      tx.strategyExperiment.create({ data: { userId: free.id, name: `Parallel strategy ${i}` } }))));
  assert.equal(created.filter((r) => r.status === "fulfilled").length, 4);
  assert.equal(created.find((r) => r.status === "rejected").reason.code, "USAGE_LIMIT_EXCEEDED");

  const concurrent = await Promise.allSettled(Array.from({ length: 4 }, () =>
    usage.reserve(free.id, "backtest.standard", "backtests")));
  assert.equal(concurrent.filter((r) => r.status === "fulfilled").length, 1);
  const first = concurrent.find((r) => r.status === "fulfilled").value;
  await usage.finish(first.id, false);
  assert.equal((await entitlements.capabilities(free.id)).usage.backtests, 0);
  const ownedRun = `/strategy-experiments/${strategy.id}/run`;
  const runOptions = { ...posted, headers: { "Idempotency-Key": "same-run" } };
  assert.equal((await request(ownedRun, free, runOptions)).status, 200);
  await expectCode(ownedRun, free, 409, "DUPLICATE_REQUEST", runOptions);
  assert.equal((await entitlements.capabilities(free.id)).usage.backtests, 1);

  const onboarding = { experience: "advanced", objective: "research", market: "us", method: "rules", depth: "robustness", preference: "pro" };
  assert.equal((await request("/onboarding", free, { method: "PUT", data: onboarding })).body.recommendations.recommendedPlan, "pro");
  assert.equal((await entitlements.capabilities(free.id)).plan, "free");
  const checkout = await request("/subscription/checkout", free, { method: "POST", data: { interval: "annual", planKey: "pro", userId: owner.id } });
  assert.ok(checkout.body.url.includes(free.id));
  assert.equal((await entitlements.capabilities(free.id)).plan, "free");

  const event = { id: randomUUID(), type: "subscription.updated", userId: free.id,
    customerId: randomUUID(), subscriptionId: randomUUID(), state: "TRIALING",
    priceId: env.BILLING_PRO_ANNUAL_PRICE_ID, interval: "annual", periodEnd: new Date(+now + 86_400_000),
    revision: "100", cancelAtEnd: false };
  const send = (data, verified = true) => request("/billing/webhook", null, {
    method: "POST", data, headers: { "x-test-signature": verified ? "fixture-valid" : "invalid" },
  });
  assert.equal((await send(event, false)).status, 400);
  const events = await Promise.all([send(event), send(event)]);
  assert.equal(events.filter(({ body }) => body.disposition === "APPLIED").length, 1);
  assert.equal(events.filter(({ body }) => body.duplicate).length, 1);
  assert.equal((await send({ ...event, id: randomUUID(), revision: "99", state: "EXPIRED" })).body.disposition, "STALE");
  assert.equal((await request("/strategy-deployment-allocation", free)).status, 200);
  assert.equal((await request("/research/projects", free, posted)).status, 200);
  assert.equal((await request("/scan-results", free)).status, 200);
  await expectCode("/admin/subscriptions/users", free, 403, "INSUFFICIENT_PERMISSIONS");
  await expectCode("/execution/intents/id/authorize", free, 503, "FEATURE_UNAVAILABLE", posted);

  // The queued job was accepted during a temporary grant. Runtime policy is
  // checked after that grant expires, before a Python process can be started.
  const overridePath = `/admin/subscriptions/users/${free.id}/overrides/trading.automation`;
  const flags = await db.platformFeature.findUniqueOrThrow({ where: { key: "trading.automation" } });
  await db.platformFeature.update({ where: { key: flags.key }, data: { available: true } });
  try {
    assert.equal((await request(overridePath, owner, {
      method: "PUT", data: { allowed: true, reason: "Worker test", expiresAt: new Date(+now + 60_000) },
    })).status, 200);
    await entitlements.assert(free.id, "trading.automation");
    let spawned = false;
    const worker = createScanJobService({
      prisma: db, authorize: (job) => entitlements.assert(job.userId, "trading.automation"),
      spawnImpl: () => { spawned = true; throw new Error("Unexpected spawn"); },
    });
    await send({ ...event, id: randomUUID(), revision: "101", state: "PAST_DUE" });
    now = new Date(+now + 120_000);
    const queued = await worker.startJob({ userId: free.id, type: "SCHEDULED", command: "unused" });
    let job;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      job = await worker.getJob(free.id, queued.id);
      if (job.status === "FAILED") break;
      await delay(20);
    }
    assert.equal(job.status, "FAILED");
    assert.equal(spawned, false);
  } finally {
    await db.platformFeature.update({ where: { key: flags.key }, data: { available: flags.available } });
  }

  providerSnapshot = { ...event, id: randomUUID(), revision: "102", state: "ACTIVE" };
  assert.equal((await request("/subscription/reconcile", free, posted)).body.disposition, "APPLIED");
  assert.equal((await entitlements.capabilities(free.id)).plan, "pro");
  assert.equal((await request("/subscription/cancel", free, posted)).body.pendingVerification, true);
  assert.equal((await entitlements.capabilities(free.id)).plan, "pro");
  now = new Date(+new Date(event.periodEnd) + 1);
  assert.equal((await entitlements.capabilities(free.id)).plan, "free");
  assert.equal((await entitlements.capabilities(free.id)).usage.savedStrategies, 5);
  const exported = await request("/account/research-export/strategies", free);
  assert.ok(exported.body.items.some(({ id }) => id === strategy.id));
  assert.ok(exported.body.items.every(({ id }) => id !== foreign.id));
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: free.id } })).role, "LEVEL_1_USER");
  await expectCode("/strategy-deployment-allocation", free, 403, "SUBSCRIPTION_REQUIRED");
  now = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  assert.equal((await entitlements.capabilities(free.id)).usage.backtests, 0);
});

test("additive SQL migration preserves legacy accounts and user-created rows", { skip: !connection }, async () => {
  const { readFile } = require("node:fs/promises");
  const db = new PrismaClient({ datasourceUrl: connection });
  const sql = await readFile(new URL("../../prisma/migrations/20261223000100_subscriptions/migration.sql", `file://${__filename}`), "utf8");
  const schema = "subscription_migration_" + randomUUID().replaceAll("-", "");
  const rollback = new Error("Discard isolated fixture");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRaw`CREATE TABLE "User" (id text PRIMARY KEY, email text NOT NULL UNIQUE)`;
      await tx.$executeRaw`CREATE TABLE "StrategyExperiment" (id text PRIMARY KEY, "userId" text REFERENCES "User"(id))`;
      await tx.$executeRaw`CREATE TABLE "ResearchProject" (id text PRIMARY KEY, "userId" text REFERENCES "User"(id))`;
      await tx.$executeRaw`CREATE TABLE "PortfolioState" (id text PRIMARY KEY, "userId" text REFERENCES "User"(id))`;
      await tx.$executeRaw`INSERT INTO "User" VALUES ('legacy', 'legacy@example.invalid')`;
      await tx.$executeRaw`INSERT INTO "StrategyExperiment" VALUES ('strategy', 'legacy')`;
      await tx.$executeRaw`INSERT INTO "ResearchProject" VALUES ('research', 'legacy')`;
      await tx.$executeRaw`INSERT INTO "PortfolioState" VALUES ('portfolio', 'legacy')`;
      for (const statement of sql.split(";").map((item) => item.trim()).filter(Boolean)) {
        await tx.$executeRawUnsafe(statement);
      }
      assert.deepEqual(await tx.$queryRaw`
        SELECT u.email, s.id strategy, r.id research, p.id portfolio
        FROM "User" u
        JOIN "StrategyExperiment" s ON s."userId" = u.id
        JOIN "ResearchProject" r ON r."userId" = u.id
        JOIN "PortfolioState" p ON p."userId" = u.id
      `, [{ email: "legacy@example.invalid", strategy: "strategy", research: "research", portfolio: "portfolio" }]);
      assert.deepEqual(await tx.$queryRaw`SELECT key FROM "SubscriptionPlan" ORDER BY key`, [{ key: "free" }, { key: "pro" }]);
      assert.deepEqual(await tx.$queryRaw`SELECT * FROM "UserSubscription" WHERE "userId" = 'legacy'`, []);
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
