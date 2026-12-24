const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchDeadline, assertDispatchWindow } = require('../features/execution/services/dispatchWindow');
const { issuePermit } = require('../features/execution/services/liveAuthorization');
const createAdapter = require('../features/broker/adapters/moomoo/moomooAdapter');
test('dispatch deadline cannot outlive quote, account or five-second validation lifetime', () => {
  const now = Date.now(); const policy = { maxQuoteAgeMs: 15000 };
  const at = delta => ({ timestamp: new Date(now + delta).toISOString() });
  assert.equal(dispatchDeadline(at(0), at(0), policy, now), now + 5000);
  assert.equal(dispatchDeadline(at(0), at(-14000), policy, now), now + 1000);
  assert.equal(dispatchDeadline(at(-29999), at(0), policy, now), now + 1);
  assert.throws(() => dispatchDeadline({}, at(0), policy, now));
  assert.throws(() => assertDispatchWindow(now, now), e => e.code === 'DISPATCH_EXPIRED');
});
test('Moomoo adapter signs original deadline and distinguishes SDK-confirmed unsent from timeouts', async () => {
  const old = process.env.LIVE_TRADING_ENABLED; process.env.LIVE_TRADING_ENABLED = 'true';
  try {
    const input = { tradeEnv: 'REAL', accountId: '42', defaultAccId: '42' };
    const request = { symbol: 'TEST', side: 'BUY', quantity: 1, orderType: 'LIMIT', limitPrice: 100, clientOrderId: 'entry', dispatchDeadlineMs: Date.now() + 5000 };
    let calls = 0;
    const adapter = createAdapter({ bridgeRunner: async (_action, _config, payload) => {
      calls++; const claims = JSON.parse(payload.liveAuthorization.message);
      assert.equal(claims.request.dispatchDeadlineMs, request.dispatchDeadlineMs);
      assert.ok(claims.expiresAt * 1000 <= request.dispatchDeadlineMs);
      throw Object.assign(new Error('Expired before SDK mutation'), { details: { bridge: { liveDispatchNotSent: true } } });
    } });
    const permit = () => issuePermit({ accountId: '42', action: 'place_order', intentId: 'entry' });
    await assert.rejects(adapter.dispatchLive('u', 'place_order', request, input, permit()), e => e.definitelyUnsent === true);
    await assert.rejects(adapter.dispatchLive('u', 'place_order', { ...request, dispatchDeadlineMs: Date.now() - 1 }, input, permit()), e => e.definitelyUnsent === true);
    assert.equal(calls, 1);
    const uncertain = createAdapter({ bridgeRunner: async () => { throw Error('Socket timeout'); } });
    await assert.rejects(uncertain.dispatchLive('u', 'place_order', request, input, permit()), e => e.definitelyUnsent !== true && e.statusCode === 504);
  } finally { if (old === undefined) delete process.env.LIVE_TRADING_ENABLED; else process.env.LIVE_TRADING_ENABLED = old; }
});
