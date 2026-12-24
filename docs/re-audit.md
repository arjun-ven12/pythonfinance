> Historical audit preceding the live implementation. See the
> [current post-implementation re-audit](re-audit-live-2026-11-03.md).

# Repair verification and re-audit — 2026-11-03

Overall engineering rating: **8/10**, previously **7.5/10**, for supervised research
and paper trading. Unattended internal-paper operation: **7/10**. These are
judgments based on code, regression tests and browser checks, not profitability
estimates. Efficiency scores assess implementation; sustained throughput has not
been benchmarked. Security scores do not represent a penetration test.

## Latest blockers

| Finding | Result | Evidence |
| --- | --- | --- |
| IBKR could report native protection despite an inactive stop | Fixed: bounded acknowledgement checks; pending/inactive/cancelled states return unconfirmed with reconciliation required. Node checks parent/child status, linkage, quantity and protective order type. | Python bridge regressions plus Node adapter boundary tests. |
| Paper exit kept an obsolete quantity after a partial close | Fixed: reread current holdings, refresh unresolved approvals with a conditional update, skip closed/replaced positions, and preserve concurrent execution decisions. | Unit cases and an actual PostgreSQL approval/lease integration test. |
| Partial human protective exit suppressed later protection | Fixed: executed proposals remain history; remaining shares can receive another protective proposal. Increasing a human-approved quantity returns it for review. | Dedicated protective-exit regression cases. |
| Walk-forward decay compared unequal-duration total returns | Fixed: annualized window returns drive decay, retention and stability in Python and Node. Missing/invalid durations produce insufficient evidence. Compounded OOS return remains separate. | Equal annual growth across three-year and one-year windows now produces effectively zero decay and a Stable rating. |
| Broker settings test asserted before backend state arrived | Fixed: assert the resolved value; additionally test a delayed backend response and subsequent user edits. | Full-suite runs, not just the isolated broker test. |
| Memory deletion test asserted before the view updated | Fixed: wait for both the graph node and its detail panel to disappear. | Repeated full-suite verification. |

Before bracket transmission, failed staged orders may be cancelled. After a
transmission attempt, exits are preserved because the parent may already have
filled. Unacknowledged results retain order identifiers and block blind retries.
A completed protective fill is reported as POSITION_EXITED, not active protection.
Broker acceptance and working status are distinguished from a guarantee of fills.

Walk-forward comparison uses elapsed calendar time with a 365.25-day year.
Raw mean window returns remain explicitly named diagnostics. The comparison
basis is persisted in summary JSON, and legacy saved results are labelled for
rerunning. Default strategy entry/exit scoring rules were not changed.

## Fresh verification

- Backend: **445 tests passed**, including PostgreSQL ledger, broker uniqueness,
  worker leases, alert claims, shared AI reservations, and protective resizing.
- Python: **88 tests passed**. One eventkit dependency deprecation warning remains.
- Frontend: **137 tests passed** on repeated full-suite runs.
- ESLint, strict CSS checks, production build and git whitespace checks passed.
- Chromium: **12 authenticated pages**, no uncaught JavaScript errors or API 5xx.
  Market responses were stubbed; broker operations were exercised with controlled
  test doubles, without sending orders to a real account.
- This repair adds no schema changes. The migrations documented in repair-notes.md
  are still required when upgrading an installation that has not applied them.

## Feature ratings

W = workability, E = efficiency, A = autonomy; each is out of 10. A dash means
autonomy is not applicable. Intentionally unavailable execution capabilities are
scored separately from the implemented paper platform.

| Feature | W | E | A |
| --- | ---: | ---: | ---: |
| Dashboard/navigation | 8 | 8 | — |
| Watchlists/stock universes | 8 | 8 | 6 |
| Charts/live subscriptions | 8 | 7 | 7 |
| Market-data pipeline | 7 | 7 | 6 |
| Scanner | 8 | 6 | 7 |
| Indicators/regime detection | 7 | 8 | 7 |
| Strategy builder/compiler | 8 | 7 | 5 |
| Backtesting | 7 | 6 | 6 |
| Walk-forward analysis | 8 | 6 | 7 |
| Robustness/parameter sweeps | 7 | 6 | 6 |
| Monte Carlo stress | 8 | 7 | 7 |
| Portfolio simulation | 7 | 7 | 5 |
| Matrix routing/replay | 7 | 6 | 6 |
| Pre-trade checks | 8 | 7 | 7 |
| Approvals/manual execution | 8 | 8 | — |
| Internal paper execution | 8 | 7 | 8 |
| Protective exits | 8 | 7 | 7 |
| Portfolio ledger/reconciliation | 8 | 7 | 7 |
| IBKR paper integration | 7 | 6 | 5 |
| Moomoo paper integration | 4 | 6 | 2 |
| Live execution | 0 | — | 0 |
| Outcome validation/calibration | 7 | 6 | 7 |
| Research workspace/monitoring | 7 | 7 | 6 |
| AI copilots/governance | 8 | 7 | 6 |
| Memory/personalization | 8 | 7 | 7 |
| Alerts/Telegram | 8 | 7 | 7 |
| Scheduler/restart recovery | 8 | 7 | 8 |
| Playbook/export | 8 | 7 | 4 |
| Authentication/access/secrets | 8 | 7 | — |
| Settings/admin/diagnostics | 8 | 7 | — |
| Setup/migrations/CI | 8 | 8 | 8 |

## Remaining capability and validation limits

- IBKR needs acceptance testing with the user's paper gateway, permissions and
  market-data entitlements. Existing broker positions are not retroactively
  protected, and native child activation follows broker parent-fill semantics.
- Moomoo new entries remain blocked because linked native protection is unavailable
  in this adapter. Existing-position reads, cancellation and closing remain.
- Live execution is intentionally disabled.
- Internal-paper exits require a running worker and usable quotes. Five seconds
  is the wakeup interval, not a guaranteed execution latency or price.
- Matrix replay requires a shared primary timeframe. Walk-forward windows restart
  cash/warmup and close positions at boundaries.
- AI dollar limits use configured prices; provider billing still requires account
  reconciliation. Unknown outcomes conservatively retain their daily reservation.
- Larger files, external feed reliability and lack of sustained-load measurements
  limit efficiency and production-readiness scores.

No additional blocking failure was reproduced in the repaired cases during this
re-audit. This does not establish that every possible deployment or trading
scenario is defect-free.

## Implementation references

- [Repair notes and deployment](repair-notes.md)
- [IBKR order-state and attached-order semantics](https://interactivebrokers.github.io/tws-api/order_submission.html)
