# Post-repair re-audit and rerating — 2026-11-03

Historical findings below: A1 and A2 were subsequently repaired and regression-tested.
See [remaining-blocker repair evidence](remaining-blockers-repair.md) for current status.

Overall engineering: **7.5/10**, up from 7/10 in the pre-repair audit.
Research/dashboard: **8/10**. Autonomous paper: **7.5/10**.
Real-money production readiness: **2/10**, still blocked by code and external
acceptance. These are engineering judgments, not completion percentages,
profitability estimates or independently measured throughput scores.

The original six reproduced failures remain eliminated. The repaired generation
fences, durable protective accounting, per-entry position tracking and duplicate
normalization are material improvements. This re-audit reproduced **two additional
failure categories**, with three controlled fault probes, described below.

## Fresh verification and scope

- Backend: **532 passed, zero failed/skipped**, actual disposable PostgreSQL 18.
- Frontend: **144 passed**, 34 files. Python: **102 passed**, one eventkit warning.
- ESLint, strict CSS and production frontend build: passed.
- Original six failure probes: **none reproduced** on this run.
- All implementation hashes still match the critical-repair validation manifest.
- The 23 permanent critical execution regressions are included in the backend total.
- No actual broker acceptance, real-money order, Render deployment or container
  build was performed. Live activation remains disabled.
- Previous 122-cycle/180.300-second paper fixture soak and twelve-page browser
  checks were inspected as historical evidence, not rerun during this audit.
  Neither proves an actual 24-hour external-feed soak.

The execution and recovery paths received detailed review and additional fault
injection. Broader feature ratings use current regressions and the prior feature
reviews; statistical alpha, penetration resistance and sustained-load performance
were not independently established here.

## A1 — High: market validation can expire before dispatch

Affected locations:

- `node-backend/features/execution/services/liveLifecycle.js:65` validates recovered
  exits, but `mutate` at lines 15–35 subsequently awaits broker resolution,
  mutation-budget reservation, database writes and authority checks.
- `node-backend/features/execution/services/executionController.js:325` validates
  an entry snapshot/quote. Later broker resolution at line 361 is followed only by
  activation/lease checks, not another freshness/session gate before dispatch.

Reproduction: start with a valid 15-second quote and account snapshot. Pause the
last asynchronous broker resolution after validation. Advance the controlled clock
60,001 ms, close the market and mark quotes stale/halted; resume the operation.

Observed in separate entry and recovered-exit cases: **one BUY submission and one
MARKET SELL submission respectively still reached the fake broker**. The current
six-probe recovery test checks stale conditions before validation starts; it does
not cover conditions becoming invalid after that validation but before dispatch.

This is a server validation timing defect. It does not claim an actual broker
would fill those orders during closure or a halt. Native stop maintenance may be
permitted outside a trading session; this finding concerns new entries and market
exits that require current tradability checks.

Required repair: bind risk validation to a short dispatch deadline, recheck data age
and exchange/session validity after blocking work, and enforce the deadline at the
actual broker-mutation boundary. Preserve the existing authority/lease fences.
Abort definitely-unsent stale decisions; restore/preserve confirmed native
protection where possible. An uncertain send must still never be blindly retried.
Add delayed-resolution tests for both entry and persisted-exit paths.

## A2 — Medium: aggregate SELL cannot allocate across tracked lots

Affected location: `executionController.js:338` selects the first open entry for a
symbol, without allocating the requested quantity across entries. `queueExit`
correctly caps reductions to that entry's own remaining quantity.

Reproduction: use the repaired late-fill scenario and a protected partial reduction
to leave two protected one-share lots in the same symbol. Submit an otherwise
eligible SELL for both shares. Aggregate holdings can satisfy it, but the selected
entry owns only one share.

Observed: **Invalid exit quantity**, no requested two-share reduction submitted,
controller SUSPENDED. Protection remained in place; this is an execution/availability
failure rather than a reproduced oversell. The permanent same-symbol regression
proves per-parent reduction bounds, but not aggregate strategy SELL allocation.
An initial one-share/two-share variant also failed when the unordered first-row
selection chose the smaller entry, but that variant depends on database row order;
the two-one-share variant reproduces the gap regardless of selected parent.

Required repair: allocate the requested reduction deterministically across owned
lots, retaining entry attribution and checking released sellable shares after
cancellation. Supervised execution must not silently change the human-authorized
quantity. Add aggregate SELL tests after same-symbol late-fill recovery. Explicit
per-entry operator reductions remain a workaround.

## Ratings

W = workability, E = efficiency, A = autonomy; each out of 10. A dash means
intentional human operation or non-applicability. Live scores assess implemented
local behavior with the remaining defects, not verified real-account execution.

