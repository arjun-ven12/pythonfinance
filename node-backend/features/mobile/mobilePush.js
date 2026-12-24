const prisma = require("../../services/prisma");
const PUSH_URL = "https://exp.host/--/api/v2/push/send";
const RECEIPT_URL = "https://exp.host/--/api/v2/push/getReceipts";
function pushContent(category) {
  const target =
    category === "APPROVAL" || category === "RISK" ? "/automation" : "/alerts";
  return {
    title: "Quant’s Trade",
    body:
      category === "APPROVAL"
        ? "An approval is waiting for your review."
        : "A trading activity update needs your attention.",
    data: { path: target },
    sound: "default",
    channelId: "trading",
  };
}
async function queuePush(userId, alert, db = prisma) {
  if (process.env.EXPO_PUSH_ENABLED !== "true") return;
  const devices = await db.mobileDevice.findMany({
    where: { userId, enabled: true },
  });
  for (const device of devices) {
    if (device.preferences?.[alert.category] === false) continue;
    await db.mobilePushDelivery.upsert({
      where: { deviceId_alertId: { deviceId: device.id, alertId: alert.id } },
      update: {},
      create: {
        deviceId: device.id,
        alertId: alert.id,
        category: alert.category || "SYSTEM",
      },
    });
  }
}
async function processPushDeliveries({ authorize = async () => {} } = {}) {
  if (process.env.EXPO_PUSH_ENABLED !== "true") return;
  const headers = {
    "Content-Type": "application/json",
    ...(process.env.EXPO_ACCESS_TOKEN
      ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` }
      : {}),
  };
  const waiting = await prisma.mobilePushDelivery.findMany({
    where: {
      status: "TICKETED",
      ticketId: { not: null },
      nextAttemptAt: { lte: new Date() },
    },
    take: 100,
  });
  if (waiting.length) {
    const response = await fetch(RECEIPT_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ ids: waiting.map((r) => r.ticketId) }),
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const { data = {} } = await response.json();
      for (const delivery of waiting) {
        const receipt = data[delivery.ticketId];
        if (!receipt) {
          await prisma.mobilePushDelivery.update({
            where: { id: delivery.id },
            data: {
              status:
                Date.now() - delivery.createdAt.getTime() > 86400000
                  ? "RECEIPT_UNAVAILABLE"
                  : "TICKETED",
              nextAttemptAt: new Date(Date.now() + 15 * 60000),
            },
          });
          continue;
        }
        await prisma.mobilePushDelivery.update({
          where: { id: delivery.id },
          data: {
            status: receipt.status === "ok" ? "ACCEPTED_BY_PROVIDER" : "FAILED",
          },
        });
        if (receipt.details?.error === "DeviceNotRegistered")
          await prisma.mobileDevice.update({
            where: { id: delivery.deviceId },
            data: { enabled: false },
          });
      }
    }
  }
  await prisma.mobilePushDelivery.updateMany({
    where: { status: "SENDING", nextAttemptAt: { lt: new Date() } },
    data: { status: "UNKNOWN" },
  });
  const pending = await prisma.mobilePushDelivery.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: new Date() } },
    include: { device: true },
    take: 50,
  });
  for (const delivery of pending) {
    try { await authorize(delivery.device.userId); }
    catch (error) {
      if (!error.statusCode) throw error;
      await prisma.mobilePushDelivery.updateMany({
        where: { id: delivery.id, status: "PENDING" }, data: { status: "SUPPRESSED" },
      });
      continue;
    }
    const session = await prisma.refreshToken.findFirst({
      where: {
        id: delivery.device.sessionId,
        userId: delivery.device.userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        user: { verificationStatus: "VERIFIED" },
      },
    });
    if (
      !session ||
      !delivery.device.enabled ||
      delivery.device.preferences?.[delivery.category] === false
    ) {
      await prisma.mobilePushDelivery.update({
        where: { id: delivery.id },
        data: { status: "SUPPRESSED" },
      });
      continue;
    }
    const claim = await prisma.mobilePushDelivery.updateMany({
      where: { id: delivery.id, status: "PENDING" },
      data: {
        status: "SENDING",
        attempts: { increment: 1 },
        nextAttemptAt: new Date(Date.now() + 60000),
      },
    });
    if (!claim.count) continue;
    try {
      const response = await fetch(PUSH_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          to: delivery.device.pushToken,
          ...pushContent(delivery.category),
        }),
        signal: AbortSignal.timeout(10000),
      });
      const payload = await response.json();
      const ticket = payload.data;
      if (
        (response.status === 429 || response.status >= 500) &&
        delivery.attempts < 4
      ) {
        await prisma.mobilePushDelivery.update({
          where: { id: delivery.id },
          data: {
            status: "PENDING",
            nextAttemptAt: new Date(
              Date.now() + 30000 * 2 ** delivery.attempts,
            ),
          },
        });
        continue;
      }
      await prisma.mobilePushDelivery.update({
        where: { id: delivery.id },
        data: {
          status:
            response.ok && ticket?.status === "ok" ? "TICKETED" : "FAILED",
          ticketId: ticket?.id || null,
          nextAttemptAt: new Date(Date.now() + 15 * 60000),
        },
      });
      if (ticket?.details?.error === "DeviceNotRegistered")
        await prisma.mobileDevice.update({
          where: { id: delivery.deviceId },
          data: { enabled: false },
        });
    } catch {
      // No blind retries after an uncertain external send; prevent duplicate alerts.
      await prisma.mobilePushDelivery.update({
        where: { id: delivery.id },
        data: { status: "UNKNOWN" },
      });
    }
  }
}
module.exports = { queuePush, processPushDeliveries, pushContent };
