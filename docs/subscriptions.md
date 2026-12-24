# Quant’s Trade subscriptions

Quant’s Trade has Free and Pro subscriptions. Verified accounts without a current paid entitlement start on Free. The account verification process, administrative roles, page permissions and resource ownership continue to apply independently. A Pro subscriber has every Free entitlement. Existing accounts keep their existing role and verification status.

## Feature access matrix

The columns below describe subscription eligibility. Access still depends on rollout, account permissions, resource ownership, usage and any required external service. **Off** means the release ships with the feature disabled. **Partial** means the named capability has unfinished parts and cannot be enabled through an availability flag. **Roadmap** means there is no supported implementation for that capability.

| Capability | Feature key | Free | Pro | Status and default availability | Allowance (Free / Pro) |
| --- | --- | --- | --- | --- | --- |
| Strategy Studio | `strategy.studio` | Included | Inherited | Operational · On | 5 / 100 saved experiments |
| Strategy Copilot | `strategy.copilot` | Included | Inherited | Operational · On | 20 / 500 provider requests per UTC month |
| Strategy Library | `strategy.library` | Included | Inherited | Operational · On | 5 / 100 saved experiments |
| Standard Backtesting | `backtest.standard` | Included | Inherited | Operational · On | 30 / 1,000 jobs per UTC month, 1 / 5 concurrent jobs |
| Basic Monte Carlo | `research.monte_carlo` | Included | Inherited | Operational · On | 100 / 10,000 paths per run |
| Market Explorer | `market.explorer` | Included | Inherited | Operational · On | — |
| Screener and Scanner | `market.scanner` | Included | Inherited | Operational · On | — |
| AI Market and Signal Analysis | `market.ai` | Included | Inherited | Operational · On | 20 / 500 provider requests per UTC month |
| Portfolio Dashboard | `portfolio.dashboard` | Included | Inherited | Operational · On | 1 paper portfolio in the current ledger |
| Basic Risk Analytics | `portfolio.risk` | Included | Inherited | Operational · On | — |
| Paper Trading | `trading.paper` | Included | Inherited | Operational · On | — |
| Trade Monitoring and Alerts | `trading.monitoring` | Included | Inherited | Operational · On | 5 / 50 rules |
| Standard Market Data | `market.data` | Included | Inherited | Operational · On | — |
| Strategy Versioning and Comparison | `strategy.versioning` | — | Included | Operational · On | — |
| Advanced Strategy Development | `strategy.advanced` | — | Included | Operational · On | — |
| Custom Indicators and Programmable Strategies | `strategy.programmable` | — | Included | Partial · Off | — |
| Strategy Optimisation | `strategy.optimisation` | — | Included | Operational · On | 30 / 1,000 jobs per UTC month, 1 / 5 concurrent jobs |
| Advanced and Batch Backtesting | `backtest.advanced` | — | Included | Operational · On | 30 / 1,000 jobs per UTC month, 1 / 5 concurrent jobs |
| Walk-Forward and Out-of-Sample Testing | `backtest.walk_forward` | — | Included | Operational · On | 30 / 1,000 jobs per UTC month, 1 / 5 concurrent jobs |
| Advanced Monte Carlo | `research.monte_carlo_advanced` | — | Included | Operational · On | 100 / 10,000 paths per run |
| Scenario and Stress Testing | `research.stress_testing` | — | Included | Operational · On | — |
| Market Regime Research | `research.regime` | — | Included | Operational · On | — |
| Factor Research | `research.factors` | — | Included | Roadmap · Off | — |
| Research Workspace and Reporting | `research.workspace` | — | Included | Operational · On | — |
| Fundamental Analysis | `research.fundamentals` | — | Included | Partial · Off | — |
| News, Sentiment and Macroeconomic Intelligence | `research.intelligence` | — | Included | Partial · Off | — |
| Options and Derivatives Research | `research.derivatives` | — | Included | Roadmap · Off | — |
| Portfolio Construction and Optimisation | `portfolio.optimisation` | — | Included | Partial · Off | — |
| Portfolio Construction Preview | `portfolio.construction` | — | Included | Operational · On | — |
| Multi-Strategy Portfolio Management | `portfolio.multi_strategy` | — | Included | Operational · On | — |
| Multiple Virtual Portfolios | `portfolio.multiple` | — | Included | Roadmap · Off | — |
| Portfolio Rebalancing | `portfolio.rebalancing` | — | Included | Partial · Off | — |
| Broker Connectivity and Synchronisation | `integrations.broker` | — | Included | Operational · Off | — |
| Automated Strategy Engine | `trading.automation` | — | Included | Operational · Off | — |
| API and External Integrations | `integrations.api` | — | Included | Roadmap · Off | — |
| Live Trading | `trading.live` | — | Included | Disabled · Off | — |
| Account Research Export | `account.export` | Included | Inherited | Operational · On | — |

