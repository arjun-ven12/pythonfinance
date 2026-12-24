# Deployment, acceptance, activation and rollback

Current implementation evidence: [remaining-blocker repair](remaining-blockers-repair.md)
and [original six-defect verification](critical-autonomous-repair.md).
The six reproduced re-audit defects are repaired; real account and deployed runtime
acceptance remain required. This repair sprint adds no database migration.

## Deployment (no live activation)

1. Back up the existing PostgreSQL database and record the current release.
   Use a database with `vector`; preserve existing data and encryption keys.
   Never regenerate the encryption/strategy keys of an existing installation.
2. Review `render.yaml` and `deploy/Dockerfile`. These package Node 22 and
   Python 3.12 together and serve the existing React application separately.
   The blueprint leaves live trading disabled and does not provision OpenD.
   The container build and Render deployment have not been executed here.
3. Set backend `DATABASE_URL`, `JWT_SECRET`, `APP_ENCRYPTION_KEY_CURRENT`,
   `STRATEGY_MASTER_KEY`, `AI_INTERNAL_GATEWAY_TOKEN`, `FRONTEND_URL`,
   `CORS_ALLOWED_ORIGINS`, `BACKEND_URL`. Preserve existing provider/news/AI
   settings needed by the scanner and pre-trade checks. Keep
   `LIVE_TRADING_ENABLED=false`, `MOOMOO_DEFAULT_TRD_ENV=SIMULATE` initially.
4. Set frontend `VITE_API_BASE_URL` to the HTTPS backend origin. Use HTTPS
   custom domains under the **same parent domain**, such as
   `trade.example.com` and `api.example.com`, for existing SameSite=Lax cookies.
   Different `onrender.com` service domains are not a substitute. Set the
   production CSP `connect-src` to the actual backend HTTPS/WSS origin after
   domain assignment; the blueprint permits HTTPS/WSS during initial setup.
5. Run the pre-deploy command `npx prisma migrate deploy` from `node-backend`.
   All execution intents, leases, fills and risk baselines live in PostgreSQL.
   Container-local JSON and `/tmp` are disposable debug/cache files. No data
   migration should be skipped to get startup working.
6. Deploy, then check `GET /healthz`: database available, live gate false.
   Log in with an existing verified owner account. Confirm Broker Center loads,
   access controls work, and unrelated dashboard pages remain accessible.
7. Set external monitoring on `/healthz`, execution reconciliation age, critical
   execution events and alert deliveries. Configure and verify the existing
   Telegram destination if immediate external notifications are required.
   Check delivery, not merely creation of a dashboard alert.

PostgreSQL leases/advisory locks coordinate execution across replicas. Redis is
an optional shared market-data cache, **not** the order lock. To use the existing
Upstash provider set `REDIS_ENABLED=true`, `UPSTASH_REDIS_REST_URL` and
`UPSTASH_REDIS_REST_TOKEN`, then verify its diagnostics in Market Data Cache.
Native Render Redis TCP URLs are not interchangeable with Upstash REST URLs.
Redis availability was not tested against an external service in this run.

## Private OpenD and account checks

Run the official Linux OpenD on an always-on supported host, logged into the
correct Moomoo entity/account. Keep its XML configuration, Appdata and private
keys outside the repository. Complete broker-required login/2FA manually.
Use a Render private service in the same workspace/region, or an independently
validated private network connection to the OpenD host. The standard app container
contains the SDK, **not** the proprietary OpenD daemon or a VPN.

Use the private service address on port 11111. For a local daemon bind loopback;
for a separate private service bind only the required private interface. Do not
create a public OpenD web service, publish its TCP/telnet port, or forward it over
the public internet. A private IP check is enforced by the bridge but does not
replace firewalling, authentication and secure network configuration.

In Broker Center save provider MOOMOO, Python bridge transport, private host/port,
exact security firm, market, REAL environment and the **actual discovered account
ID**. Store the trading-password MD5 in the encrypted broker-secret mechanism.
It is passed to `unlock_trade(password_md5=...)`; it is sensitive credential
material and must never be printed or committed. Changing broker identity or
endpoint after configuration invalidates the policy fingerprint.

A read-only probe is provided. Run from a host with private OpenD access:

```bash
# broker-probe.json contains host, port, market, securityFirm, accountId,
# currency and symbols, e.g. market-prefixed US.AAPL. No passwords in this file.
# Supply MOOMOO_TRADING_PASSWORD_MD5 through your secret manager/environment.
timeout 60s python-engine/.venv/bin/python python-engine/moomoo_readiness.py \
  < /private/broker-probe.json > /private/broker-probe-result.json
```

This reads actual account identity, unlock, permissions, cash/buying power,
positions, current/history orders/deals, available SDK types, fees and quotes.
It does not submit any order and always reports `realBrokerVerified=false`.
Fees remain explicitly unavailable if the broker does not supply them. They are
stored at order level; unknown fill commissions are never fabricated as zero.
Only US/USD or SG/SGD long securities are supported by this execution policy.
No automatic FX, margin leverage, shorting, options or assumed linked OCO.

