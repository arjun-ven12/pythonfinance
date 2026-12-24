const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const { once } = require("node:events");
const connection = process.env.INTEGRATION_DATABASE_URL;
async function fixture(work) {
  process.env.DATABASE_URL = connection;
  const db = require("../../services/prisma");
  const {
    createCsrfProtectionMiddleware,
  } = require("../../middleware/csrfMiddleware");
  const { authMiddleware } = require("../../middleware/authMiddleware");
  const { requireVerifiedUser } = require("../../middleware/accessControl");
  const password = "Test_Android_Only42!";
  const user = await db.user.create({
    data: {
      email: `${crypto.randomUUID()}@example.invalid`,
      name: "Native test",
      passwordHash: await bcrypt.hash(password, 4),
      verificationStatus: "VERIFIED",
      role: "LEVEL_1_USER",
    },
  });
  const app = express();
  app.use(express.json());
  app.use(createCsrfProtectionMiddleware());
  app.use(
    "/api/auth/mobile",
    require("../../features/mobile/mobileAuth.routes"),
  );
  app.use("/api", authMiddleware, requireVerifiedUser);
  app.use("/api/mobile", require("../../features/mobile/mobile.routes"));
  app.get("/api/private", (req, res) => res.json({ userId: req.user.id }));
  app.post("/api/mutation", (req, res) => res.json({ userId: req.user.id }));
  app.post("/api/owner", (req, res) =>
    req.user.role === "LEVEL_3_OWNER_ADMIN"
      ? res.json({ ok: true })
      : res.status(403).json({ error: "Owner required" }),
  );
  app.use((e, _req, res, _next) =>
    res.status(e.statusCode || 500).json({ error: e.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (
    path,
    body,
    token,
    method = body === undefined ? "GET" : "POST",
  ) =>
    fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const login = async () => {
    const r = await request("/api/auth/mobile/login", {
      email: user.email,
      password,
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null);
    return r.json();
  };
  try {
    await work({ db, user, request, login });
  } finally {
    await new Promise((r) => server.close(r));
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
}
const nativeTest = (name, work) =>
  test(name, { skip: !connection }, () => fixture(work));
nativeTest(
  "native bearer session preserves role enforcement and immediate revocation",
  async ({ login, request }) => {
    const s = await login();
    assert.ok(s.refreshToken);
    assert.equal(
      (await request("/api/private", undefined, s.accessToken)).status,
      200,
    );
    assert.equal(
      (await request("/api/mutation", {}, s.accessToken)).status,
      200,
    );
    assert.equal((await request("/api/owner", {}, s.accessToken)).status, 403);
    assert.equal((await request("/api/mutation", {})).status, 403);
    assert.equal((await request("/api/mutation", {}, "forged")).status, 401);
    await request("/api/auth/mobile/logout", { refreshToken: s.refreshToken });
    assert.equal(
      (await request("/api/private", undefined, s.accessToken)).status,
      401,
    );
  },
);
nativeTest(
  "native refresh rotation has one winner; old access is revoked",
  async ({ login, request }) => {
    const s = await login();
    const responses = await Promise.all([
      request("/api/auth/mobile/refresh", { refreshToken: s.refreshToken }),
      request("/api/auth/mobile/refresh", { refreshToken: s.refreshToken }),
    ]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 401]);
    const next = await responses.find((r) => r.status === 200).json();
    assert.equal(
      (await request("/api/private", undefined, s.accessToken)).status,
      401,
    );
    assert.equal(
      (await request("/api/private", undefined, next.accessToken)).status,
      200,
    );
  },
);
nativeTest(
  "device session management scopes records and never returns push addresses or refresh hashes",
  async ({ login, request, db, user }) => {
    const s = await login(),
      id = crypto.randomUUID();
    assert.equal(
      (
        await request(
          `/api/mobile/devices/${id}`,
          {
            pushToken: `ExpoPushToken[${crypto.randomUUID().replaceAll("-", "")}]`,
            preferences: { TRADE: false },
          },
          s.accessToken,
          "PUT",
        )
      ).status,
      200,
    );
    const listed = await (
      await request("/api/mobile/devices", undefined, s.accessToken)
    ).json();
    assert.equal(listed.devices.length, 1);
    assert.equal(listed.devices[0].pushToken, undefined);
    const sessions = await (
      await request("/api/auth/mobile/sessions", undefined, s.accessToken)
    ).json();
    assert.equal(sessions.currentSessionId, s.sessionId);
    assert.ok(sessions.sessions.every((x) => !x.tokenHash));
    await request(
      `/api/auth/mobile/sessions/${crypto.randomUUID()}`,
      undefined,
      s.accessToken,
      "DELETE",
    );
    assert.equal(
      (await request("/api/private", undefined, s.accessToken)).status,
      200,
    );
    await request(
      `/api/auth/mobile/sessions/${s.sessionId}`,
      undefined,
      s.accessToken,
      "DELETE",
    );
    assert.equal(
      (await request("/api/private", undefined, s.accessToken)).status,
      401,
    );
    assert.equal(
      await db.mobileDevice.count({ where: { userId: user.id } }),
      1,
    );
  },
);
nativeTest(
  "native WebSocket authenticates headers, sequences frames and rejects revoked sessions",
  async ({ login, db, user }) => {
    const s = await login();
    const http = require("node:http"),
      { WebSocket } = require("ws");
    const hub =
      require("../../features/marketData/services/marketDataHub.service")({
        marketDataService: {
          getQuote: async (_u, symbol) => ({
            symbol,
            quote: { last: 100 },
            lastUpdated: new Date().toISOString(),
          }),
          getQuotes: async () => [],
        },
      });
    const server = http.createServer();
    hub.attach(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const connect = (token) =>
      new WebSocket(`ws://127.0.0.1:${server.address().port}/ws/market-data`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    try {
      const ws = connect(s.accessToken);
      const [raw] = await once(ws, "message");
      const frame = JSON.parse(raw.toString());
      assert.equal(frame.channel, "connection");
      assert.equal(frame.sequence, 1);
      ws.close();
      await once(ws, "close");
      await db.refreshToken.updateMany({
        where: { id: s.sessionId, userId: user.id },
        data: { revokedAt: new Date() },
      });
      const rejected = connect(s.accessToken);
      const [code] = await once(rejected, "close");
      assert.equal(code, 4401);
    } finally {
      await hub.stop();
      await new Promise((r) => server.close(r));
    }
  },
);
nativeTest(
  "push outbox deduplicates and suppresses disabled categories and revoked devices",
  async ({ db, user, login }) => {
    const prior = process.env.EXPO_PUSH_ENABLED;
    process.env.EXPO_PUSH_ENABLED = "true";
    const push = require("../../features/mobile/mobilePush");
    try {
      const s = await login();
      const device = await db.mobileDevice.create({
        data: {
          userId: user.id,
          installationId: crypto.randomUUID(),
          sessionId: s.sessionId,
          pushToken: `ExpoPushToken[${crypto.randomUUID()}]`,
          preferences: { TRADE: false },
        },
      });
      await push.queuePush(user.id, { id: "trade", category: "TRADE" });
      assert.equal(
        await db.mobilePushDelivery.count({ where: { deviceId: device.id } }),
        0,
      );
      await push.queuePush(user.id, { id: "risk", category: "RISK" });
      await push.queuePush(user.id, { id: "risk", category: "RISK" });
      assert.equal(
        await db.mobilePushDelivery.count({ where: { deviceId: device.id } }),
        1,
      );
      await db.refreshToken.update({
        where: { id: s.sessionId },
        data: { revokedAt: new Date() },
      });
      await push.processPushDeliveries();
      assert.equal(
        (
          await db.mobilePushDelivery.findFirst({
            where: { deviceId: device.id },
          })
        ).status,
        "SUPPRESSED",
      );
      assert.equal(push.pushContent("RISK").data.path, "/automation");
      assert.ok(!JSON.stringify(push.pushContent("RISK")).includes(user.email));
    } finally {
      if (prior === undefined) delete process.env.EXPO_PUSH_ENABLED;
      else process.env.EXPO_PUSH_ENABLED = prior;
    }
  },
);
nativeTest(
  "logout with a rotated credential revokes its current native session family",
  async ({ login, request }) => {
    const old = await login();
    const next = await (
      await request("/api/auth/mobile/refresh", {
        refreshToken: old.refreshToken,
      })
    ).json();
    assert.equal(
      (await request("/api/private", undefined, next.accessToken)).status,
      200,
    );
    await request("/api/auth/mobile/logout", {
      refreshToken: old.refreshToken,
    });
    assert.equal(
      (await request("/api/private", undefined, next.accessToken)).status,
      401,
    );
  },
);
nativeTest(
  "push delivery handles receipts, invalid devices and uncertain transport without blind duplicates",
  async ({ db, user, login }) => {
    const prior = process.env.EXPO_PUSH_ENABLED;
    process.env.EXPO_PUSH_ENABLED = "true";
    const originalFetch = global.fetch;
    const push = require("../../features/mobile/mobilePush");
    try {
      const s = await login();
      const device = await db.mobileDevice.create({
        data: {
          userId: user.id,
          installationId: crypto.randomUUID(),
          sessionId: s.sessionId,
          pushToken: `ExpoPushToken[${crypto.randomUUID()}]`,
        },
      });
      await push.queuePush(user.id, { id: "push-receipt", category: "RISK" });
      let calls = 0;
      global.fetch = async () => {
        calls++;
        return new Response(
          JSON.stringify({ data: { status: "ok", id: "ticket-test" } }),
          { status: 200 },
        );
      };
      await push.processPushDeliveries();
      let row = await db.mobilePushDelivery.findFirst({
        where: { deviceId: device.id },
      });
      assert.equal(row.status, "TICKETED");
      await db.mobilePushDelivery.update({
        where: { id: row.id },
        data: { nextAttemptAt: new Date(0) },
      });
      global.fetch = async () =>
        new Response(
          JSON.stringify({
            data: {
              "ticket-test": {
                status: "error",
                details: { error: "DeviceNotRegistered" },
              },
            },
          }),
          { status: 200 },
        );
      await push.processPushDeliveries();
      assert.equal(
        (await db.mobileDevice.findUnique({ where: { id: device.id } }))
          .enabled,
        false,
      );
      await db.mobileDevice.update({
        where: { id: device.id },
        data: { enabled: true },
      });
      await push.queuePush(user.id, { id: "uncertain", category: "RISK" });
      global.fetch = async () => {
        calls++;
        throw Error("Transport lost after send");
      };
      await push.processPushDeliveries();
      row = await db.mobilePushDelivery.findFirst({
        where: { deviceId: device.id, alertId: "uncertain" },
      });
      assert.equal(row.status, "UNKNOWN");
      const before = calls;
      await push.processPushDeliveries();
      assert.equal(calls, before);
    } finally {
      global.fetch = originalFetch;
      if (prior === undefined) delete process.env.EXPO_PUSH_ENABLED;
      else process.env.EXPO_PUSH_ENABLED = prior;
    }
  },
);