Strategy Studio includes the existing bounded strategy rules and presets. Existing playbooks can be inspected and exported on Free. Strategy edits retain their internal history. Version comparison and explicit playbook version operations require Pro. Research Workspace keeps saved projects and reports readable after a downgrade and reserves writes and analysis for Pro.

Standard backtests accept one symbol. Multi-symbol and compare runs require Pro. Monthly backtest quotas are measured in submitted research jobs. Compare mode reserves two jobs. A sweep, walk-forward run, robustness run or matrix job consumes one job. All share the same concurrency allowance. Studio previews use a concurrency slot and leave the monthly job allowance intact. A failed operation releases its allowance. API clients can supply `Idempotency-Key` on a backtest POST. A duplicate accepted key receives HTTP 409 with `DUPLICATE_REQUEST`. A failed request can reuse its key for the same input. Reserve and settle operations use PostgreSQL so multiple Node replicas share the same counters. In-process backtest jobs renew their reservations and interrupted reservations expire. Monthly counters reset on the first of each month at 00:00 UTC for both billing intervals.

The AI allowance counts provider dispatches across the account. Cache hits and identical in-flight results within a process share a provider request. Dispatches with an unknown provider outcome count toward usage. Existing token, cost, timeout and concurrency controls still apply. The optional existing Upstash configuration shares the short-window AI rate limiter across replicas. PostgreSQL remains the authority for plan allowances. Monte Carlo has a per-run path limit. Free runs use the basic assumptions. Pro can configure execution stress assumptions. The current ledger gives each account one virtual portfolio. Pro has a configurable quota of 10 for future multiple-portfolio support.

Broker connectivity and automation require an operator to enable their rollout flags after configuring the necessary infrastructure. The existing broker-specific execution safeguards still apply. The application rejects live activation and dispatch. Existing operator procedures remain necessary to manage any positions held externally.

## Database and deployment

1. Deploy the additive migration `node-backend/prisma/migrations/20261223000100_subscriptions/migration.sql` using `npm run db:migrate --prefix node-backend`.
2. Regenerate Prisma with `npm run db:generate --prefix node-backend` and deploy the backend and web frontend.
3. The migration seeds both plans, feature assignments and rollout flags. It adds subscription snapshots, provider event history, usage reservations, overrides, administrative audit history and onboarding profiles. It does not update or delete existing user, strategy, portfolio or research rows.
4. Sign in with an existing verified account and inspect the Subscription tab. The owner role can manage subscriptions in the Admin Dashboard. Owner permissions and page access remain independent of paid access.

The existing database URLs and Prisma naming conventions still apply. The repository has an Android client that continues to use the backend enforcement. Subscription management and onboarding are implemented in the web cockpit.

| Variable | Purpose |
| --- | --- |
| `BILLING_PROVIDER_MODULE` | Optional absolute path to a server-owned Node billing adapter. Leave unset to disable billing endpoints. |
| `BILLING_PRO_MONTHLY_PRICE_ID` | Provider price ID for monthly Pro. |
| `BILLING_PRO_ANNUAL_PRICE_ID` | Provider price ID for annual Pro. |
| `BILLING_RETURN_URL` | Configured HTTPS return URL, usually the deployed `/subscription` page. |
| `REDIS_ENABLED`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Existing optional Redis configuration, also used for the AI rate limit. |

### Billing adapter contract

No payment provider was present in the repository. Checkout runs only when a configured adapter exports `createBillingProvider(env)` and returns a provider with a stable `name` and these async methods.

| Method | Contract |
| --- | --- |
| `checkout({ userId, customerId, priceId, returnUrl, idempotencyKey })` | Create or reuse customer checkout using provider idempotency. Bind customer ownership and the approved price to server-controlled metadata. Return `{ url }`. Prevent multiple simultaneously active Pro subscriptions per account. |
| `portal({ customerId, subscriptionId, returnUrl })` | Create a provider-hosted management session restricted to that customer. Configure permitted prices, interval changes, payment updates, cancellation and downgrade with the provider. Return `{ url }`. |
| `cancel({ customerId, subscriptionId })` | Request cancellation with provider idempotency. Provider policy determines whether cancellation is immediate or at period end. |
| `verifyWebhook(rawBody, headers)` | Use the provider's signature verifier on the raw bytes, with its documented timestamp/replay checks and secret. Return a verified billing snapshot or `null` for a verified irrelevant event. Throw on invalid signature. Use authoritative provider lookups when events are incomplete or out of order. |
| `reconcile({ customerId, subscriptionId })` | Read current state directly from the provider and return a verified snapshot for the same account. Use a stable event ID for an already-known snapshot or an ID in a separate reconciliation namespace. |