## Paper activation and actual soak

1. Select Internal Paper. Activate owned, tested strategy versions in Strategy Lab.
2. In the execution console choose PAPER_AUTONOMOUS, permitted symbols/markets,
   strategy allowlist and explicit risk limits. Save disabled configuration, then
   activate. The existing five-minute scanner and background workers are started
   and recovered from persistent state. The existing strategy logic is retained.
3. Verify fresh executable market data is available under the configured age limit
   (default 15 seconds; at most 60 seconds). Delayed five-minute Yahoo bars may
   fail this limit. Do not increase limits to disguise stale data. Missing required
   news/pre-trade coverage may also block unattended entries.
4. Confirm automatic entries, native paper ledger protection exits, next-cycle
   operation, actual restart recovery, and alerts in the deployed environment.
5. Run the deployed read-only monitor for the actual duration, protecting the
   authenticated cookie as a secret:

```bash
# SOAK_API_COOKIE is 'trading_access=...' from the operator's authenticated session.
# SOAK_API_BASE_URL is the backend HTTPS origin.
SOAK_REPORT_PATH=/private/paper-market-soak.json \
  node node-backend/scripts/monitor-paper-soak.cjs 86400000
```

Keep the monitor and application alive for at least 24 actual hours, spanning
real trading activity. It fails on suspension, stale reconciliation, critical
execution events, or absence of a complete entry/exit with external data. Review
scanner/decision/order evidence and deployment-restart behavior as well. If the
session expires, rerun with a valid authenticated session; no duration is invented.
The fast `scripts/paper-soak.cjs` uses fixture prices and a disposable integration
DB. It exercises actual Python fills and the immutable ledger, and **cannot**
satisfy live acceptance regardless of requested duration.

## Real-account acceptance (requires separate explicit authorization)

No acceptance orders were submitted during implementation. An authorized operator
must perform and retain the following on the exact account/market and release,
using the official broker application/SDK or a separately approved acceptance run:

| Signed check | Required evidence |
| --- | --- |
| brokerConnection | OpenD login/unlock, disconnect and re-login observations |
| accountIdentity | Actual acc_id, REAL environment, active account and currency |
| marketPermissions | Trading and quote entitlements for allowed securities |
| freshMarketData | Exchange timestamps, bid/ask, halt, tick and lot fields |
| nativeStop | Real accepted GTC stop, trigger/quantity and recovery visibility |
| partialFills | Actual partial entry/stop/exit fills and remaining quantities |
| cancelReplace | Acknowledged stop resize/cancel, late-fill race and no oversell |
| timeoutRecovery | Unknown send resolved by stable remark/order ID, no blind retry |
| restartRecovery | OpenD and app restart with existing real orders/positions |
| reconciliation | Broker fills, cash, fees, currency and held quantity match |
| paperSoak | Completed real-feed paper soak report and supporting events |

Do not mark mocks, synthetic acceptance claims from tests, or the read-only probe
as real acceptance. Use a dedicated account with no unmanaged trades/positions
when initially activating. Resolve all acceptance positions/orders before platform
activation. Account-specific STOP availability must be established in reality;
SDK enum presence alone is not account acceptance.

On this release also retain evidence for delayed OpenD resolution exceeding the
five-second risk-validation lifetime: no new entry or MARKET exit may reach the
mutation SDK after its signed deadline. Check warm and cold Python/OpenD latency;
slow setup must fail closed. Verify an authorized multi-lot SELL fills the exact
aggregate quantity, attributes each child fill to its entry, and keeps the approval
incomplete after a rejected/partially cancelled allocation. Test disconnect/restart
without duplicate child orders, preserving native stops on remaining shares.

## Signed activation (separate deliberate step)

1. Generate the operator key **offline**, once; never place the private key in
   Render, the frontend, the repository or app settings:

```bash
umask 077
openssl genpkey -algorithm ED25519 -out /private/operator.pem
openssl pkey -in /private/operator.pem -pubout -out /private/operator-public.pem
```

2. Save the desired LIVE_SUPERVISED policy in the execution console. Accept the
   disclosed entry-fill-to-stop interval, application-monitored targets and market
   exit slippage/outage limits. Download activation input (`execution-status.json`).
   Policy changes invalidate existing signatures. The policy pins broker identity.
3. Archive real acceptance artifacts in restricted storage. Create an evidence JSON
   document with `accountId`, deployed `revision`, `realBrokerVerified:true`,
   `checks` mapping every table key to `PASSED`, `artifacts` mapping every key to
   nonempty retained evidence-reference arrays, and `paperSoak` containing the
   actual completed report (`status:PASSED`, `externalMarketFeedVerified:true`,
   `actualDurationMs>=86400000`). The signature is an operator attestation; software
   cannot prove that a human's external evidence is truthful.
