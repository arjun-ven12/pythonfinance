> Historical findings: all six were repaired in the subsequent
> [critical autonomous repair sprint](critical-autonomous-repair.md). The ratings
> below describe the pre-repair code, not the current validation result.

# Post-implementation re-audit and ratings — 2026-11-03

Overall engineering assessment: **7/10**. Research/dashboard functionality remains
around **8/10**; autonomous paper operation **7/10**; real-money production readiness
**2/10**. These are judgment scores, not percentages of completion or estimates of
profitability. Live activation remains blocked by **code defects as well as external
acceptance**. The previous external-blockers-only summary was too optimistic.

This review examined execution, activation, reconciliation and recovery paths in
depth and reran all existing regression suites. Broader feature ratings also use
the previous audit and current regression coverage. It was not a penetration test,
load benchmark, strategy profitability assessment or real-broker acceptance run.

## Fresh verification

| Check | Result |
| --- | --- |
| Backend, disposable PostgreSQL 18 | **505 passed, 0 failed, 0 skipped** |
| Frontend | **142 passed**, 34 files |
| Python | **102 passed**, one upstream eventkit deprecation warning |
| ESLint / strict CSS / production frontend build | Passed |
| Whitespace validation | Passed |
| Recorded critical source hashes vs previous validation | All eight unchanged |
| Additional fault probes | **Six defects reproduced** using the fake broker and actual PostgreSQL |
| Real OpenD/account/order acceptance | Not run |
| Render/container runtime acceptance | Not run |
| Actual 24-hour external-feed paper soak | Not completed |

The first backend attempt failed because the local disposable database had been
restarted on its default port instead of the test port. After restarting it on
55432, all 505 tests passed. This was test-environment setup, not an application
regression. No failed assertions were removed or weakened.

The earlier 124-cycle/180.425-second fixture soak and twelve-page browser evidence
remain historical evidence; neither was rerun during this audit. The soak used
synthetic prices/calendar/pre-trade checks and is not real-feed acceptance.

## Reproduced findings

P1 means a release blocker for live execution; P2 means a material correctness or
availability defect. No actual brokerage was connected and no real order was sent.

### F1 — P1: a late entry fill can reopen an unprotected position

Location: `node-backend/features/execution/services/liveLifecycle.js:52` and its
parent selection at line 46.

Reproduction: buy two shares, fill one, install a one-share native stop, then fill
that stop. The zero-position branch marks the entry CLOSED without cancelling the
remaining buy quantity. When that last buy share subsequently fills, the parent
remains CLOSED and is excluded from protection maintenance.

Observed: **one share held, zero active stops, CLOSED parent, ACTIVE controller**.
This is more severe than the disclosed polling delay: protection is never restored
by subsequent maintenance for that closed parent.

Required correction: cancel and reconcile an entry's remaining quantity before
final closure; keep or reopen lifecycle tracking if any later fill creates exposure.
Cover both stop-trigger and other flat-position transitions in restart tests.

### F2 — P1: activation can overwrite an emergency stop

Location: `node-backend/features/execution/services/executionController.js:74` and
unconditional activation update at line 83.

Reproduction: pause broker reconciliation during activation, execute the emergency
stop, then allow reconciliation to finish. The activation callback writes ACTIVE
without checking that its original generation/status still owns activation.

Observed: **SUSPENDED immediately after stop, ACTIVE after activation completes**.
The account advisory lock covers only the initial transaction, not the awaited
reconciliation/final activation transition.

Required correction: make the final activation conditional on the exact recovering
generation and serialize configuration/activation transitions. A stop must win an
in-flight activation race in every execution mode.

### F3 — P1: a prepared exit recovered after restart bypasses execution checks

Location: `node-backend/features/execution/services/liveLifecycle.js:67`.

Reproduction: persist an EXIT child in PREPARED after cancellation of its native
stop, representing a crash between child creation and dispatch. Restart with the
exchange closed, stale quotes and the security halted.

Observed: **one new MARKET sell submitted to the fake broker**. The PREPARED exit
branch dispatches before checking the calendar, quote freshness, halt state or
current sellable quantity used later in the normal target path.

Required correction: apply the same deterministic exit checks immediately before
all new exit submissions, including recovery branches. Restore native protection
when execution cannot currently be validated.

### F4 — P1: uncertain protective submissions can lose order/fill accounting

Locations: `node-backend/features/execution/services/liveLifecycle.js:20` and
`node-backend/features/execution/services/executionController.js:202`.

