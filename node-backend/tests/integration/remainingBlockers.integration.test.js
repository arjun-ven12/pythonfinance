const test = require('node:test');
const assert = require('node:assert/strict');
function regression(name, work, options = {}) {
  test(name, { skip: !process.env.INTEGRATION_DATABASE_URL }, async () => {
    process.env.DATABASE_URL = process.env.INTEGRATION_DATABASE_URL;
    const db = require('../../services/prisma');
    const { harness } = require('../helpers/liveHarness.cjs');
    let h;
    try { h = await harness(db, options); await work(h, db); }
    finally { if (h) await h.cleanup(); await db.$disconnect(); }
  });
}
const marketExits = h => h.broker.writes.filter(o => o.action === 'place_order' && o.orderType === 'MARKET' && !h.baselineExitIds?.has(o.clientOrderId));
const activeStops = h => h.broker.state.orders.filter(o => o.order_type === 'STOP' && o.order_status === 'SUBMITTED');
async function protectedEntry(h, quantity = 2) {
  const i = await h.proposal({ quantity });
  await h.ctl.dispatch(h.user.id, i.id, { authorizedByHuman: true });
  await h.lifecycle.tickUser(h.user.id); await h.lifecycle.tickUser(h.user.id); return i;
}
async function pauseResolver(h, call, work, during) {
  let count = 0; let release;
  const reached = new Promise(resolve => {
    h.controllerOptions.getAdapter = async () => {
      if (++count === call) { resolve(); await new Promise(r => { release = r; }); }
      return h.broker;
    };
  });
  const working = Promise.allSettled([work(h.restart())]);
  await reached; await during(); release(); return (await working)[0];
}
regression('A1: entry validation expiring during final broker resolution is definitely unsent', async (h, db) => {
  const i = await h.proposal();
  const outcome = await pauseResolver(h, 3, fresh => fresh.ctl.dispatch(h.user.id, i.id), async () => {
    h.advance(60001); h.broker.flags.closed = true; h.broker.flags.stale = true; h.broker.flags.halted = true;
  });
  assert.equal(h.broker.writes.length, 0); assert.equal(outcome.status, 'rejected');
  assert.equal((await db.executionIntent.findUnique({ where: { id: i.id } })).state, 'CANCELLED');
  await h.restart().lifecycle.tickUser(h.user.id); assert.equal(h.broker.writes.length, 0);
});
regression('A1: recovered exit expiring during final resolution restores stop without market submission', async (h, db) => {
  const i = await protectedEntry(h); h.broker.setPrice(121); await h.lifecycle.tickUser(h.user.id);
  const c = await h.ctl.control(h.user.id);
  const exit = await db.executionIntent.create({ data: { userId: h.user.id, idempotencyKey: `${i.id}:EXIT:0`, mode: c.mode, accountId: c.accountId,
    symbol: 'TEST', side: 'SELL', quantity: 2, orderType: 'MARKET', strategyVersionId: 'strategy', stopPrice: 95, parentIntentId: i.id, purpose: 'EXIT', request: { market: 'US' } } });
  await pauseResolver(h, 4, fresh => fresh.lifecycle.tickUser(h.user.id), async () => {
    h.advance(60001); h.broker.flags.closed = true; h.broker.flags.stale = true; h.broker.flags.halted = true;
  });
  assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 1);
  assert.equal((await db.executionIntent.findUnique({ where: { id: exit.id } })).state, 'CANCELLED');
  assert.equal((await h.ctl.control(h.user.id)).status, 'SUSPENDED');
  await h.restart().lifecycle.tickUser(h.user.id); assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 1);
});
async function lateFillLots(h, lot = 1, reduce = true) {
  const old = await h.proposal({ quantity: 2 * lot }); h.broker.flags.partial = lot; await h.ctl.dispatch(h.user.id, old.id, { authorizedByHuman: true });
  await h.lifecycle.tickUser(h.user.id); h.broker.fill(activeStops(h)[0], lot); await h.lifecycle.tickUser(h.user.id); await h.lifecycle.tickUser(h.user.id);
  h.broker.flags.partial = 0; const current = await protectedEntry(h, 2 * lot);
  h.broker.fill(h.broker.state.orders.find(o => o.remark === old.id), lot); await h.lifecycle.tickUser(h.user.id); await h.lifecycle.tickUser(h.user.id);
  if (reduce) await h.ctl.queueExit(h.user.id, current.id, { quantity: lot });
  for (let n = 0; n < 5; n++) { h.advance(30001); await h.lifecycle.tickUser(h.user.id); }
  assert.equal(h.broker.state.positions[0].quantity, (reduce ? 2 : 3) * lot); assert.equal(activeStops(h).length, 2);
  h.baselineExitIds = new Set(h.broker.writes.filter(o => o.action === "place_order" && o.orderType === "MARKET").map(o => o.clientOrderId));
  return [old, current];
}
regression('A2: SELL allocates exactly across recovered same-symbol lots and survives concurrent dispatch/restart', async (h, db) => {
  const parents = await lateFillLots(h); const sell = await h.proposal({ side: 'SELL', quantity: 2 });
  const results = await Promise.allSettled([h.ctl.dispatch(h.user.id, sell.id), h.ctl.dispatch(h.user.id, sell.id)]);
  assert.ok(results.some(r => r.status === 'fulfilled'));
  const saved = await db.executionIntent.findUnique({ where: { id: sell.id } });
  assert.equal(saved.state, 'DELEGATED'); assert.equal(saved.request.exitAllocations.length, 2);
  assert.deepEqual(saved.request.exitAllocations.map(a => a.quantity), [1, 1]);
  const { lifecycle } = h.restart(); const baseline = marketExits(h).length;
  for (let n = 0; n < 5; n++) { h.advance(1000); await lifecycle.tickUser(h.user.id); }
  assert.equal(marketExits(h).length - baseline, 2); assert.equal(h.broker.state.positions[0].quantity, 0);
  assert.equal((await db.approvalRequest.findUnique({ where: { id: sell.approvalId } })).status, 'EXECUTED');
  assert.equal((await db.executionIntent.findUnique({ where: { id: sell.id } })).state, 'COMPLETED');
  for (const p of parents) assert.equal((await db.executionIntent.findUnique({ where: { id: p.id } })).protectionState, 'CLOSED');
});
regression('A1: dispatch deadline expires even if a delayed resolver returns apparently fresh services', async (h, db) => {
  const i = await h.proposal();
  await pauseResolver(h, 3, fresh => fresh.ctl.dispatch(h.user.id, i.id), async () => h.advance(5001));
  assert.equal(h.broker.writes.length, 0);
  assert.equal((await db.executionIntent.findUnique({ where: { id: i.id } })).state, 'CANCELLED');
});
regression('A1: session closing inside deadline still blocks entry dispatch', async h => {
  const i = await h.proposal();
  await pauseResolver(h, 3, fresh => fresh.ctl.dispatch(h.user.id, i.id), async () => { h.broker.flags.closed = true; });
  assert.equal(h.broker.writes.length, 0);
});
regression('A1: bridge-confirmed unsent expiry restores an exit stop', async (h, db) => {
  const entry = await protectedEntry(h); await h.ctl.queueExit(h.user.id, entry.id, { quantity: 1 });
  await h.lifecycle.tickUser(h.user.id);
  const original = h.broker.dispatchLive;
  h.broker.dispatchLive = async (...args) => {
    if (args[2].orderType === 'MARKET') { const error = new Error('SDK setup exceeded signed deadline'); error.definitelyUnsent = true; throw error; }
    return original(...args);
  };
  await h.lifecycle.tickUser(h.user.id);
  assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 1);
  assert.equal(h.broker.state.positions[0].quantity, 2);
  const exit = await db.executionIntent.findFirst({ where: { userId: h.user.id, purpose: 'EXIT' } });
  assert.equal(exit.state, 'CANCELLED');
});
regression('A2: supervised aggregate quantity needs explicit authorization and is never silently reduced', async (h, db) => {
  await lateFillLots(h, 1, false);
  const sell = await h.proposal({ side: 'SELL', quantity: 2 });
  await assert.rejects(h.ctl.dispatch(h.user.id, sell.id), e => e.code === 'HUMAN_AUTHORIZATION_REQUIRED');
  await h.ctl.dispatch(h.user.id, sell.id, { authorizedByHuman: true });
  const delegated = await db.executionIntent.findUnique({ where: { id: sell.id } });
  assert.equal(delegated.request.exitAllocations.reduce((s, a) => s + a.quantity, 0), 2);
  for (let n = 0; n < 6; n++) { h.advance(1000); await h.lifecycle.tickUser(h.user.id); }
  assert.equal(h.broker.state.positions[0].quantity, 1); assert.equal(activeStops(h).length, 1); assert.equal(activeStops(h)[0].qty, 1);
  assert.equal(marketExits(h).reduce((s, e) => s + e.quantity, 0), 2);
  assert.equal((await db.approvalRequest.findUnique({ where: { id: sell.approvalId } })).status, 'EXECUTED');
}, { mode: 'LIVE_SUPERVISED' });
regression('A2: timeout after first allocated fill reconciles without duplicate exit after restart', async (h, db) => {
  await lateFillLots(h);
  const sell = await h.proposal({ side: 'SELL', quantity: 2 }); await h.ctl.dispatch(h.user.id, sell.id);
  await h.lifecycle.tickUser(h.user.id); h.broker.flags.timeout = true;
  await h.lifecycle.tickUser(h.user.id);
  const { lifecycle } = h.restart();
  for (let n = 0; n < 6; n++) { h.advance(1000); await lifecycle.tickUser(h.user.id); }
  assert.equal(marketExits(h).length, 2); assert.equal(new Set(marketExits(h).map(e => e.clientOrderId)).size, 2);
  assert.equal(h.broker.state.positions[0].quantity, 0);
  assert.equal((await db.approvalRequest.findUnique({ where: { id: sell.approvalId } })).status, 'EXECUTED');
});
regression('A2: partial allocated exit cancellation restores remaining stop and leaves approval incomplete', async (h, db) => {
  await lateFillLots(h, 2);
  const sell = await h.proposal({ side: 'SELL', quantity: 4 }); await h.ctl.dispatch(h.user.id, sell.id);
  await h.lifecycle.tickUser(h.user.id); h.broker.flags.partial = 1;
  await h.lifecycle.tickUser(h.user.id); h.advance(16000); await h.lifecycle.tickUser(h.user.id);
  h.broker.flags.partial = 0;
  for (let n = 0; n < 5; n++) { h.advance(1000); await h.restart().lifecycle.tickUser(h.user.id); }
  assert.equal(h.broker.state.positions[0].quantity, 2);
  assert.equal(marketExits(h).length, 2);
  assert.equal(activeStops(h).reduce((s, o) => s + o.qty - o.dealt_qty, 0), 2);
  assert.equal((await db.approvalRequest.findUnique({ where: { id: sell.approvalId } })).status, 'PENDING');
  const decision = await db.executionIntent.findUnique({ where: { id: sell.id } });
  assert.equal(decision.state, 'EXIT_INCOMPLETE'); assert.equal(decision.request.executedQuantity, 2);
});
regression('A2: conflicting allocation leaves other lots protected and unqueued', async (h, db) => {
  const [first, second] = await lateFillLots(h);
  // Simulates another lifecycle reduction already owning the second lot.
  await h.ctl.queueExit(h.user.id, second.id, { quantity: 1 });
  const sell = await h.proposal({ side: 'SELL', quantity: 2 });
  await assert.rejects(h.ctl.dispatch(h.user.id, sell.id), e => e.code === 'DUPLICATE_ORDER');
  assert.equal((await db.executionIntent.findUnique({ where: { id: first.id } })).request.strategyExitRequested, undefined);
  assert.equal((await db.executionIntent.findUnique({ where: { id: sell.id } })).state, 'PREPARED');
  assert.equal(activeStops(h).length, 2); assert.equal(marketExits(h).length, 0);
});
regression('A2: disconnect after allocation preserves durable plan for broker reconciliation', async (h, db) => {
  await lateFillLots(h);
  const sell = await h.proposal({ side: 'SELL', quantity: 2 }); await h.ctl.dispatch(h.user.id, sell.id);
  h.broker.flags.disconnected = true; await h.restart().lifecycle.tickUser(h.user.id);
  assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 2);
  h.broker.flags.disconnected = false;
  for (let n = 0; n < 6; n++) { h.advance(1000); await h.restart().lifecycle.tickUser(h.user.id); }
  assert.equal(marketExits(h).length, 2); assert.equal(h.broker.state.positions[0].quantity, 0);
  assert.equal((await db.executionIntent.findUnique({ where: { id: sell.id } })).state, 'COMPLETED');
});
regression('A2: rejected allocated exit never completes approval or retries automatically', async (h, db) => {
  await lateFillLots(h);
  const sell = await h.proposal({ side: 'SELL', quantity: 2 }); await h.ctl.dispatch(h.user.id, sell.id);
  await h.lifecycle.tickUser(h.user.id); h.broker.flags.reject = true;
  await h.lifecycle.tickUser(h.user.id); h.broker.flags.reject = false;
  for (let n = 0; n < 6; n++) { h.advance(1000); await h.restart().lifecycle.tickUser(h.user.id); }
  assert.equal(marketExits(h).length, 2); assert.equal(h.broker.state.positions[0].quantity, 1);
  assert.equal(activeStops(h).length, 1); assert.equal(activeStops(h)[0].qty, 1);
  assert.equal((await db.approvalRequest.findUnique({ where: { id: sell.approvalId } })).status, 'PENDING');
  assert.equal((await db.executionIntent.findUnique({ where: { id: sell.id } })).state, 'EXIT_INCOMPLETE');
});
regression('A2: database failure midway through allocation rolls back decision and every parent queue', async (h, db) => {
  const parents = await lateFillLots(h); const sell = await h.proposal({ side: 'SELL', quantity: 2 });
  let updates = 0;
  const injected = db.$extends({ query: { executionIntent: { async update({ args, query }) {
    if (args.data.request?.exitDecisionId === sell.id && ++updates === 2) throw Error('Injected allocation database failure');
    return query(args);
  } } } });
  h.controllerOptions.prisma = { run: operation => operation(injected) };
  await assert.rejects(h.restart().ctl.dispatch(h.user.id, sell.id), /Injected allocation database failure/);
  assert.equal(updates, 2);
  assert.equal((await db.executionIntent.findUnique({ where: { id: sell.id } })).state, 'PREPARED');
  for (const parent of parents) assert.notEqual((await db.executionIntent.findUnique({ where: { id: parent.id } })).request.exitDecisionId, sell.id);
  assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 2);
});
