const crypto = require("node:crypto");

// A database lease prevents two backend instances from processing the same user.
// Each acquisition has its own token: an expired worker cannot release its successor.
function createRuntimeLeaseService({ prisma, ttlMs = 60_000, logger = console }) {
  async function acquire(key) {
    const owner = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + ttlMs);
    const rows = await prisma.run((db) => db.$queryRaw`
      INSERT INTO "RuntimeLease" ("key", "owner", "expiresAt") VALUES (${key}, ${owner}, ${expiresAt})
      ON CONFLICT ("key") DO UPDATE SET "owner" = EXCLUDED."owner", "expiresAt" = EXCLUDED."expiresAt"
      WHERE "RuntimeLease"."expiresAt" < NOW()
      RETURNING "owner"
    `);
    return rows.length ? { key, owner } : null;
  }
  async function renew(lease) {
    const rows = await prisma.run((db) => db.runtimeLease.updateMany({
      where: { key: lease.key, owner: lease.owner, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date(Date.now() + ttlMs) },
    }));
    if (rows.count !== 1) throw new Error("Runtime lease was lost.");
  }
  async function release(lease) {
    await prisma.run((db) => db.runtimeLease.deleteMany({ where: { key: lease.key, owner: lease.owner } }));
  }
  async function withLease(key, work) {
    const lease = await acquire(key);
    if (!lease) return { skipped: true, reason: "WORKER_ALREADY_ACTIVE" };
    let lost = null;
    const timer = setInterval(() => renew(lease).catch((error) => { lost = error; logger.error?.("Runtime lease renewal failed", error.message); }), Math.max(100, ttlMs / 3));
    timer.unref?.();
    const check = () => { if (lost) throw lost; };
    check.verify = async () => {
      check();
      const current = await prisma.run((db) => db.runtimeLease.findUnique({ where: { key: lease.key } }));
      if (!current || current.owner !== lease.owner || new Date(current.expiresAt).getTime() <= Date.now()) throw new Error("Runtime lease was lost.");
    };
    try { return await work(check); }
    finally { clearInterval(timer); await release(lease).catch((error) => logger.error?.("Runtime lease release failed", error.message)); }
  }
  return { acquire, renew, release, withLease };
}
module.exports = { createRuntimeLeaseService };
