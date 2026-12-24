const test = require('node:test');
const assert = require('node:assert/strict');
const connection = process.env.INTEGRATION_DATABASE_URL;
function regression(name, work, options = {}) {
  test(name, { skip: !connection }, async () => {
    process.env.DATABASE_URL = connection;
    const db = require('../../services/prisma');
    const { harness } = require('../helpers/liveHarness.cjs');
    let h;
    try { h = await harness(db, options); await work(h, db); }
    finally { if (h) await h.cleanup(); await db.$disconnect(); }
  });
}
async function protectedEntry(h) {
  const entry = await h.proposal();
  await h.ctl.dispatch(h.user.id, entry.id, { authorizedByHuman: true });
  await h.lifecycle.tickUser(h.user.id); await h.lifecycle.tickUser(h.user.id);
  return entry;
}
async function persistedExit(h, db) {
  const entry = await protectedEntry(h);
  h.broker.setPrice(121);
  await h.lifecycle.tickUser(h.user.id);
  const c = await h.ctl.control(h.user.id);
  const exit = await db.executionIntent.create({ data: {
    userId: h.user.id, idempotencyKey: `${entry.id}:EXIT:0`, mode: c.mode,
    accountId: c.accountId, symbol: entry.symbol, side: 'SELL', quantity: 2,
    orderType: 'MARKET', strategyVersionId: 'strategy', stopPrice: 95,
    parentIntentId: entry.id, purpose: 'EXIT', request: { market: 'US', reason: 'TAKE_PROFIT' },
  } });
  return { entry, exit };
}
const activeStops = h => h.broker.state.orders.filter(o => o.order_type === 'STOP' && o.order_status === 'SUBMITTED');
const marketExits = h => h.broker.writes.filter(o => o.action === 'place_order' && o.orderType === 'MARKET');
regression('F1: stop flattening cancels entry remainder and late fills regain protection after restart', async (h, db) => {
  const entry = await h.proposal(); h.broker.flags.partial = 1;
  await h.ctl.dispatch(h.user.id, entry.id); await h.lifecycle.tickUser(h.user.id);
  h.broker.fill(activeStops(h)[0], 1); await h.lifecycle.tickUser(h.user.id);
  const buy = h.broker.state.orders.find(o => o.trd_side === 'BUY');
  assert.ok(h.broker.writes.some(w => w.action === 'cancel_order' && w.clientOrderId === entry.id));
  assert.notEqual((await db.executionIntent.findUnique({ where: { id: entry.id } })).protectionState, 'CLOSED');
  // Delayed fill reports must still be reconciled after cancellation.
  h.broker.fill(buy, 1);
  const fresh = h.restart(); await fresh.lifecycle.tickUser(h.user.id); await fresh.lifecycle.tickUser(h.user.id);
  assert.equal(h.broker.state.positions[0].quantity, 1); assert.equal(activeStops(h).length, 1);
  assert.equal(activeStops(h)[0].qty, 1);
  assert.equal((await db.executionIntent.findUnique({ where: { id: entry.id } })).protectionState, 'PROTECTED');
  assert.equal(h.broker.writes.filter(w => w.action === 'place_order' && w.side === 'BUY').length, 1);
});
regression('F2: emergency stop fences an activation paused during reconciliation', async h => {
  const original = h.broker.getLiveSnapshot; let release;
  const reached = new Promise(resolve => {
    h.broker.getLiveSnapshot = async (...args) => { resolve(); await new Promise(r => { release = r; }); return original(...args); };
  });
  const result = Promise.allSettled([h.ctl.activate(h.user.id, h.authorization)]);
  await reached; await h.ctl.stop(h.user.id); release();
  assert.equal((await result)[0].status, 'rejected');
  const c = await h.ctl.control(h.user.id);
  assert.equal(c.status, 'SUSPENDED'); assert.match(c.lastError, /Operator emergency stop/);
  assert.equal(h.broker.writes.length, 0);
});
regression('F3: persisted exit cannot submit after restart with closure, stale data or halt', async (h, db) => {
  const { exit } = await persistedExit(h, db);
  h.broker.flags.closed = true; h.broker.flags.stale = true; h.broker.flags.halted = true;
  await h.restart().lifecycle.tickUser(h.user.id);
  assert.equal(marketExits(h).length, 0);
  assert.equal((await db.executionIntent.findUnique({ where: { id: exit.id } })).state, 'CANCELLED');
  assert.equal(activeStops(h).length, 1); assert.equal((await h.ctl.control(h.user.id)).status, 'SUSPENDED');
});
regression('F4: stop timeout recovers durable common order and every fill exactly once', async (h, db) => {
  const entry = await h.proposal(); await h.ctl.dispatch(h.user.id, entry.id);
  h.broker.flags.timeout = true; await h.lifecycle.tickUser(h.user.id);
  const stop = h.broker.state.orders.find(o => o.order_type === 'STOP');
  assert.ok((await db.executionIntent.findUnique({ where: { id: stop.remark } })).orderId, 'Common order must exist before network dispatch');
  await h.restart().lifecycle.tickUser(h.user.id); h.broker.fill(stop, 2);
  await h.lifecycle.tickUser(h.user.id); await h.lifecycle.tickUser(h.user.id);
  assert.equal(await db.brokerFill.count({ where: { userId: h.user.id } }), 2);
  assert.equal(await db.brokerOrder.count({ where: { userId: h.user.id, clientOrderId: stop.remark } }), 1);
  assert.equal(h.broker.writes.filter(w => w.action === 'place_order' && w.orderType === 'STOP').length, 1);
});
regression('F5: strategy SELL queues against confirmed stop reservations then verifies released quantity', async (h, db) => {
  await protectedEntry(h); h.broker.state.positions[0].availableQuantity = 0;
  const approval = await db.approvalRequest.create({ data: {
    userId: h.user.id, symbol: 'TEST', side: 'SELL', quantity: 1, entryPrice: 100,
    confidence: 95, approvalMode: 'FULL_AUTOMATION', createdAt: new Date(h.clock()),
    raw: { strategyVersionId: 'strategy', auto_execute_eligible: true },
  } });
  await h.runner.tickUser(h.user.id);
  assert.equal(await db.executionIntent.count({ where: { userId: h.user.id, approvalId: approval.id } }), 1);
  await h.runner.tickUser(h.user.id); await h.runner.tickUser(h.user.id);
  assert.equal(marketExits(h).length, 0);
  h.broker.state.positions[0].availableQuantity = 2;
  for (let n = 0; n < 4; n++) { h.advance(30001); await h.runner.tickUser(h.user.id); }
  assert.equal(h.broker.state.positions[0].quantity, 1); assert.equal(activeStops(h)[0].qty, 1);
  assert.equal((await db.approvalRequest.findUnique({ where: { id: approval.id } })).status, 'EXECUTED');
});
regression('F6: overlapping history/current orders count a broker stop only once', async h => {
  await protectedEntry(h);
  const original = h.broker.getLiveSnapshot;
  h.broker.getLiveSnapshot = async () => { const s = await original(); s.orders = [...s.orders, ...structuredClone(s.orders)]; return s; };
  const snapshot = await h.ctl.reconcile(h.user.id);
  assert.equal(snapshot.positionsProtected, true); assert.equal(snapshot.orders.length, 2);
});
regression('F1: legacy CLOSED parent is reopened from net fills and protected without duplicate entries', async (h, db) => {
  const entry = await h.proposal(); h.broker.flags.partial = 1;
  await h.ctl.dispatch(h.user.id, entry.id); await h.lifecycle.tickUser(h.user.id);
  h.broker.fill(activeStops(h)[0], 1); await h.lifecycle.tickUser(h.user.id);
  await db.executionIntent.update({ where: { id: entry.id }, data: { protectionState: 'CLOSED' } });
  h.broker.fill(h.broker.state.orders.find(o => o.trd_side === 'BUY'), 1);
  await h.restart().lifecycle.tickUser(h.user.id); await h.lifecycle.tickUser(h.user.id);
  assert.equal(activeStops(h).length, 1); assert.equal(activeStops(h)[0].qty, 1);
  assert.equal((await db.executionIntent.findUnique({ where: { id: entry.id } })).protectionState, 'PROTECTED');
});
regression('F1: entry fill during flat-position cancellation is protected on the next fresh snapshot', async (h) => {
  const entry = await h.proposal(); h.broker.flags.partial = 1;
  await h.ctl.dispatch(h.user.id, entry.id); await h.lifecycle.tickUser(h.user.id);
  h.broker.fill(activeStops(h)[0], 1);
  const original = h.broker.dispatchLive;
  h.broker.dispatchLive = async (...args) => {
    if (args[1] === 'cancel_order' && args[2].side === 'BUY') {
      const buy = h.broker.state.orders.find(o => o.trd_side === 'BUY'); h.broker.fill(buy, 1);
    }
    return original(...args);
  };
  await h.lifecycle.tickUser(h.user.id); await h.restart().lifecycle.tickUser(h.user.id);
  await h.lifecycle.tickUser(h.user.id);
  assert.equal(h.broker.state.positions[0].quantity, 1); assert.equal(activeStops(h)[0].qty, 1);
});
regression('F2: stopped entry cannot dispatch after asynchronous broker resolution resumes', async (h, db) => {
  const entry = await h.proposal(); let calls = 0; let release;
  const reached = new Promise(resolve => {
    h.controllerOptions.getAdapter = async () => {
      if (++calls === 3) { resolve(); await new Promise(r => { release = r; }); }
      return h.broker;
    };
  });
  const fresh = h.restart(); const result = Promise.allSettled([fresh.ctl.dispatch(h.user.id, entry.id)]);
  await reached; await h.ctl.stop(h.user.id); release(); await result;
  assert.equal(h.broker.writes.length, 0);
  assert.equal((await db.executionIntent.findUnique({ where: { id: entry.id } })).state, 'CANCELLED');
  assert.equal((await h.ctl.control(h.user.id)).status, 'SUSPENDED');
});
regression('F2: paper activation cannot overwrite emergency stop while portfolio read is paused', async h => {
  let release; const original = h.controllerOptions.getPortfolioForUser;
  const reached = new Promise(resolve => {
    h.controllerOptions.getPortfolioForUser = async (...args) => { resolve(); await new Promise(r => { release = r; }); return original(...args); };
  });
  const fresh = h.restart(); const result = Promise.allSettled([fresh.ctl.activate(h.user.id)]);
  await reached; await h.ctl.stop(h.user.id); release();
  assert.equal((await result)[0].status, 'rejected');
  assert.equal(await h.ctl.shouldRunPaper(h.user.id), false);
  assert.equal((await h.ctl.control(h.user.id)).status, 'SUSPENDED');
}, { mode: 'PAPER_AUTONOMOUS' });
regression('startup reconciliation owns the execution lease before any supervised or autonomous entry', async h => {
  const entry = await h.proposal(); const original = h.broker.getLiveSnapshot; let release;
  const reached = new Promise(resolve => {
    h.broker.getLiveSnapshot = async (...args) => { resolve(); await new Promise(r => { release = r; }); return original(...args); };
  });
  const activation = h.ctl.activate(h.user.id, h.authorization); await reached;
  assert.equal((await h.ctl.control(h.user.id)).status, 'RECOVERING');
  const concurrent = await h.restart().ctl.dispatch(h.user.id, entry.id, { authorizedByHuman: true });
  assert.equal(concurrent.skipped, true); assert.equal(h.broker.writes.length, 0);
  release(); await activation; assert.equal((await h.ctl.control(h.user.id)).status, 'ACTIVE');
}, { mode: 'LIVE_SUPERVISED' });
for (const flag of ['closed', 'stale', 'halted']) regression(`F3: recovered exit independently rejects ${flag}`, async (h, db) => {
  await persistedExit(h, db); h.broker.flags[flag] = true;
  await h.restart().lifecycle.tickUser(h.user.id);
  assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 1);
});
regression('F3: disconnect during recovered exit validation cannot retry a market order on reconnect', async (h, db) => {
  await persistedExit(h, db); h.broker.flags.disconnected = true;
  await h.restart().lifecycle.tickUser(h.user.id); assert.equal(marketExits(h).length, 0);
  h.broker.flags.disconnected = false; h.broker.flags.closed = true;
  await h.lifecycle.tickUser(h.user.id); await h.lifecycle.tickUser(h.user.id);
  assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 1);
});
regression('F3: recovery preserves an existing native stop instead of duplicating protection', async (h, db) => {
  const entry = await protectedEntry(h); const c = await h.ctl.control(h.user.id);
  await db.executionIntent.create({ data: { userId: h.user.id, idempotencyKey: `${entry.id}:EXIT:0`, mode: c.mode,
    accountId: c.accountId, symbol: entry.symbol, side: 'SELL', quantity: 2, orderType: 'MARKET',
    parentIntentId: entry.id, purpose: 'EXIT', strategyVersionId: 'strategy', request: { market: 'US' } } });
  await h.restart().lifecycle.tickUser(h.user.id);
  assert.equal(marketExits(h).length, 0); assert.equal(activeStops(h).length, 1);
  assert.equal(h.broker.writes.filter(w => w.action === 'place_order' && w.orderType === 'STOP').length, 1);
});
regression('F4: legacy missing common protective order and partial fills are reconstructed exactly once', async (h, db) => {
  await protectedEntry(h); const stop = activeStops(h)[0];
  const intent = await db.executionIntent.findUnique({ where: { id: stop.remark } });
  await db.brokerOrder.delete({ where: { id: intent.orderId } });
  h.broker.fill(stop, 1); await h.ctl.reconcile(h.user.id);
  h.broker.fill(stop, 1); await h.ctl.reconcile(h.user.id); await h.ctl.reconcile(h.user.id);
  const recovered = await db.executionIntent.findUnique({ where: { id: stop.remark } });
  assert.ok(recovered.orderId); assert.notEqual(recovered.orderId, intent.orderId);
  assert.equal(await db.brokerOrder.count({ where: { userId: h.user.id, clientOrderId: stop.remark } }), 1);
  assert.equal(await db.brokerFill.count({ where: { userId: h.user.id } }), 3);
});
regression('F4: an absent uncertain stop is never blindly resubmitted', async (h, db) => {
  const entry = await h.proposal(); await h.ctl.dispatch(h.user.id, entry.id);
  const original = h.broker.dispatchLive;
  h.broker.dispatchLive = async (...args) => {
    if (args[1] === 'place_order' && args[2].orderType === 'STOP') throw Error('Disconnected before acknowledgement; outcome unknown');
    return original(...args);
  };
  await h.lifecycle.tickUser(h.user.id);
  for (let n = 0; n < 3; n++) await h.restart().lifecycle.tickUser(h.user.id);
  assert.equal((await h.ctl.control(h.user.id)).status, 'SUSPENDED');
  const stops = await db.executionIntent.findMany({ where: { userId: h.user.id, purpose: 'STOP' } });
  assert.equal(stops.length, 1); assert.equal(stops[0].state, 'UNKNOWN'); assert.ok(stops[0].orderId);
});
regression('concurrent protective workers create one broker stop and one durable order', async (h, db) => {
  const entry = await h.proposal(); await h.ctl.dispatch(h.user.id, entry.id);
  await Promise.all([h.lifecycle.tickUser(h.user.id), h.restart().lifecycle.tickUser(h.user.id)]);
  assert.equal(activeStops(h).length, 1);
  assert.equal(await db.executionIntent.count({ where: { userId: h.user.id, purpose: 'STOP' } }), 1);
});
regression('F1: a partially executed stop cancels the unfilled entry before further protection work', async h => {
 const entry=await h.proposal({quantity:4});h.broker.flags.partial=2;
 await h.ctl.dispatch(h.user.id,entry.id);await h.lifecycle.tickUser(h.user.id);
 h.broker.fill(activeStops(h)[0],1);await h.lifecycle.tickUser(h.user.id);
 assert.equal(h.broker.state.orders.find(o=>o.trd_side==='BUY').order_status,'CANCELLED_ALL');
 await h.lifecycle.tickUser(h.user.id);
 assert.equal(h.broker.state.positions[0].quantity,1);
 const stop=h.broker.state.orders.find(o=>o.order_type==='STOP');assert.equal(stop.qty-stop.dealt_qty,1);
});
regression('F1: late fills after a new same-symbol entry retain separate confirmed protection and reduction bounds',async(h,db)=>{
 const old=await h.proposal();h.broker.flags.partial=1;
 await h.ctl.dispatch(h.user.id,old.id);await h.lifecycle.tickUser(h.user.id);
 h.broker.fill(activeStops(h)[0],1);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:old.id}})).protectionState,'CLOSED');
 h.broker.flags.partial=0;const next=await h.proposal();await h.ctl.dispatch(h.user.id,next.id);
 h.broker.fill(h.broker.state.orders.find(o=>o.remark===old.id),1);
 await h.restart().lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal(h.broker.state.positions[0].quantity,3);
 assert.deepEqual(activeStops(h).map(o=>o.qty).sort(),[1,2]);
 assert.equal((await h.ctl.control(h.user.id)).snapshot.positionsProtected,true);
 await assert.rejects(h.ctl.queueExit(h.user.id,old.id,{quantity:2}));
 await h.ctl.queueExit(h.user.id,old.id);
 for(let n=0;n<3;n++){h.advance(30001);await h.lifecycle.tickUser(h.user.id);}
 assert.equal(h.broker.state.positions[0].quantity,2);
 assert.equal(activeStops(h).length,1);assert.equal(activeStops(h)[0].qty,2);
 assert.equal((await db.executionIntent.findUnique({where:{id:next.id}})).protectionState,'PROTECTED');
});
regression('protection remains pending during partial-fill stop resizing until a fresh broker confirmation',async(h,db)=>{
 const entry=await h.proposal();h.broker.flags.partial=1;
 await h.ctl.dispatch(h.user.id,entry.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 h.broker.fill(h.broker.state.orders.find(o=>o.trd_side==='BUY'),1);
 await h.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:entry.id}})).protectionState,'STOP_PENDING');
 await h.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:entry.id}})).protectionState,'PROTECTED');
});
regression('a worker losing its lease during broker resolution cannot submit or delete its successor lease',async(h,db)=>{
 const entry=await h.proposal();let calls=0;let release;
 const reached=new Promise(resolve=>{h.controllerOptions.getAdapter=async()=>{if(++calls===3){resolve();await new Promise(r=>{release=r;});}return h.broker;};});
 const result=Promise.allSettled([h.restart().ctl.dispatch(h.user.id,entry.id)]);
 await reached;const key=`execution:${h.user.id}`;
 await db.runtimeLease.update({where:{key},data:{owner:'successor-test-owner',expiresAt:new Date(Date.now()+60000)}});
 release();assert.equal((await result)[0].status,'rejected');assert.equal(h.broker.writes.length,0);
 assert.equal((await db.runtimeLease.findUnique({where:{key}})).owner,'successor-test-owner');
 assert.equal((await db.executionIntent.findUnique({where:{id:entry.id}})).state,'CANCELLED');
});