4. Only with explicit operator approval, set Render `LIVE_OPERATOR_PUBLIC_KEY` to
   the public PEM and `LIVE_TRADING_ENABLED=true`. Keep the private key offline.
   Confirm runtime `RENDER_GIT_COMMIT` equals the accepted release. This deployment
   gate alone does not activate an account; existing signatures are revision-bound.
5. Download fresh activation input for the saved policy and sign offline:

```bash
node node-backend/scripts/sign-live-activation.cjs \
  /private/execution-status.json /private/acceptance-evidence.json \
  /private/operator.pem /private/activation.json \
  'ACTIVATE LIVE_SUPERVISED ACTUAL_ACCOUNT_ID' 3600000
```

6. Paste the signed document into the console and activate. Activation requires
   matching user/account/mode/policy/revision, completed evidence, and successful
   current broker reconciliation. Each supervised entry requires a separate
   explicit real-money confirmation for exact quantity/account/limit/protection.
7. For LIVE_AUTONOMOUS, stop new entries, close/reconcile outstanding positions and
   orders before changing the configuration, save its separate allowlist/limits,
   and repeat the signature/activation procedure with
   `ACTIVATE LIVE_AUTONOMOUS ACTUAL_ACCOUNT_ID`. It cannot inherit a supervised
   signature. Operator authorizations expire (1 minute to 24 hours); renewal is
   explicit. Expiry suspends entries and application mutations. Native stops remain
   broker-held; targets require the application and valid authority to be online.

## Monitoring, recovery and rollback

Startup reconciliation and generation/lease checks precede every new entry.
Prepared exits recovered after restart revalidate broker holdings, sellable shares,
quote freshness, halts and the exchange session before submission. Native stop
resizing stays pending until confirmed by a fresh broker snapshot.

The console shows environment, mode, authority, capital, positions/exposure, risk
utilization, orders/fills, stop status, performance, events and last reconciliation.
Live monitoring wakes every 15 seconds; it is not a latency guarantee. Entries use
LIMIT/DAY; stops use STOP/GTC. After an entry fills the app submits/adjusts its native
stop. For a monitored target it cancels the entry remainder, confirms stop
cancellation and reconciles sellable quantity before the market exit. Strategy SELL
signals and explicit partial reductions use this same sequence and restore a native
stop on remaining shares. The console discloses market execution for reductions. No native atomic
bracket is claimed. Outages/halts/slippage can prevent protection or target execution.

- **Emergency stop:** click the console stop control. This persists SUSPENDED,
  blocks new entries, requests cancellation of remaining entries when authority and
  broker state permit, and preserves native stops. It does not liquidate holdings.
  Use an explicitly confirmed Close or Reduce action (exact share quantity), or
  manage the account in Moomoo if
  the application/broker connection cannot verify safe execution.
- **Unknown mutation:** do not retry manually by creating another intent. Restore
  private connectivity, click Reconcile and inspect stable client IDs/order IDs.
  Absence from a broker response is not proof of non-submission. Unresolved cases
  remain suspended and need broker/operator investigation.
- **Rejected stop:** inspect the account immediately. The console's explicit Repair
  stop action can retry only after clean reconciliation. It does not bypass unlock,
  account pinning, signed authority or the mutation budget. Unknown stops cannot
  be retried this way. Failed target exits restore stops and suspend target retries.
- **Unexpected cash activity:** investigate broker statements first. With execution
  suspended, an owner can POST `/api/execution/acknowledge-cash` with
  `{"confirmation":"ACKNOWLEDGE CASH ACTUAL_ACCOUNT_ID"}` using the existing
  authenticated cookie, CSRF token and permitted Origin. It records a funding
  adjustment, preserves prior trading loss in adjusted equity baselines, and does
  not reactivate trading. Position/fill mismatches still fail reconciliation.
- **Deployment rollback:** stop entries and confirm cancellation/protection first.
  Roll back application code to a schema-compatible release; do not drop execution
  tables, reset intents, erase leases, or restore an old DB over active orders.
  A different release invalidates the live signature and requires acceptance and
  a new authorization. Keep `LIVE_TRADING_ENABLED=false` if taking the app offline;
  first manage native protection directly at the broker because the disabled app
  cannot perform even risk-reducing live mutations.
- **DB/OpenD outage:** no new entries can pass leases/reconciliation. Public health
  covers DB, while the execution console/events cover account readiness. Restore
  dependencies and reconcile before explicit reactivation. A green `/healthz`
  alone does not mean live trading is ready.

Official references: [OpenD setup](https://openapi.moomoo.com/moomoo-api-doc/en/opend/opend-cmd.html),
[unlock](https://openapi.moomoo.com/moomoo-api-doc/en/trade/unlock.html),
[place order](https://openapi.moomoo.com/moomoo-api-doc/en/trade/place-order.html),
[fees](https://openapi.moomoo.com/moomoo-api-doc/en/trade/order-fee-query.html),
[historical deals](https://openapi.moomoo.com/moomoo-api-doc/en/trade/get-history-order-fill-list.html),
[Render Docker](https://render.com/docs/docker),
[Render private networking](https://render.com/docs/private-network).
