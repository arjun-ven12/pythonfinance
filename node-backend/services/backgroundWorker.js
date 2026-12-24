// Independent lanes keep slow research and recovery out of protective monitoring.
function createBackgroundWorker({ prisma, leaseService, processAlerts, processProtection, processAutomation,
  processExecution = async () => {}, processResearch = async () => {}, recoverMemoryWorker = async () => {},
  evaluateValidation, recoverSchedulers, recoverScanJobs, intervalMs = 30_000,
  protectionIntervalMs = 5_000, concurrency = 4, logger = console }) {
  const timers = new Map();
  const active = new Map();
  const status = {};
  let stopping = false;
  async function forUsers(work) {
    let cursor;
    while (!stopping) {
      const users = await prisma.run((db) => db.user.findMany({
        where: { verificationStatus: "VERIFIED" }, select: { id: true },
        orderBy: { id: "asc" }, take: 50, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }));
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), users.length) }, async () => {
        while (!stopping && index < users.length) {
          const user = users[index++];
          try { await work(user.id); }
          catch (error) { logger.error?.(`User background work failed: ${error.message}`); }
        }
      }));
      if (users.length < 50) break;
      cursor = users.at(-1).id;
    }
  }
  const lanes = {
    execution: () => forUsers(processExecution),
    protection: () => forUsers(processProtection),
    automation: () => forUsers((userId) => processAutomation({ userId })),
    alerts: () => leaseService.withLease("alert-delivery", () => processAlerts()),
    validation: () => forUsers((userId) => leaseService.withLease(`validation:${userId}`, () => evaluateValidation(userId, { limit: 25 }))),
    research: () => forUsers((userId) => leaseService.withLease(`research-monitor:${userId}`, () => processResearch(userId))),
    recovery: async () => {
      // A failed dependency must not suppress the other recovery operations.
      const results = await Promise.allSettled([recoverScanJobs, recoverSchedulers, recoverMemoryWorker].map((work) => Promise.resolve().then(work)));
      for (const result of results) if (result.status === "rejected") logger.error?.(`Background recovery failed: ${result.reason.message}`);
    },
  };
  function runLane(name) {
    if (stopping) return Promise.resolve();
    if (active.has(name)) return active.get(name);
    status[name] = { ...status[name], startedAt: new Date().toISOString(), running: true };
    const work = Promise.resolve().then(lanes[name]).catch((error) => {
      status[name].lastError = error.message;
      logger.error?.(`Background ${name} failed: ${error.message}`);
    }).finally(() => {
      status[name].running = false;
      status[name].completedAt = new Date().toISOString();
      active.delete(name);
    });
    active.set(name, work);
    return work;
  }
  function start() {
    if (timers.size) return;
    stopping = false;
    const intervals = { execution: 15_000, protection: protectionIntervalMs, automation: intervalMs, alerts: 5_000,
      validation: 15 * 60_000, research: 15 * 60_000, recovery: 60_000 };
    for (const [name, delay] of Object.entries(intervals)) {
      const timer = setInterval(() => { void runLane(name); }, delay);
      timer.unref?.(); timers.set(name, timer); void runLane(name);
    }
  }
  async function stop() {
    stopping = true;
    for (const timer of timers.values()) clearInterval(timer);
    timers.clear();
    await Promise.allSettled([...active.values()]);
  }
  return { start, stop, tick: () => Promise.all(Object.keys(lanes).map(runLane)), runLane,
    diagnostics: () => structuredClone(status) };
}
module.exports = { createBackgroundWorker };
