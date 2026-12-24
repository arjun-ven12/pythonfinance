# Live trading readiness

Live trading remains disabled. No real-money order was submitted, no production
credential was changed, and no deployment or live mode was activated.

**Repair sprint:** all six reproduced defects have been repaired with permanent
PostgreSQL/fake-broker regressions, plus stop/restart/concurrency and paper commit
fencing tests. [Repair results and exact next steps](docs/critical-autonomous-repair.md).
External account/runtime acceptance remains mandatory; live trading stays disabled.

**Remaining-blocker repair:** dispatch-time freshness and aggregate SELL allocation
are now repaired. A signed, nonrenewable dispatch deadline is checked after blocking
work and again immediately before the Python SDK mutation. Multi-lot reductions
persist atomically and reconcile approvals only after all authorized shares fill.
[Current repair evidence and external next steps](docs/remaining-blockers-repair.md).
The [prior re-audit](docs/post-repair-re-audit.md) is retained as historical evidence.

**Deployment acceptance follow-up:** blocked on missing deployed URLs, Render/owner
access and private OpenD/account configuration. Genuine 24-hour soak **not started
(actual elapsed 0 ms)**; deployed live-gate state remains unverified. Five new local
monitor regressions passed; no remote acceptance is inferred.
[Access requirements, evidence and exact acceptance checklist](docs/deployment-acceptance-status.md).

| Execution mode | Final status | Remaining acceptance |
| --- | --- | --- |
| PAPER_AUTONOMOUS | IMPLEMENTED_UNVERIFIED | Deployed real-feed, multi-session operation and completed 24-hour soak |
| LIVE_SUPERVISED | BLOCKED | Private OpenD/account access, real order/protection/recovery acceptance, completed paper soak, signed operator activation |
| LIVE_AUTONOMOUS | BLOCKED | Same broker acceptance, separate autonomous allowlist/limits and explicit signed activation |

## Implemented

- Persistent mode/policy control, decisions, mutation reservations, broker intents,
  events, fills, account snapshots, loss baselines, distributed leases and kill switch.
- Existing scanner/strategies feed existing paper execution or separately gated live
  execution. Portfolio-aware allocation caps order value, stop risk and exposure.
- Exact Moomoo REAL account/unlock/permissions, private connectivity, fresh quotes,
  cash/buying power/positions, order cancellation/modification, current/history
  orders/deals, fee queries, stable IDs and strict reconciliation.
- Partial-fill stop resizing, uncertain-send recovery without blind retries,
  entry expiry, strategy/stop/target exits, partial reductions with stop restoration,
  failed-exit protection and suspension.
- Server-side live approval, Ed25519 operator authorization tied to user, account,
  policy and deployment revision, 24-hour maximum authority, one-use dispatch permits.
- Unified broker console with environment/mode, capital, exposure/risk utilization,
  orders/fills, protection, events, reconcile and emergency controls.
- Render blueprint, Node/Python container definition, read-only broker probe,
  offline activation signing and deployed paper-soak monitor.

## Verification evidence

- Backend: 547 regression/integration/failure-injection tests, actual PostgreSQL.
- Frontend: 144 tests; ESLint, CSS checks and production build.
- Python: 110 tests (one upstream ib_insync/eventkit deprecation warning).
- Migration status and Prisma schema diff: no difference; this sprint adds no migration.
- Historical browser check: 12 authenticated dashboard pages, no page errors or API
  5xx responses; not rerun in this backend-only repair.
- Measured fixture paper soak: 122 complete entry/exit cycles in **180,300 ms**.
  Actual Python execution and immutable PostgreSQL ledger; synthetic quotes/calendar
  and pre-trade fixture. It is not real-feed or 24-hour acceptance evidence.
- All original six probes remain clear. Fifteen new Node and eight new Python
  regressions cover delayed dispatch and multi-lot allocation, including transaction
  rollback, partial/rejected fills, uncertain sends, disconnects and restart.
- The previous 23 critical execution regressions still cover late fills,
  stop races, missing accounting, unsafe exit recovery and duplicate snapshots.
- Three compressed broker sessions exercise closure/reopening and fresh-controller
  recovery. Broker failures are simulated; these tests do not verify a real broker.

Local checks used Node 20.20.2 and Python 3.12.15. Deployment targets Node 22
and Python 3.12; the container still needs its own build/runtime acceptance.

## Exact external blockers and limitations

1. No reachable private OpenD session, actual authorized account, entitlements or
   broker acceptance credentials were supplied. Real account-specific order types,
   fees, partial fills, GTC stops and recovery remain unverified.
2. No real-money acceptance orders are authorized for this implementation run.
3. A 24-hour real-feed paper soak has not elapsed. The short fixture run cannot
   satisfy the signed activation gate.
4. No Render deployment, container build or external Redis/network/alert delivery
   was performed here; Docker tooling is unavailable in this workspace.
5. Moomoo atomic linked brackets/OCO are not assumed. Native stops are submitted
   after entry fills; targets require a running application and valid authority.
   Gaps, outages, halts and slippage can prevent execution. Rejected stops require
   explicit repair; uncertain state suspends new entries. Only US/USD and SG/SGD
   long securities are implemented; automatic FX/shorting/options are excluded.

Primary changes are in `node-backend/features/execution/`, the Moomoo adapter and
Python bridge, existing automation/paper services, `server.js`, Prisma schema and
execution migrations, the broker operator panel, failure tests, `render.yaml`,
`deploy/Dockerfile` and operator scripts. Existing strategy rules were preserved.

Follow the [exact deployment, acceptance, activation, monitoring and rollback
procedure](docs/live-trading-operations.md). Keep the deployment live gate false
until external checks pass and the operator explicitly authorizes activation.