Snapshots have `id`, `type`, `userId`, `customerId`, `subscriptionId`, `priceId`, `interval` (`monthly` or `annual`), `state`, `periodEnd` (ISO timestamp), `cancelAtEnd` (boolean) and `revision` (a monotonically increasing, immutable integer revision across snapshots for the customer, including subscription replacements). Adapters must derive the account binding and revision from trusted provider data or durable reconciliation state. Register `POST /api/billing/webhook` with the provider. A processed event and the reflected subscription state commit in the same transaction. The database ignores duplicates and older revisions. A return from checkout grants no entitlement. Reconciliation can be triggered from subscription management through `POST /api/subscription/reconcile`.

| Provider state | Access policy |
| --- | --- |
| `ACTIVE` | Pro through the verified service period. |
| `TRIALING` | Pro through the verified trial period. |
| `PAST_DUE` | Free immediately. Successful provider recovery can restore Pro. |
| `CANCELLED`, `EXPIRED` | Free. Scheduled cancellation normally remains `ACTIVE` with `cancelAtEnd` until the service period ends. |
| Missing subscription or period ended | Free. Saved work remains available and account research export stays available. |

### Changing pricing, quotas or capabilities

- Configure monetary pricing and allowed subscription changes with the provider. Set monthly and annual identifiers in the deployment. When replacing a provider price with existing subscribers, keep resolving the retired price in the adapter until those subscriptions migrate to an approved price or use a staged backend migration to support both identifiers. Keep credentials in the deployment's secret store.
- Use the owner Subscription Administration panel to change plan limits, toggle operational features, or grant or deny a per-user feature for up to 90 days. Updates are audited. Temporary grants never enable a disabled rollout or unfinished capability. Lower limits use current usage and never delete records.
- Add feature keys, labels, implementation statuses and supported quota dimensions in `node-backend/features/subscriptions/catalog.json`. Add feature and entitlement rows via an additive migration. Existing plan assignments are stored in `PlanEntitlement`. To change a feature's minimum plan, update its assignment in a migration and update the catalog's initial assignment and this matrix. Apply the feature entitlement at every API and worker entry point that can execute it.
- A verified account can export owned research and paper-trade records from the Subscription tab. The export endpoints paginate JSON by resource type and enforce ownership with the authenticated account ID.

## Verification

The Node suite includes PostgreSQL integration tests for migration preservation, account permissions, direct API access, ownership isolation, parallel quota use, failed reservations, subscription event ordering, duplicate webhooks, expiry and worker revalidation. The frontend suite covers plan-aware onboarding and locked feature presentation. Run the Node tests with `INTEGRATION_DATABASE_URL` set to a disposable migrated PostgreSQL instance.

Live payment verification, checkout and cancellation require a deployed adapter and provider sandbox testing. Redis distribution requires configured Upstash credentials. Broker rollout requires a supported connection and its existing broker-specific acceptance checks.

API clients can also send `Idempotency-Key` for AI requests. The monthly usage store rejects duplicate provider dispatches across replicas for that authenticated endpoint and operation.

## Railway single-origin deployment

The Railway image builds the dashboard with a same-origin API URL and runs the Node server and its managed Python subprocesses together. Attach a PostgreSQL service with pgvector and a persistent volume. Set `DATABASE_URL` using Railway's private service hostname, and keep the database private.

Configure `FRONTEND_URL`, `BACKEND_URL`, and `CORS_ALLOWED_ORIGINS` to the HTTPS app origin. Set `TRUST_PROXY=true` behind Railway's ingress. Generate unique values for `JWT_SECRET`, `APP_ENCRYPTION_KEY_CURRENT`, `STRATEGY_MASTER_KEY`, and `AI_INTERNAL_GATEWAY_TOKEN` on first deploy and preserve them for upgrades. Leave the billing provider unset and `LIVE_TRADING_ENABLED=false`. Redis is optional. The existing Redis integration uses the Upstash REST interface. Node reaches the internal Python AI gateway over loopback.

Railway runs `prisma migrate deploy` before activating the web service. Inspect the migration logs and check `/healthz` after deployment. For CLI uploads, use an archive of the exact Git commit and set `APP_RELEASE_COMMIT` to its SHA so the running service reports its revision. Prepare the owner account using an operator-controlled password before enabling normal account verification. Do not promote an account by email until its ownership has been established.

The checked-in `.railway/railway.ts` manages only the app's build, health check, and migration hook. Use Node 22 and install the Railway TypeScript SDK with `npm install --no-save --registry=https://registry.npmjs.org railway@3.26.0` from the repository root before running `railway config plan` and `railway config apply`. The app's variables, PostgreSQL service, and volume are managed separately in Railway.
