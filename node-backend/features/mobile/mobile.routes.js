const express = require("express");
const prisma = require("../../services/prisma");
const router = express.Router();
const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};
router.use((req, res, next) =>
  req.mobileAuth
    ? next()
    : res.status(403).json({ error: "A native device session is required." }),
);
router.get(
  "/deliveries",
  handle(async (req, res) =>
    res.json({
      deliveries: await prisma.mobilePushDelivery.findMany({
        where: { device: { userId: req.user.id } },
        select: {
          id: true,
          category: true,
          status: true,
          attempts: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    }),
  ),
);
router.get(
  "/devices",
  handle(async (req, res) => {
    res.json({
      devices: await prisma.mobileDevice.findMany({
        where: { userId: req.user.id },
        select: {
          id: true,
          installationId: true,
          enabled: true,
          preferences: true,
          updatedAt: true,
        },
        take: 30,
      }),
      pushConfigured: process.env.EXPO_PUSH_ENABLED === "true",
    });
  }),
);
router.put(
  "/devices/:installationId",
  handle(async (req, res) => {
    const installationId = req.params.installationId;
    const { pushToken, enabled = true, preferences = {} } = req.body || {};
    if (
      !/^[a-zA-Z0-9_-]{16,100}$/.test(installationId) ||
      !/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/.test(
        pushToken || "",
      ) ||
      typeof enabled !== "boolean" ||
      !preferences ||
      typeof preferences !== "object" ||
      Array.isArray(preferences) ||
      Object.entries(preferences).some(
        ([key, value]) =>
          ![
            "TRADE",
            "APPROVAL",
            "RISK",
            "SYSTEM",
            "STRATEGY",
            "BROKER",
            "SCANNER",
            "PORTFOLIO",
            "ENGINE",
            "VALIDATION",
          ].includes(key) || typeof value !== "boolean",
      )
    )
      return res.status(400).json({ error: "Invalid device registration." });
    // A push address must not keep receiving updates for a previously signed-in account.
    await prisma.$transaction(async (tx) => {
      await tx.mobileDevice.deleteMany({
        where: { pushToken, userId: { not: req.user.id } },
      });
      await tx.mobileDevice.upsert({
        where: {
          userId_installationId: { userId: req.user.id, installationId },
        },
        create: {
          userId: req.user.id,
          installationId,
          sessionId: req.mobileAuth.sessionId,
          pushToken,
          enabled,
          preferences,
        },
        update: {
          sessionId: req.mobileAuth.sessionId,
          pushToken,
          enabled,
          preferences,
        },
      });
    });
    res.json({
      registered: true,
      pushConfigured: process.env.EXPO_PUSH_ENABLED === "true",
    });
  }),
);
router.delete(
  "/devices/:installationId",
  handle(async (req, res) => {
    await prisma.mobileDevice.deleteMany({
      where: { userId: req.user.id, installationId: req.params.installationId },
    });
    res.status(204).end();
  }),
);
module.exports = router;
