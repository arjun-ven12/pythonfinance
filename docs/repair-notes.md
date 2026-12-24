# Audit repair notes

The repair preserves the default EMA/RSI scoring rules. It corrects execution
policy and research calculations where the implementation did not honor the
configured behavior. Existing strategy drafts and immutable ledger records are
not rewritten.

| Area | Repair |
| --- | --- |
| Pre-trade | Node/Python portfolio contract; a real CLI integration test; explicit missing-context rejection; execution quote validation and AI gateway context. |
| Automation | Confidence/size policy enforcement, EXECUTE-only fills, retained manual-review proposals, per-user database leases and fresh quotes. |
| Proposals | Preserve evaluated size/stops/targets, actual ATR, configured risk, routed strategy identity and matrix attribution. |
| Position protection | Persistent levels in the internal-paper ledger, stop/target/trailing monitoring, mode-aware approvals and idempotent exits. |
| Brokers | Unique active approval keys; uncertain outcomes require reconciliation; IBKR native brackets and owned-order modification; unsupported protected entries blocked before submission. |
| Ledger | Affordability and share checks under the append lock; fill persistence lock; hash-invalidated bounded read cache; avoid duplicate full-history verification. |
| Research | Actual timeframe loading; compounded OOS paths; optional train-only parameter selection; executable robustness parameters; date-aligned portfolio curves; validated stress inputs and duration-aware CAGR. |
| Recovery | Leased schedulers, deadline-based scan recovery, independent alert/validation/research workers, retried embedding startup, bounded child processes and shutdown cleanup. |
| Data | Real Finnhub event adapters with unavailable-coverage reporting; public-price caching; bounded market cache; repeated validation signals share downloads. |
| Frontend | Session-aware cache invalidation, stale in-flight result rejection, subscription cleanup, chart prop changes, deferred cancellable external-state synchronization and lazy feature loading. |
| Checks | Lint fixes, CSS sectioning preserving cascade, isolated UI tests, side-effect-free diagnostic discovery, CI and real PostgreSQL tests. |
| Setup | Additive ownership-column bootstrap fixes a fresh-database migration failure without changing existing migration checksums. |
| AI governance | Atomic PostgreSQL budget/concurrency reservations shared across instances; conservative unknown-outcome accounting; bounded generation without blind retries. |

## Deployment

Run the checked-in migrations before starting the new backend. The ownership
bootstrap is additive and intentionally sorts before the legacy ownership
migration; applied migration files were not edited. The new runtime migration
adds `RuntimeLease` and `BrokerOrder.activeApprovalKey`. A following alignment
migration removes an obsolete alert uniqueness constraint and resolves the
remaining schema/index drift.
The November 3 migration adds `AiBudgetReservation` and invocation attribution.
Run both `npm run db:generate` and `npm run db:migrate` in `node-backend` when
upgrading an existing installation.

The backend must have a working PostgreSQL connection; a failed dependency is
reported rather than replaced with sample trading data. Database leases expire
and use acquisition-specific tokens. Submissions with an uncertain broker outcome
remain blocked until reconciled, preventing blind duplicate retries.

Internal-paper exits are software-monitored and require the worker and fresh
quotes. They are not exchange-held stops or guaranteed fill prices. They do not
protect broker positions. Live execution remains locked. Credentials, account
permissions and provider coverage still require deployment-specific validation.

IBKR paper entries now stage native stop/target/trailing children before
transmitting the bracket. Single-account confirmation is required. Same-client
ownership gates modification/cancellation; unsafe independent bracket resizing
and manual exits with outstanding linked orders are rejected. This does not
retrofit protection onto existing broker positions. Moomoo entries fail closed
before creating submission state because linked exits are unsupported; closing
existing positions remains available. No real broker orders were submitted in
verification; gateway acknowledgement, fills and entitlements need a paper-account
acceptance test with the user's connection.

Protective monitoring has its own five-second timer and bounded user pool,
independent of entry automation, alerts, validation, research and recovery.
Timers are wakeups, not guaranteed execution latency. Paper ledger transactions
still serialize position changes, and execution rechecks lease loss after the
Python result returns.

Walk-forward OOS returns compound non-overlapping windows; path statistics use
stitched equity curves and remain null if those curves are unavailable. Mean
window metrics remain explicitly named diagnostics. Default runs evaluate a
fixed strategy; optional configuration candidates are selected using training
data only. There is no automatic strategy change. Each window restarts cash and
indicator warmup and closes positions, so results do not model positions carried
across boundaries. The UI distinguishes old saved metrics that need rerunning.

Monte Carlo rejects negative/nonfinite slippage, invalid probabilities, malformed
simulation counts/seeds and impossible long-trade returns. Intraday annualization
accounts for US/SG hours and observed multi-market bar frequency; four-hour bars
restart at local session boundaries across daylight-saving changes.

AI reservation transactions include outstanding/unknown reservations and legacy
usage, without double-counting newly attributed invocations. Actual reported
usage settles reservations even if output validation fails. Storage failures
block dispatch. Unknown outcomes retain conservative charges for their UTC day;
concurrency leases expire separately. Input counting adds a bounded preflight
request. Monetary limits use configured prices, not a provider billing guarantee.
Playbook source failures now propagate instead of masquerading as empty history.

Matrix replay loads the primary timeframe shared by its active routed strategies
and annualizes metrics accordingly. Mixed primary timeframes are rejected before
loading prices; a synchronized multi-resolution replay is not implemented.

## Verification

- Backend: 445 tests passed, including concurrent PostgreSQL ledger, broker-order,
  lease, shared AI budget/concurrency and alert-delivery checks.
- Frontend: 137 tests passed; ESLint, strict CSS checks and production build passed.
- Python: 88 tests passed, including execution contracts, train-only selection,
  compounded OOS paths, session bars and broker protection/ownership checks.
- All migrations applied to an empty database; the resulting Prisma schema diff
  was empty.
- Chromium smoke checks covered 12 authenticated pages with no uncaught JavaScript
  errors or API 5xx responses. Market feeds were stubbed; this does not validate
  real broker credentials, external entitlements or live execution.
- Feature splitting reduced the shared cockpit JavaScript chunk from about
  1,046 KB to 140 KB before compression.

Compatibility stylesheet sections retain their original order and exact values;
this change does not redesign the dashboard. Existing color literals in legacy
styles are cosmetic debt, not a failing functional check.

## Implementation references

- [Exchange calendar API](https://github.com/gerrymanoim/exchange_calendars/blob/master/README.md)
- [Finnhub official endpoint definitions](https://github.com/Finnhub-Stock-API/finnhub-python/blob/master/finnhub/client.py)
- [OpenAI input token counting and output-token limits](https://developers.openai.com/api/docs/guides/token-counting)
- [IBKR bracket transmission](https://interactivebrokers.github.io/tws-api/bracket_order.html)
- [IBKR order ownership and modification](https://interactivebrokers.github.io/tws-api/modifying_orders.html)


## Latest re-audit fixes

See [the complete re-audit and feature ratings](re-audit.md). Native protection
now requires broker acknowledgement and a second Node-side validation of child
status, linkage, quantity and stop type. Uncertain transmissions preserve exits
and require reconciliation. Paper protective approvals refresh current quantities
with conditional updates; remaining shares after partial human exits can receive
a new proposal. Walk-forward retention/stability compares annualized window
returns and treats missing durations as insufficient evidence. Broker-settings
and memory-deletion tests now wait for the intended visible state.