| Feature | W | E | A | Current constraint |
| --- | ---: | ---: | ---: | --- |
| Dashboard/navigation | 8 | 8 | — | No accessibility/load certification |
| Watchlists/universes | 8 | 8 | 6 | Provider coverage |
| Charts/subscriptions | 8 | 7 | 7 | External feed quality and latency |
| Market-data pipeline | 7 | 7 | 6 | Executable quote freshness not universally available |
| Scanner | 8 | 6 | 7 | Python/provider/news dependencies |
| Indicators/regimes | 7 | 8 | 7 | Statistical usefulness not independently established |
| Strategy builder/compiler | 8 | 7 | 5 | Configuration quality and approval |
| Backtesting | 7 | 6 | 6 | Fill/input/model assumptions |
| Walk-forward | 8 | 6 | 7 | Window/timeframe limits; no alpha proof |
| Robustness/sweeps | 7 | 6 | 6 | Compute and selection bias |
| Monte Carlo | 8 | 7 | 7 | Input/distribution assumptions |
| Portfolio simulation | 7 | 7 | 5 | Currency and simulation assumptions |
| Matrix routing/replay | 7 | 6 | 6 | Shared timeframe and compute cost |
| Pre-trade checks | 8 | 7 | 7 | Coverage failures can block entries |
| Approvals/manual workflow | 8 | 8 | — | Intentional human decisions |
| Internal paper execution | 8 | 7 | 8 | Stop/commit generation and strict quote-age checks improved |
| Autonomous paper | 7.5 | 6.5 | 7.5 | Actual deployed feed and long soak outstanding |
| Paper protective exits | 8 | 7 | 7 | Worker/quotes/calendar required |
| Paper ledger/reconciliation | 8 | 6 | 7 | Strong locking/hash checks; replay/write growth |
| IBKR paper adapter | 7 | 6 | 5 | Actual gateway acceptance outstanding |
| Moomoo legacy paper | 4 | 6 | 2 | New entries remain deliberately restricted |
| Moomoo live adapter/bridge | 7 | 5 | 5 | Better status/dedup/accounting; real acceptance absent |
| Live supervised | 6.5 | 5 | — | A1/A2 and real-account acceptance |
| Live autonomous | 6 | 5 | 5 | A1/A2, actual soak and separate authorization |
| Live protection/recovery | 6.5 | 5 | 5 | Original failures fixed; A1 still affects recovered exits |
| Risk/activation/kill controls | 7 | 7 | 6 | Generation/lease fences improved; dispatch-time freshness gap |
| Outcome validation/calibration | 7 | 6 | 7 | Observed-data calibration needed |
| Research monitoring | 7 | 7 | 6 | Provider/AI availability and evidence quality |
| AI copilots/governance | 8 | 7 | 6 | Shared budgets; configured price accuracy |
| Memory/personalization | 8 | 7 | 7 | Retrieval/provider quality |
| Alerts/Telegram | 8 | 7 | 7 | Actual external delivery unverified here |
| Scheduler/restart handling | 8 | 6 | 7 | Stronger leases/recovery; A1 remains |
| Operator console | 8 | 7 | — | Stop availability/stale labels improved; bounded history |
| Playbook/export | 8 | 7 | 4 | Mostly operator-driven |
| Authentication/secrets | 8 | 7 | — | No penetration test; private operator key remains offline |
| Settings/admin | 8 | 7 | — | Infrastructure/account checks remain external |
| Migrations/CI | 8 | 7 | 7 | Suites pass; target container runtime unverified |
| Render/live operations | 5 | 6 | 4 | Private OpenD and runtime acceptance absent |

No new strategy/analytics defect was reproduced in this review. That is not proof
that every strategy or analytical assumption is correct.

## Efficiency and deployment limits

Indexed fill/fee lookups remove repeated array scans, and order deduplication
reduces duplicate work. However, ninety-day broker history/deals are still queried
and many intents updated individually on polling cycles. Python process startup,
SDK calls, ledger replay and snapshot growth remain costs without sustained-load
benchmarks. The code is modular but several execution methods remain dense and
complex enough to warrant additional state-machine/fault coverage.

Local tests use Node 20.20.2/Python 3.12.15; the supplied deployment targets Node 22
and Python 3.12. Docker/Render runtime validation, private OpenD connectivity,
actual account capabilities/order acceptance, external alert delivery and the
actual 24-hour real-feed soak are still outstanding.

## Final mode status and priority

| Mode | Status | Remaining work |
| --- | --- | --- |
| PAPER_AUTONOMOUS | IMPLEMENTED_UNVERIFIED | Deployed real-feed operation and completed 24-hour soak |
| LIVE_SUPERVISED | BLOCKED | A1, A2, actual broker acceptance and explicit activation |
| LIVE_AUTONOMOUS | BLOCKED | A1, A2, actual broker acceptance/soak and separate activation |

Prioritize A1 at the final dispatch boundary, then A2's lot allocation and its
supervised quantity contract. Preserve the 23 critical regressions and add these
new fault cases permanently before real-account acceptance. Do not enable live
trading on the strength of passing mocks.

Audit artifacts:

- [Fresh validation manifest](validation/postrepair-audit-validation.json)
- [Original six probes rerun](validation/postrepair-original-six.json)
- [Additional fault observations](validation/postrepair-audit-probes.json)
- [Reproducible fake-broker probes](validation/postrepair-audit-probes.cjs)
- [Previous repair evidence](validation/critical-repair-validation.json)
- [Six-defect repair report](critical-autonomous-repair.md)

```bash
INTEGRATION_DATABASE_URL=<disposable-test-db> node docs/validation/postrepair-audit-probes.cjs
```

Only audit documentation and diagnostic artifacts changed during this turn.
Application code, tests, strategy rules, credentials, deployment and trading modes
were not modified. No real-money orders were submitted.