Reproduction: the broker accepts a stop, then the response times out before the
common BrokerOrder row is created. Later reconciliation finds the order by remark
and recovers its intent state. The common order is not created during recovery,
and fill persistence runs only inside `if (common)`.

Observed: **recovered stop SUBMITTED, common orderId null; two broker fills but only
one persisted BrokerFill after that stop executes**. Position-intent arithmetic
can still reconcile while the common audit/accounting record remains incomplete.

Required correction: durably create common protective order records before sending
and/or transactionally reconstruct missing common orders and fills on reconciliation.

### F5 — P2: autonomous SELL decisions can be skipped while stops reserve shares

Location: `node-backend/features/execution/services/executionRunner.js:32`.

Reproduction: a correctly tracked two-share position has a native stop and the
broker snapshot reports zero currently sellable shares. Create an otherwise
eligible approved-strategy SELL signal.

Observed: **zero exit decisions**. Sizing caps the SELL at availableQuantity and
skips it before the cancellation/release/reduction path can run. This conflicts
with the controller's explicit allowance for shares reserved by confirmed stops.

Required correction: queue a bounded reduction against tracked holdings and
confirmed reservations, then require released sellable quantity after cancellation.
The broker's `can_sell_qty` is distinct from total holdings; actual reservation
semantics still require account acceptance. [Official position fields](https://openapi.moomoo.com/moomoo-api-doc/en/trade/get-position-list.html).

### F6 — P2: overlapping order rows produce false protection failures

Locations: `python-engine/moomoo_broker_bridge.py:502` and
`node-backend/features/execution/services/executionController.js:126`.

Reproduction: return the same live stop in overlapping current/history order rows.
The bridge concatenates these lists, and protection coverage sums rows before
order-ID deduplication. Intent synchronization separately deduplicates by remark,
so the two interpretations disagree.

Observed: **two shares held and a real two-share stop, but positionsProtected=false**.
Activation/new entries can be incorrectly blocked. This probe establishes handling
of overlapping responses; it does not claim every broker session returns overlap.
Historical queries have no default status filter. [Official history API](https://openapi.moomoo.com/moomoo-api-doc/en/trade/get-history-order-list.html).

Required correction: normalize order identity once, prefer authoritative current
state, and reuse that representation for protection, fills and intent reconciliation.

## Feature ratings

W = workability, E = efficiency, A = autonomy; each out of 10. Autonomy is judged
within a feature's intended role; a dash denotes intentional human operation or
non-applicability. Scores for live paths reflect simulated behavior and the defects
above, not a verified live-broker capability.

| Feature | W | E | A | Main constraint |
| --- | ---: | ---: | ---: | --- |
| Dashboard/navigation | 8 | 8 | — | Regression evidence; no accessibility/load certification |
| Watchlists/stock universes | 8 | 8 | 6 | Provider coverage and data freshness |
| Charts/subscriptions | 8 | 7 | 7 | External feeds and polling/subscription reliability |
| Market-data pipeline | 7 | 7 | 6 | Fresh executable quotes not universally available |
| Scanner | 8 | 6 | 7 | Python processes, provider/news dependencies |
| Indicators/regime detection | 7 | 8 | 7 | Statistical usefulness not independently established |
| Strategy builder/compiler | 8 | 7 | 5 | Operator approval and configuration quality |
| Backtesting | 7 | 6 | 6 | Fill assumptions, input quality and model limits |
| Walk-forward analysis | 8 | 6 | 7 | Window/timeframe restrictions; no alpha validation |
| Robustness/parameter sweeps | 7 | 6 | 6 | Compute cost and selection bias |
| Monte Carlo stress | 8 | 7 | 7 | Assumptions and historical input quality |
| Portfolio simulation | 7 | 7 | 5 | Simulation assumptions and supported currencies |
| Matrix routing/replay | 7 | 6 | 6 | Shared primary timeframe and compute expense |
| Pre-trade checks | 8 | 7 | 7 | Incomplete coverage can block automation |
| Approvals/manual execution | 8 | 8 | — | Intentional human decision boundaries |
| Internal paper execution | 8 | 7 | 8 | Short fixture soak only; real-feed operation unverified |
| Autonomous paper mode | 7 | 6 | 7 | Activation race; feed/news coverage; no long soak |
| Paper protective exits | 8 | 7 | 7 | Running worker, quotes and calendar required |
| Paper ledger/reconciliation | 8 | 6 | 7 | Strong locking/hash checks; replay/write growth |
| IBKR paper integration | 7 | 6 | 5 | Actual gateway/permission acceptance outstanding |
| Moomoo legacy paper integration | 4 | 6 | 2 | New paper entries still intentionally restricted |
| Moomoo live adapter/bridge | 6 | 5 | 4 | No actual acceptance; order normalization/recovery gaps |
| Live supervised mode | 5 | 5 | — | F1–F4; human confirmation alone cannot remedy them |
| Live autonomous mode | 4 | 5 | 3 | F1–F6 and absent external acceptance |
| Live protection/recovery | 4 | 5 | 3 | Late fills, prepared exit recovery, missing common fills |
| Risk/activation/kill controls | 6 | 7 | 5 | Deterministic entry rules strong; F2/F3 remain blockers |
| Outcome validation/calibration | 7 | 6 | 7 | Model calibration needs observed data |
| Research workspace/monitoring | 7 | 7 | 6 | Provider/AI availability and evidence quality |
| AI copilots/governance | 8 | 7 | 6 | Shared budgets good; costs depend on configured prices |
| Memory/personalization | 8 | 7 | 7 | Retrieval/provider quality and operator settings |
| Alerts/Telegram | 8 | 7 | 7 | Actual external delivery not verified here |
| Scheduler/restart recovery | 7 | 6 | 6 | Leases work; live state-machine gaps and repeated reads |
| Operator execution console | 7 | 7 | — | Stop disabled while busy; account status is snapshot-based |
| Playbook/export | 8 | 7 | 4 | Primarily operator-driven |
| Authentication/access/secrets | 8 | 7 | — | No penetration test; operator keys remain offline |
| Settings/admin/diagnostics | 8 | 7 | — | Infrastructure/account acceptance is external |
| Setup/migrations/CI | 8 | 7 | 7 | Regressions pass; deployment container not exercised |
| Render/live operations | 5 | 6 | 4 | Private OpenD not provisioned; runtime unverified |

## Efficiency and operational limits

- Live snapshots reread ninety days of orders/deals and synchronize many rows;
  each intent uses a separate database transaction and filters fill arrays again.
  This creates increasing polling work rather than an incremental fill cursor.
- Python bridge sessions are spawned per operation. Startup/SDK/network cost is
  present; no sustained latency or broker rate-limit benchmark was performed.
- Paper ledger reads use a hash-aware cache, but ledger appends invalidate it;
  reconciliation/rebuilds replay events and write snapshots/position projections.
  Long-running data growth needs measurement and retention/projection planning.
- Worker lanes and bounded concurrency are beneficial, but each lane enumerates
  verified users. The five/15-second timers are wakeup intervals, not SLAs.
- The operator Stop button is disabled whenever any panel mutation is busy. The
  server-side activation race is independently reproduced by F2.
- The paper soak monitor infers external-feed evidence from event metadata and
  observes only a bounded recent event list. It is supporting evidence, not an
  independent proof of feed provenance, continuous availability or paired P&L.

## Updated execution status and repair order

| Mode | Status | Blocking work |
| --- | --- | --- |
| PAPER_AUTONOMOUS | IMPLEMENTED_UNVERIFIED | Fix activation race; deployed real-feed and 24-hour soak |
| LIVE_SUPERVISED | BLOCKED | F1–F4, reconciliation normalization, real broker acceptance and explicit activation |
| LIVE_AUTONOMOUS | BLOCKED | All six findings plus real broker acceptance/soak and separate explicit activation |

Repair F1/F2 first, then centralize the deterministic recovery-exit checks for F3,
restore durable common-order/fill recovery for F4, fix signal reduction sizing and
order deduplication, and add these six cases to the normal regression suite.
Only then conduct private OpenD/account acceptance, the actual extended paper
soak and a reviewed Render/container deployment. No code rating establishes
that a strategy will make money.

## Reproduction and audit artifacts

- [Observed fault-probe output](validation/reaudit-live-probes.json)
- [Audit-only reproducible probes](validation/reaudit-live-probes.cjs)
- [Prior validation manifest](validation/execution-validation.json)
- [Deployment and activation runbook](live-trading-operations.md)

```bash
# Dedicated disposable database only. These probes use the fake broker, never OpenD.
INTEGRATION_DATABASE_URL=<test-db> node docs/validation/reaudit-live-probes.cjs
```

Only audit artifacts and readiness documentation changed during this turn.
Application code, strategy behavior, credentials, trading modes and deployments
were not modified. Existing tests were rerun without relaxing their assertions.
