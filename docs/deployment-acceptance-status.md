# Deployment and broker acceptance status

**Blocked on external access.** No deployed runtime or actual broker was reached.
No real order, live activation, deployment or production credential change occurred.
The local Render blueprint sets `LIVE_TRADING_ENABLED=false`; the deployed setting
is **unverified**, not presumed disabled.

[Timestamped evidence](validation/deployment-acceptance-status.json).

| Requested verification | Actual result |
| --- | --- |
| Render frontend/backend, revision and production environment | No URLs, service identifiers or Render access available |
| Production migrations, Redis, Python and scheduler | Unverified; no deployed shell/API session |
| Actual private OpenD/account discovery/authentication/unlock | Not run; no endpoint/account/secure unlock configuration |
| Account-specific supported order types | Unverified; SDK enums alone do not establish account support |
| Genuine 24-hour real-feed autonomous paper soak | **NOT_STARTED; actual elapsed duration 0 ms** |
| Deployed restart, duplicate, reconciliation, protection and stop checks | Not run; no authenticated deployed owner session or restart access |
| Supervised live-order preflight with no submission | Not run against actual account |
| Deployed live gate disabled throughout | Cannot verify without deployed observations; nothing enabled here |

GitHub's public deployment metadata for the configured repository returned zero
records. No relevant runtime/Render/broker environment variables or actual `.env`
files were available. This does not prove that no deployment exists.

## Independently completed repair

The deployed soak monitor previously did not check the deployment live gate and
accepted unparseable/future reconciliation timestamps. It now requires both
`GET /healthz` field `liveDispatchGate` and execution status `deploymentLiveEnabled` to be
explicitly false on each poll, and rejects invalid/future/stale reconciliation.
It fails on an overflowing event window instead of silently losing evidence,
writes atomic mode-0600 checkpoints, and persists interruption on SIGTERM/SIGINT.

Changed `node-backend/scripts/monitor-paper-soak.cjs`; added the shared observation
validator and `node-backend/tests/paperSoakMonitor.test.js`. **Five affected tests
passed**, including actual local CLI subprocess tests for abort and interruption.
These use local HTTP fixtures and do not count as deployed or soak acceptance.
No strategy, trading engine, broker adapter or frontend behavior was changed.

## Access and paper-only verification sequence

1. Supply the deployed frontend/backend URLs, service IDs and existing secure Render
   access. Provision the owner session through a secret manager or restricted local
   environment. Do not paste secrets into a chat or repository.
2. Read actual service revision, health, restart history, deployment logs and env
   settings. Check required variable presence without printing values. Confirm
   `LIVE_TRADING_ENABLED=false` in Render and both runtime gate observations false.
   Confirm correct CORS/domain configuration and alert delivery.
3. On the deployed shell, run `npx prisma migrate status` and a read-only schema
   comparison against the deployed release. Inspect pending migrations before any
   migration; retain a database backup and encryption keys. Verify a real Python
   scan completion and persisted scheduler/execution lease heartbeats. Redis is
   optional: confirm explicitly disabled or perform its authenticated health check.
4. Read authenticated `GET /api/engine-status`, `/api/execution/status`,
   `/api/market-data/providers/health`, `/api/market-data/metrics` and relevant quote
   endpoints. Verify actual external quote timestamps, approved strategies, risk
   limits, Internal Paper account and ACTIVE paper controller. Require successful
   scanner decisions and actual paper ledger execution; do not inject trades to
   manufacture an autonomous cycle.
5. In a separate marked operational-check window, record intents, fills, ledger,
   generation and lease ownership. Perform a controlled paper-only backend restart;
   confirm startup reconciliation precedes new execution, existing positions remain
   tracked and stable order IDs/fill counts do not duplicate. Test paper emergency
   stop and verify no later entries. Reconcile and explicitly reactivate paper under
   its existing approved configuration. Native live protection/recovery is still
   unverified without real account acceptance. Keep these deliberate interruptions
   outside the uninterrupted soak window; archive evidence and start a fresh soak.
