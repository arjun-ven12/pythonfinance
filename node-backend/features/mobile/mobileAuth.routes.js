const express = require("express");
const prisma = require("../../services/prisma");
const {
  loginUser,
  rotateRefreshToken,
  getClientContext,
} = require("../../services/authService");
const { authMiddleware } = require("../../middleware/authMiddleware");
const { loginRateLimiter } = require("../../middleware/authRateLimit");
const { nativeSession, digest, revokeFamily } = require("./mobileSession");
const router = express.Router();
const handle = (fn) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};
router.post(
  "/login",
  loginRateLimiter,
  handle(async (req, res) =>
    res.json(
      await nativeSession(
        await loginUser(req.body || {}, getClientContext(req)),
      ),
    ),
  ),
);
router.post(
  "/refresh",
  loginRateLimiter,
  handle(async (req, res) => {
    const result = await nativeSession(
      await rotateRefreshToken(req.body?.refreshToken, getClientContext(req)),
    );
    res.json(result);
  }),
);
router.post(
  "/logout",
  handle(async (req, res) => {
    const row = await prisma.refreshToken.findUnique({
      where: { tokenHash: digest(String(req.body?.refreshToken || "")) },
    });
    if (row) await revokeFamily(row.id, row.userId);
    res.status(204).end();
  }),
);
router.get(
  "/sessions",
  authMiddleware,
  handle(async (req, res) => {
    const sessions = await prisma.refreshToken.findMany({
      where: {
        userId: req.user.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        createdAt: true,
        lastUsedAt: true,
        userAgent: true,
        expiresAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.json({ sessions, currentSessionId: req.mobileAuth?.sessionId || null });
  }),
);
router.delete(
  "/sessions/:id",
  authMiddleware,
  handle(async (req, res) => {
    await revokeFamily(req.params.id, req.user.id);
    res.status(204).end();
  }),
);
module.exports = router;
