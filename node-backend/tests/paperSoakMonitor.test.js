const test = require('node:test');
const assert = require('node:assert/strict');
const { validateObservation } = require('../scripts/paper-soak-observation.cjs');
function observation() {
  return { now: Date.now(), health: { status: 'ok', database: 'available', liveDispatchGate: false },
    status: { deploymentLiveEnabled: false, control: { mode: 'PAPER_AUTONOMOUS', status: 'ACTIVE', accountId: 'INTERNAL_PAPER', lastReconciledAt: new Date().toISOString() } } };
}
test('deployed soak requires both runtime live-gate observations to be explicitly false', () => {
  validateObservation(observation());
  for (const value of [true, undefined, null, 'false']) {
    const health = observation(); health.health.liveDispatchGate = value;
    assert.throws(() => validateObservation(health), /live gate/);
    const status = observation(); status.status.deploymentLiveEnabled = value;
    assert.throws(() => validateObservation(status), /live gate/);
  }
});
test('deployed soak rejects invalid, future and stale reconciliation evidence', () => {
  const o = observation();
  for (const timestamp of [undefined, null, 'invalid', new Date(o.now - 90001).toISOString(), new Date(o.now + 1001).toISOString()]) {
    o.status.control.lastReconciledAt = timestamp;
    assert.throws(() => validateObservation(o), /heartbeat/);
  }
});
test('deployed soak rejects unhealthy database, suspended paper and live controller', () => {
  for (const mutate of [o => { o.health.database = 'unavailable'; }, o => { o.status.control.status = 'SUSPENDED'; }, o => { o.status.control.mode = 'LIVE_SUPERVISED'; }, o => { o.status.control.accountId = 'real-account'; }]) {
    const o = observation(); mutate(o); assert.throws(() => validateObservation(o));
  }
});
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
async function withMonitor(work) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'soak-monitor-test-'));
  const output = path.join(directory, 'report.json');
  const o = observation();
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/healthz' ? o.health : { ...o.status, events: [] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let child;
  try {
    await work({ output, o, requests, launch: () => {
      child = spawn(process.execPath, [path.resolve(__dirname, '../scripts/monitor-paper-soak.cjs'), '86400000'], {
        env: { ...process.env, SOAK_API_BASE_URL: `http://127.0.0.1:${server.address().port}`, SOAK_API_COOKIE: 'trading_access=TEST_ONLY', SOAK_REPORT_PATH: output }, stdio: 'ignore',
      });
      return child;
    } });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    await new Promise(resolve => server.close(resolve)); fs.rmSync(directory, { recursive: true, force: true });
  }
}
test('monitor CLI aborts and persists failure if deployed gate is enabled; performs only GETs', async () => {
  await withMonitor(async ({ output, o, requests, launch }) => {
    o.status.deploymentLiveEnabled = true;
    const child = launch(); const [code] = await once(child, 'exit'); assert.equal(code, 1);
    const report = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.equal(report.status, 'FAILED'); assert.equal(report.externalMarketFeedVerified, false);
    assert.match(report.failure, /live gate/); assert.equal(report.liveGateChecks, 0);
    assert.deepEqual(requests.map(r => r.method), ['GET', 'GET']);
    assert.equal(fs.statSync(output).mode & 0o777, 0o600);
  });
});
test('monitor SIGTERM persists actual interrupted duration and never invents completion', async () => {
  await withMonitor(async ({ output, requests, launch }) => {
    const child = launch();
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      if (fs.existsSync(output) && JSON.parse(fs.readFileSync(output, 'utf8')).polls === 1) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(JSON.parse(fs.readFileSync(output, 'utf8')).polls, 1);
    const exited = once(child, 'exit'); child.kill('SIGTERM'); const [code] = await exited; assert.equal(code, 143);
    const report = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.equal(report.status, 'INTERRUPTED'); assert.equal(report.liveGateChecks, 1);
    assert.equal(report.externalMarketFeedVerified, false); assert.ok(report.actualDurationMs < 86400000);
    assert.ok(requests.every(r => r.method === 'GET'));
  });
});
