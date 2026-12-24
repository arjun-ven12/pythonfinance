const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const connection = process.env.INTEGRATION_DATABASE_URL;

test("concurrent delivery workers claim one message and recover exhausted sends", { skip: !connection }, async () => {
  process.env.DATABASE_URL = connection;
  process.env.APP_ENCRYPTION_KEY_CURRENT = `test:${crypto.randomBytes(32).toString("base64")}`;
  const prisma = require("../../services/prisma");
  const { encryptSecret } = require("../../services/encryptionService");
  const { processDueDeliveries } = require("../../services/alertDeliveryService");
  const user = await prisma.user.create({ data: { name: "Alert fixture", email: `${crypto.randomUUID()}@example.invalid`, passwordHash: "LOGIN_DISABLED" } });
  const originalFetch = global.fetch;
  let sends = 0;
  global.fetch = async () => { sends += 1; return { ok: true }; };
  try {
    const channelId = crypto.randomUUID();
    const context = (field) => ({ scope: "notification_channel", userId: user.id, channel: "TELEGRAM", channelId, field });
    const channel = await prisma.notificationChannel.create({ data: { id: channelId, userId: user.id, channel: "TELEGRAM", enabled: true, verified: true,
      telegramBotToken: encryptSecret(crypto.randomUUID(), context("telegramBotToken")),
      telegramChatId: encryptSecret(crypto.randomUUID(), context("telegramChatId")) } });
    const alert = await prisma.alert.create({ data: { userId: user.id, symbol: "TEST", score: 80 } });
    const delivery = await prisma.alertDelivery.create({ data: { userId: user.id, alertId: alert.id, channelId: channel.id } });
    await Promise.all([processDueDeliveries(user.id), processDueDeliveries(user.id)]);
    assert.equal(sends, 1);
    assert.equal((await prisma.alertDelivery.findUnique({ where: { id: delivery.id } })).status, "SENT");
    const interrupted = await prisma.alertDelivery.create({ data: { userId: user.id, alertId: alert.id, channelId: channel.id, status: "SENDING", attempts: 3, lastAttemptAt: new Date(Date.now() - 600000) } });
    await processDueDeliveries(user.id);
    assert.equal((await prisma.alertDelivery.findUnique({ where: { id: interrupted.id } })).status, "FAILED");
    assert.equal(sends, 1);
  } finally { global.fetch = originalFetch; await prisma.user.delete({ where: { id: user.id } }); await prisma.$disconnect(); }
});
