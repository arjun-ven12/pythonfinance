const jwt = require("jsonwebtoken");
const crypto = require("node:crypto");
const prisma = require("../../services/prisma");
function secret() {
  if (!process.env.JWT_SECRET) throw Error("JWT_SECRET is required.");
  return process.env.JWT_SECRET;
}
function digest(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
async function nativeSession(session) {
  const record = await prisma.refreshToken.findUnique({
    where: { tokenHash: digest(session.refreshToken) },
  });
  if (!record || record.revokedAt)
    throw Error("Native session could not be issued.");
  return {
    user: session.user,
    refreshToken: session.refreshToken,
    sessionId: record.id,
    expiresIn: 900,
    accessToken: jwt.sign(
      { userId: session.user.id, sid: record.id, tokenType: "mobile_access" },
      secret(),
      { audience: "quant-android", expiresIn: 900 },
    ),
  };
}
async function verifyMobileToken(token) {
  const claims = jwt.verify(token, secret(), {
    audience: "quant-android",
    algorithms: ["HS256"],
  });
  if (claims.tokenType !== "mobile_access" || !claims.sid)
    throw Error("Invalid native session.");
  const session = await prisma.refreshToken.findUnique({
    where: { id: claims.sid },
    include: { user: { include: { pageAccessEntries: true } } },
  });
  if (
    !session ||
    session.userId !== claims.userId ||
    session.revokedAt ||
    session.expiresAt <= new Date()
  )
    throw Error("Native session revoked or expired.");
  return {
    user: session.user,
    sessionId: session.id,
    expiresAt: Number(claims.exp) * 1000,
  };
}
function bearer(req) {
  const value = req.headers?.authorization;
  return typeof value === "string" && value.startsWith("Bearer ")
    ? value.slice(7)
    : null;
}
async function revokeFamily(sessionId, userId) {
  await prisma.$transaction(async (tx) => {
    let id = sessionId;
    const seen = new Set();
    while (id) {
      if (seen.has(id) || seen.size >= 1000)
        throw Error("Session revocation chain requires operator review.");
      seen.add(id);
      await tx.$queryRaw`SELECT id FROM "RefreshToken" WHERE id = ${id} AND "userId" = ${userId} FOR UPDATE`;
      const current = await tx.refreshToken.findFirst({
        where: { id, userId },
      });
      if (!current) break;
      await tx.refreshToken.updateMany({
        where: { id, userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      id = current.replacedByTokenId;
    }
  });
}
module.exports = {
  nativeSession,
  verifyMobileToken,
  bearer,
  digest,
  revokeFamily,
};
