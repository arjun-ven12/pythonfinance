# Implementation checklist

- [x] Persistent mode control, intents, events and account snapshots
- [x] Deterministic risk/activation policy and signed acceptance
- [x] OpenD bridge: unlock, exact account, supported parameters, private connectivity
- [x] Live execution, reconciliation, protection, recovery and suspension
- [x] Autonomous paper/live scheduling using existing approved proposals
- [x] Operator API and dashboard
- [x] Regression, failure injection, compressed simulation and measured soak
- [x] Render deployment and activation/rollback runbook

Real account activation and real-money acceptance orders are excluded from this
implementation run. Live dispatch remains gated by deployment enablement and a
separately signed operator activation tied to passing account acceptance evidence.

External acceptance still open (not claimed complete):

- [ ] Render/container build, private OpenD and real-account runtime checks
- [ ] Explicitly authorized real-money stop/fill/cancel/recovery acceptance
- [ ] Completed 24-hour paper soak with actual external market data
- [ ] Explicit supervised activation; separate autonomous activation

Critical repair sprint:

- [x] Six re-audit failures repaired and permanent PostgreSQL regressions added
- [x] Paper fill commit/stop generation fence and strict policy quote age
- [x] Emergency stop remains available while other operator requests run
- [x] Stale snapshots are labelled unverified; common order/fill recovery is durable

See [repair evidence and next steps](critical-autonomous-repair.md).