6. On an always-on monitor host with persistent restricted storage, inject
   `SOAK_API_BASE_URL` and `SOAK_API_COOKIE` securely, then run:

```bash
SOAK_REPORT_PATH=/private/paper-market-soak.json \
  node node-backend/scripts/monitor-paper-soak.cjs 86400000
```

Supervise the process using the host's existing service manager; preserve that
report path outside ephemeral Render filesystems. The monitor only performs GETs
and **does not activate paper trading**. Archive checkpoints and supporting runtime
logs. Report actual elapsed milliseconds even on failure/interruption. Authentication
must remain valid for the whole run. A completed duration without external feed,
automatic entries/exits, healthy reconciliation and disabled live gates is not a pass.
No monitor process was started in this session.

## Read-only broker and supervised preflight

Keep the deployment live gate false. Provision privately reachable OpenD and
secret-managed unlock material on a host within the private network. Use the
existing [read-only broker probe](live-trading-operations.md#private-opend-and-account-checks).
Save identity, REAL account, authentication/unlock outcome, market/quote permissions,
currency, cash/buying power, positions, orders/deals/fees and fresh instrument data
in restricted storage. Record unavailable fields explicitly. This probe makes no
place/cancel/modify call and never reports real execution acceptance.

Review the proposed LIVE_SUPERVISED policy and exact hypothetical order offline
against those observations: owned active strategy, allowlisted symbol/market,
lot/tick/session/quote, buying power, per-trade/portfolio/position/daily loss/drawdown
limits, unresolved orders, matching account/currency and protective capability.
Record each pass/blocker. Do not change the active paper controller to live during
the soak, generate an execution permit, authorize an intent, or lift the live gate.
Account-specific STOP/GTC and mutation semantics remain pending actual acceptance.

## Remaining operator-authorized real-money acceptance checklist

All boxes below are currently unchecked. A real-order test requires separate,
explicit approval; the current task does not grant it.

- [ ] Retain completed deployed checks and the genuine 24-hour paper report; record
  exact release revision, account, market, currency and proposed supervised policy.
- [ ] Obtain explicit authorization specifying symbol, side, quantity, price limit,
  maximum total test capital/loss, stop/exit plan and test window. Confirm an operator
  can manage positions directly in Moomoo if the application fails.
- [ ] On the exact account verify actual accepted LIMIT/DAY entry and STOP/GTC
  protection, timestamps, quantities and trigger. Native bracket/OCO is not assumed.
- [ ] Observe actual partial entry/stop/exit fills where available. Confirm confirmed
  stop quantity matches remaining exposure; do not fabricate fills or evidence.
- [ ] Verify cancel/replace acknowledgment and late fills, exact multi-lot reduction
  attribution, remaining-share stop restoration and incomplete-approval reporting.
- [ ] Test controlled connection/OpenD/app interruption only with verified native
  protection and operator oversight. Resolve uncertain submissions by stable broker
  IDs; never blindly retry. Verify persisted recovery and no duplicate submission.
- [ ] Verify expired dispatch validation cannot reach the mutating SDK; record cold
  and warm setup latency. Confirm native stop maintenance remains possible during
  ordinary market closure, subject to actual account permissions.
- [ ] Verify emergency stop prevents new entries, cancels pending entries when safe,
  preserves confirmed stops and requires deliberate reactivation. Retain evidence.
- [ ] Reconcile all fills, fees, cash/buying power, currency, orders and final holdings
  against broker records. Resolve every unknown/mismatch and any remaining position.
- [ ] Only after acceptance and a new explicit activation instruction, follow
  [signed supervised activation](live-trading-operations.md#signed-activation-separate-deliberate-step).
  Bind the signature to exact policy/account/mode/revision. Autonomous live trading
  requires a different explicit approval and signature; leave it disabled.

For monitoring and rollback use the existing
[operations procedure](live-trading-operations.md#monitoring-recovery-and-rollback).
