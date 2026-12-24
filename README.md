# Trading Cockpit

A personal trading research dashboard with a reusable Python quantitative engine,
an Express API, PostgreSQL/Prisma storage, and a Vite React frontend.

## Local setup

Use Node 22 and Python 3.12. IBKR's `ib_insync` does not support Python 3.14.
The database must provide the `vector` extension for memory embeddings.

```bash
python3.12 -m venv python-engine/.venv
python-engine/.venv/bin/pip install -r python-engine/requirements.txt
npm ci --prefix node-backend
npm ci --prefix frontend
```

Copy each directory's `.env.example` to `.env` and supply your own credentials.
The backend needs `DATABASE_URL`, `JWT_SECRET`, and `APP_ENCRYPTION_KEY_CURRENT`.
Production also requires `AI_INTERNAL_GATEWAY_TOKEN` and configured browser origins.
Generate secrets locally; never commit them. See [security configuration](node-backend/SECURITY.md).

```bash
npm --prefix node-backend run db:generate
npm --prefix node-backend run db:migrate
npm --prefix node-backend start
# In another terminal:
npm --prefix frontend run dev
```

New accounts require owner verification and page permissions. Runtime state is
owned by each user; PostgreSQL is authoritative. JSON files are optional debug
exports (`DEBUG_WRITE_RUNTIME_JSON=true`), not database substitutes.

## Scanner and strategies

The dashboard starts owned scan jobs and persists their results, proposals and
alerts. A direct diagnostic scan needs the database user id:

```bash
cd python-engine
./.venv/bin/python scanner.py --user-id YOUR_USER_ID --limit 50
```

Strategy timeframes select actual price bars. Yahoo history limits still apply;
an unsupported historical interval fails explicitly. Public prices are cached
briefly across jobs; configure `MARKET_DATA_CACHE_TTL_SECONDS` (default 60) and
`MARKET_DATA_CACHE_DIR` if needed. No credentials are stored in that cache.

## Execution and background work

Manual approval is the default. Full automation applies confidence, size, daily
quota, provider-coverage and fresh pre-trade checks. It executes only an `EXECUTE`
decision. `WAIT` and `REDUCE_SIZE` remain for review. Internal paper fills require
a fresh quote; a move over 1% since validation requires revalidation.

The background worker processes internal-paper stop/target/trailing exits,
pending automation, alert retries, validation, and opted-in research monitoring.
These run in independent lanes, with bounded user concurrency. Protective
monitoring wakes every five seconds without waiting for research or validation;
this is a polling interval, not a guaranteed exit latency.
Paper positions retain protection levels from the configured order. Manual mode
creates protective exit approvals; full automation can execute them. Protective
exits reduce exposure and do not require a new entry signal.

Broker positions remain separate from internal-paper positions. New IBKR paper
BUY entries require a broker-native stop, with optional target or trailing exit.
The parent and children are staged before the final child transmits the bracket.
Modification is limited to orders owned by the same API client and confirmed
paper account; bracket quantities cannot be changed independently. Cancel linked
protective orders and confirm cancellation before manually closing a position.
Existing broker positions are not retroactively protected.

The execution operator console provides `PAPER_AUTONOMOUS`, `LIVE_SUPERVISED`
and `LIVE_AUTONOMOUS`. Live dispatch uses a separate Moomoo path with durable
intents, exact-account reconciliation, deterministic risk checks and native stops
after fills. Targets are application monitored; native linked brackets are not
assumed. Legacy broker controls cannot dispatch REAL orders or mirror live fills
into the paper ledger. **Live activation remains disabled pending real-account
acceptance and explicit operator authorization.** See
[live readiness](LIVE_TRADING_READINESS.md) and the
[deployment/activation runbook](docs/live-trading-operations.md).

Schedulers use database leases and exchange calendars (including holiday/early
close handling and the SG lunch break). Runtime leases and active approval keys
require the latest migrations. Expired scan jobs are recovered; restarting one
backend does not cancel another backend's valid jobs.

Research projects in `MONITORING` receive at most one automatic change report per
day, subject to the existing AI budgets and credentials. Other projects are manual.

AI generation reserves estimated tokens/cost and concurrency in PostgreSQL before
dispatch. Limits apply across backend instances and fail closed if reservation
storage or input-token counting is unavailable. Unknown provider outcomes retain
their reserved daily charge; they are not automatically retried. Cost limits use
configured model prices, so keep pricing configuration current.

Walk-forward results compound disjoint test windows. Missing equity paths leave
path Sharpe/drawdown unmeasured. By default this evaluates a fixed strategy;
`parameterCandidates` can supply up to 20 strategy configuration overrides to
select using training Sharpe only, then freeze for validation/testing. Candidates
must share a primary timeframe. Each window restarts its cash/indicator warmup
and closes positions at its boundary. Saved legacy results should be rerun.

## News and Telegram

Finnhub company news, earnings, economic/Fed events and filings use
`FINNHUB_API_KEY` and the access available on that account. Missing or malformed
provider responses are reported as unavailable. Incomplete calendar coverage or
an unavailable AI risk assessment requires manual review for automated entries.

Telegram channels must be explicitly configured, verified and enabled. Credentials
are encrypted. The worker claims deliveries and retries failures. Delivery is
at least once: a crash after Telegram accepts a message but before the database
records success can cause a duplicate. Python standalone notifications stay
disabled unless `SEND_ALERTS=true` is explicitly set.

## Checks

```bash
python-engine/.venv/bin/python -m pytest -q python-engine
npm --prefix node-backend test
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run lint:css
npm --prefix frontend run build
```

For the real PostgreSQL concurrency tests, set `INTEGRATION_DATABASE_URL` to an
**expendable test database** and run the backend suite. It never defaults to the
application database. Ledger fixtures remain immutable; discard the test database
when finished. CI runs migrations, cross-language contract tests and concurrency
checks against a dedicated pgvector database.

Manual IBKR diagnostics are separate from unit-test discovery:

```bash
cd python-engine
./.venv/bin/python ibkr_connection_test.py --help
```

See [repair notes](docs/repair-notes.md) for the audit-to-fix mapping and operational
limits. No performance metric or passing test establishes strategy profitability.

### Android application

The dedicated Expo/React Native application is in [`mobile/`](mobile/README.md).
It reuses the existing authenticated APIs, PostgreSQL sessions, server execution and
market-data stream. See the [feature inventory](mobile/FEATURE_INVENTORY.md) and
[Android build instructions](mobile/README.md#android-apk--play-aab). Live trading is
not activated by installing or signing into the app.
