> Subsequent review: the six repairs remain verified, while two additional gaps
> are documented in the [latest re-audit](post-repair-re-audit.md).

# Critical autonomous execution repair — 2026-11-03

All six defects from the live re-audit are repaired and covered by permanent
PostgreSQL/fake-broker regressions. No real broker was connected, no real-money
orders were submitted, and the deployment live gate remains disabled.

| Defect | Root cause and repair | Evidence |
| --- | --- | --- |
| F1: unprotected reopening | Flat-position closure ignored remaining entry orders. Cancel and reconcile entry remainders after any protective fill; reopen legacy closed parents with net exposure; track protection/reductions per entry, including overlapping same-symbol entries. | Late-fill, partial-stop, fill-during-cancel, restart, same-symbol re-entry and stop-resize tests |
| F2: emergency-stop race | Activation unconditionally set ACTIVE after awaited reconciliation. Serialize transitions with the execution lease; compare exact generation/status at activation completion and recheck authority immediately before dispatch. Paper ledger commits lock/check the same generation. | Live and paper activation/stop barriers, concurrent startup/dispatch, lost lease and post-stop paper commit tests |
| F3: unsafe persisted exit | PREPARED recovery bypassed the normal exit checks. New and recovered exits share fresh broker, permission, quote, halt, calendar, owned-quantity, reservation and sellable-quantity checks; unsent invalid exits are cancelled and native protection restored/preserved. | Closed, stale, halted and disconnected recovery tests; existing-stop preservation; no automatic market retry |
| F4: lost protective accounting | Common order was created only after the network reply, and reconciliation skipped fills if it was missing. Persist the common order and intent claim before dispatch; reconstruct legacy missing records and upsert fills by stable execution ID. | Timeout after acceptance, missing common record, partial fills, repeated reconciliation and overlapping worker tests |
| F5: skipped SELL | Sizing treated native-stop reservations as unavailable holdings. Queue bounded reductions against tracked holdings when protection is confirmed, then require released sellable quantity before the actual exit. | Reserved-zero sizing, cancellation/release, reduction and remaining-stop tests |
| F6: duplicate coverage | Current and history rows were summed before order-ID deduplication. Normalize once in Python and defensively in Node; share that representation for coverage and reconciliation. | Duplicate/history precedence, identity conflict and SDK contract tests |

Before changes, all six historical probes reproduced their defects and all six new
regression assertions failed. After changes, the original probes reproduce none
of the six failures; the permanent suite also covers adjacent race/failure cases.

Additional local gaps repaired: emergency stop stays available during other UI
requests; concurrent requests retain correct busy state; stale broker snapshots
cannot appear freshly authenticated/protected; governed paper fills enforce their
configured quote age and cannot commit across a stop/reactivation; failed/pending
SDK submission states cannot be reported as accepted. Fill/fee lookup during
reconciliation uses indexes instead of rescanning those arrays for every intent.

Changed implementation files: `executionController.js`, `liveLifecycle.js`,
`executionRunner.js`, new `brokerSnapshot.js`, `paperExecution.service.js`,
`moomooAdapter.js`, `moomoo_broker_bridge.py` and `ExecutionOperatorPanel.jsx`.
Permanent coverage lives in `criticalExecution.integration.test.js`,
`paperLifecycle.integration.test.js`, `brokerSnapshot.test.js`, the operator-panel
tests and the Python bridge contract tests. Strategy scoring rules were unchanged.

## Validation

- Backend: **532 passed, zero failed/skipped**, actual disposable PostgreSQL.
- Critical execution suite: **23 permanent tests**, including all six original cases.
- Frontend: **144 passed**; Python: **102 passed**, one upstream eventkit warning.
- ESLint, strict CSS, production frontend build, migration status and schema diff pass.
- Chromium: **12 authenticated pages**, zero page errors or API 5xx responses.
- Fresh fixture paper soak: **122 complete cycles in 180,300 ms**; actual Python
  fills and immutable PostgreSQL ledger. Synthetic quotes/calendar/pre-trade inputs.
- No real account acceptance, container/Render deployment, external notification
  delivery or actual 24-hour real-feed soak is claimed.

Run the permanent regressions and the original six probes:

```bash
# Disposable migrated database only; never production.
INTEGRATION_DATABASE_URL=<test-db> npm --prefix node-backend test
INTEGRATION_DATABASE_URL=<test-db> node docs/validation/reaudit-live-probes.cjs
npm --prefix frontend test
python-engine/.venv/bin/python -m pytest -q python-engine
```

The probe's `confirmed` field means the historical defect was reproduced: all six
must be **false**, and the command fails if any defect or probe error remains.

## Readiness and exact next steps

| Mode | Status | Remaining evidence |
| --- | --- | --- |
| PAPER_AUTONOMOUS | IMPLEMENTED_UNVERIFIED | Deployed fresh real-feed operation and actual 24-hour soak |
| LIVE_SUPERVISED | BLOCKED | Private OpenD/account permissions, actual order/protection/recovery acceptance, required paper soak and explicit signed activation |
| LIVE_AUTONOMOUS | BLOCKED | Same acceptance plus a separate autonomous allowlist, limits and explicit activation |

1. Build/test the supplied container in an environment with Docker:
   `docker build -f deploy/Dockerfile -t quants-trade:verified .`.
   Review `render.yaml`, preserve existing secrets/database, deploy with
   `LIVE_TRADING_ENABLED=false`, and run the existing Prisma migrations. This sprint
   requires no new migration. Verify `/healthz`, owner login and browser origins.
2. Establish private OpenD connectivity and actual account login/unlock. Run
   `python-engine/moomoo_readiness.py` as documented; its read-only output cannot
   establish real order acceptance. Verify actual market/order/quote permissions.
3. Activate PAPER_AUTONOMOUS on Internal Paper with owned approved strategies and
   fresh external quotes. Run `monitor-paper-soak.cjs 86400000` for 24 actual hours
   spanning real activity and retain scanner/order/restart/alert evidence.
4. Obtain explicit authorization for real-broker acceptance tests. Verify actual
   native stops, partial fills, sellable-share release, fees, cancellation races,
   disconnects, restarts, idempotency and broker accounting. Archive the results.
5. Only after those checks and explicit operator approval, use the offline signing
   tool and exact account/policy/revision to activate LIVE_SUPERVISED. Autonomous
   live operation requires a different signed mode authorization; it is not enabled
   by supervised activation. Keep the gate false until these steps are approved.

Full procedures: [deployment, acceptance, activation and rollback](live-trading-operations.md).
Evidence: [before](validation/critical-repair-before.json),
[after](validation/critical-repair-after.json),
[validation manifest](validation/critical-repair-validation.json).

Native stops are submitted after fills; atomic linked brackets are not assumed.
Existing in-flight broker requests may complete after a stop. New dispatches are
fenced, and remaining entries are cancelled when broker state/authority can be
verified. Outages, halts and the entry/exit transition can still prevent execution.
Unknown network outcomes are never treated as proof of non-submission.
