# Remaining blocker repair — 2026-11-03

Both code blockers from the latest re-audit are fixed. Live trading remains disabled;
no real order, production credential change, activation or deployment occurred.

| Defect | Repair | Permanent evidence |
| --- | --- | --- |
| A1: validation expires during awaited broker resolution | Nonrenewable deadline bounded by quote age, account age and five seconds after validation; entries also respect signal expiry. Session and authority are rechecked after blocking work. The adapter signs the deadline; Python rechecks authorization/deadline and the exchange calendar after unlock/account discovery, immediately before mutation. | Delayed entry and recovered exit, closure within deadline, expiration with otherwise fresh services, SDK setup expiration, signed request binding and calendar failures. Expired entry is CANCELLED; expired exit restores its stop only after fresh holdings reconciliation. Uncertain sends remain UNKNOWN, with no blind retry. |
| A2: aggregate SELL selects one insufficient entry | Deterministic FIFO allocation across owned remaining lots, persisted with the decision in one PostgreSQL transaction. Existing per-entry cancel/exit/stop restoration handles each allocation. Actual child fills determine aggregate completion; no synthetic fills enter position accounting. | Two one-share lots after late-fill recovery; human-authorized exact quantity; concurrent dispatch; database rollback; partial fills/cancellation; rejection; timeout; disconnect; restart. Partial/failed reductions keep approvals incomplete, restore remaining protection and do not automatically resubmit. |

The initial three permanent tests failed before implementation. The original audit
probes reproduced both categories (three failures). On final source all three probes
are clear: zero delayed BUY/MARKET submissions and a complete two-share reduction.
The prior six reproduced defects also remain eliminated by their original probes
and all 23 existing critical regressions.

## Verification

- Backend **547 passed**, zero failed/skipped, actual disposable PostgreSQL 18.
- Frontend **144 passed**; ESLint, strict CSS and production build passed.
- Python **110 passed**; one upstream eventkit deprecation warning.
- Added **13 PostgreSQL integration**, **2 Node unit/adapter**, **8 Python SDK contract** regressions.
- Fixture paper soak: **24 complete cycles in 30,650 actual milliseconds** using
  actual Python fills and the PostgreSQL ledger. Synthetic quotes/calendar/pre-trade;
  this is not external-feed, multi-session or 24-hour acceptance evidence.
- Render YAML parsed with live gate false. Local database migration status and
  schema comparison checked; no schema change or new migration is required.
- Frontend source and strategy rules were not changed during this repair.
- No browser rerun, Docker build, Render deployment, external Redis/alert delivery,
  actual OpenD or account acceptance was performed.

[Validation manifest and source hashes](validation/remaining-blockers-validation.json),
[before probes](validation/remaining-blockers-before.json),
[after probes](validation/remaining-blockers-after.json),
[original six probes](validation/remaining-blockers-original-six.json).

Changed implementation: `executionController.js` (allocation and approval
reconciliation), `liveLifecycle.js` (deadline gate and fresh protection recovery),
new `dispatchWindow.js` (freshness lifetime), Moomoo adapter (signed deadline and
confirmed-unsent handling), Python bridge (final SDK gate). New tests and readiness,
operations and evidence documents accompany those changes. No dependencies added.

## Readiness and exact remaining steps

| Mode | Status | Remaining blocker |
| --- | --- | --- |
| PAPER_AUTONOMOUS | IMPLEMENTED_UNVERIFIED | Deployed real-feed multi-session operation and an actual completed 24-hour soak |
| LIVE_SUPERVISED | BLOCKED | Private OpenD/account access, real account acceptance, completed soak and explicit signed activation |
| LIVE_AUTONOMOUS | BLOCKED | Same acceptance, independently approved autonomous limits/allowlists and separate explicit activation |

1. Build/test `deploy/Dockerfile` in a Docker-capable environment; deploy `render.yaml`
   with `LIVE_TRADING_ENABLED=false`. Back up the existing database, preserve its
   encryption keys, apply migrations and verify health/restart/alert delivery using
   the [deployment procedure](live-trading-operations.md#deployment-no-live-activation).
2. Configure valid external market data and approved paper strategies. Complete
   the actual 24-hour deployed monitor run in the
   [paper acceptance procedure](live-trading-operations.md#paper-activation-and-actual-soak).
3. Supply privately reachable OpenD and the exact authorized account/entitlements.
   Run read-only identity, permissions, cash and positions checks. With **separate
   explicit authorization**, perform and retain actual order/stop/partial-fill/fee,
   cancel/replace, timeout and restart acceptance. Include the new delayed-dispatch
   and aggregate-reduction checks in the
   [real-account procedure](live-trading-operations.md#real-account-acceptance-requires-separate-explicit-authorization).
4. Only after acceptance and explicit operator authorization, sign activation for
   the exact account, policy, mode and deployed revision. Start with supervised
   mode; autonomous mode needs its own approval. Do not treat test-only signatures
   or mocks as broker acceptance.
5. Monitor reconciliation age, native protection, incomplete reductions, unknown
   orders, loss/exposure utilization and critical alerts. For rollback, emergency
   stop, reconcile/cancel outstanding entries while preserving confirmed stops,
   set the deployment live gate false, and inspect broker state before any restart
   or reactivation. Follow the detailed operations procedure for revocation and
   recovery; stopping the application does not cancel native broker orders.
