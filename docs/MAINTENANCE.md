# Operating and improving MarketScope

[Architecture](../ARCHITECTURE.md) · [Dashboard](SECTIONS.md) · [Research engines](RESEARCH.md) · [Source index](SOURCE-INDEX.md)

## Local workflow

Use Node ≥22.13.0. Run the service from `backend/` because default paths depend on the working directory. On the reviewed Mac, `/usr/local/bin/node` is v22.14.0 and works. The Homebrew binary first on PATH failed to load `libsimdjson.33.dylib`. The following check uses the working binary without changing the machine's configuration.

```sh
# From the repository root on this Mac
/usr/local/bin/node --check dist/app.js
/usr/local/bin/node --test backend/test/*.test.mjs
/usr/local/bin/node docs/map.mjs --check
```

On a machine with a working default Node, use `node` and `(cd backend && npm test)`. The map generator only needs Node built-ins and local source. It creates and removes its own temporary SQLite directory. Run `node docs/map.mjs` to regenerate [SOURCE-INDEX.md](SOURCE-INDEX.md). The generator looks for the current static route, import, DOM and call syntax. Revisit the matcher when changing those conventions. It cannot infer indirect calls, filter semantics, job side effects or the intent of a new feature. Review the prose and diagrams separately.

### Starting a new installation

1. In `backend/`, install the locked dependencies with `npm ci` on a fresh checkout. Check that the lockfile, imported modules and frontend styles actually exist. The working tree reviewed here contains substantial untracked source.
2. For a new configuration use [the environment template](../backend/.env.example). Preserve any existing local file. Remove the empty `MARKETSCOPE_DB_PATH=` line to select the default, or specify an explicit path. Configure the broker token in the server environment when market access is required. The template enables the live feed. Set it to false to collect REST snapshots only.
3. A new empty database has no classification universe. Add stocks in Settings or populate it with a complete [classification CSV](RESEARCH.md#universe-and-historical-data). The importer replaces membership. For an existing installation, check the target and take a consistent backup before a replacement import. The importer reads the process environment without loading `.env` via its npm script. For a custom path, pass the same explicit `MARKETSCOPE_DB_PATH` to the importer and service.
4. From `backend/` use `npm start` or `/usr/local/bin/node --env-file-if-exists=.env src/server.mjs`. Visit [the default local dashboard](http://127.0.0.1:8787/). Starting against the regular database can immediately populate prices, run jobs and write history.
5. Alternatively `python3 start.py` from the root checks the fixed loopback URL on port 8787, prefers `/usr/local/bin/node`, waits up to 30 polling attempts and opens Chrome. The detached service appends to `backend/.marketscope-server.log`. The probe sends no authentication. Custom address, port or enabled Basic auth can cause a false startup failure.

For an empty, disposable local smoke test, start in `backend/` with a separate loopback port. This example skips the env file, uses SQLite in memory and leaves the broker token empty.

```sh
HOST=127.0.0.1 PORT=18787 MARKETSCOPE_DB_PATH=:memory: \
  UPSTOX_ANALYTICS_TOKEN='' UPSTOX_LIVE_FEED_ENABLED=false \
  node src/server.mjs
```

Expect an initial token warning. Check `/api/health`, `/api/watchlist` and `/api/signals/history` on that port. A fresh store is empty. Use Ctrl+C in the same foreground process. Keep fixture activity separate from the owner's service. The public instrument master path can still fetch data if unmapped symbols are introduced and mapping is requested.

## Configuration

Values here reflect source defaults when omitted. The template sets some options explicitly. Never paste a populated env file into documentation, logs, test fixtures or browser code.

| Name | Source default and impact |
| --- | --- |
| `HOST`, `PORT` | `127.0.0.1`, `8787`. The HTTP listener has no built-in TLS. |
| `DASHBOARD_ORIGIN` | Unset. If set, emits one origin on JSON and workbook responses. The template uses port 4173. |
| `MARKETSCOPE_AUTH_USER`, `MARKETSCOPE_AUTH_PASS` | User defaults to admin. A nonempty password enables Basic auth. All authorized clients use the same database and controls. |
| `MARKETSCOPE_DB_PATH` | Absent selects `../data/marketscope.sqlite`. A blank string bypasses the nullish fallback. |
| `UPSTOX_ANALYTICS_TOKEN` | Absent leaves authenticated provider calls unconfigured. Local reads and configuration can still work. |
| `UPSTOX_LIVE_FEED_ENABLED` | Only the literal `true` starts the WebSocket. |
| `CASH_SIGNAL_CHUNK_SIZE` | History chunk size 100, clamped to 1–250. |
| `CASH_SIGNAL_HISTORY_CONCURRENCY` | History workers 20, clamped to 1–40. |
| `CASH_SIGNAL_MASTER_FALLBACK_LIMIT` | Individual mapping fallback attempts per run 30, clamped to 0–30. |
| `CASH_SIGNAL_MIN_PRICE` | ₹40. Some replay prefilters separately hard-code 40. |
| `CASH_SIGNAL_MIN_MEDIAN_TURNOVER` | ₹100,000,000. The Cash replay paths also read this value. |
| `CASH_SIGNAL_MIN_SCORE` | 65. Current browser copy hard-codes 65. |
| `CASH_INTRADAY_MIN_MEDIAN_TURNOVER` | ₹20,000,000 for the intraday baseline. |
| `CASH_INTRADAY_MIN_VALUE` | ₹50,000,000 intraday traded value. |
| `NEWS_REQUESTS_PER_MINUTE` | 45, clamped to 1–45, in addition to the shared REST limiter. |

The history lower bound, scheduler settings and last intraday summary are database settings. Changing the environment does not reset them.

## Deployment

[deploy.sh](../deploy.sh) reads `.deploy.env` for `DEPLOY_HOST` and `DEPLOY_SSH_KEY` or accepts `--host` and `--key`. `DEPLOY_REMOTE_DIR` is evaluated before the file is sourced. The service and bootstrap assume `/opt/marketscope`. Check all three locations before changing paths.

- The script normally runs local tests, then rsyncs selected backend source, scripts, package files, template, `dist/` and `deploy/`. It uses the current filesystem, including untracked files. Rsync uses `--delete` for managed paths. Tests, docs and local installed dependencies are outside the normal upload.
- The usual deploy preserves remote credentials and data. `--with-env` explicitly replaces the remote secret file. `--with-db` stops the remote service and replaces its database including removal of old WAL/SHM files. A local SQLite `.backup` is used if the CLI exists. A plain main-file copy can omit WAL changes. Verify a recoverable backup of both databases before replacement.
- [bootstrap-oracle.sh](../deploy/bootstrap-oracle.sh) performs one-time privileged host setup, installs utilities, configures timezone, can add swap, checks Node major version, installs production dependencies, provisions the unit and sudoers entries, and optionally installs Tailscale or Caddy. Check the exact Node minor separately. It enables the service. Optional proxy installation still requires configuration.
- [marketscope.service](../deploy/marketscope.service) reads the backend env file and starts Node in the backend directory. It uses `Restart=always` after five seconds. A UI shutdown can therefore be followed by restart. Normal deployments reinstall dependencies if the lock hash changes or modules are absent, then restart an installed unit and check systemd status. Active status alone does not verify credentials or scan completeness.

## Verified findings

The checks below used synthetic rows in `openStore(':memory:')` and a mocked provider response. They describe existing behavior. No production fix was applied during mapping.

| Priority | Evidence and impact | Suggested change and regression check |
| --- | --- | --- |
| 1 · Log integrity | [History upsert](../backend/src/storage.mjs#L699) replaces the same strategy/date/symbol. Two sample writes with entry prices 100 and 101 returned one row at 101. The [backtest handler](../backend/src/server.mjs#L1419) writes chart-only FnO replay under the same key as live combined signals. Cash replay shares live identities too. | Record provenance separately or isolate replay runs. Preserve existing rows as unknown origin where it cannot be inferred. Prove replay cannot replace observed data and that log and export filters identify their populations. |
| 2 · Missing index quotes | [F&O refresh](../backend/src/server.mjs#L801) calls [orphan cleanup](../backend/src/storage.mjs#L453) after ingest. In a temporary store all three static quotes were deleted because they lack equity mappings. Another feed or Overview fetch can later restore some of them. | Exempt the configured static keys while removing genuine orphans. Test the three indexes, a mapped equity and a removed equity together with the live feed off. |
| 3 · Throttle handling | [requestEnvelope](../backend/src/upstox.mjs#L78) converts a missing Retry-After header to zero. A mocked 429 called `backoff(0)`. The normal rate windows still apply. | Handle missing and blank values before numeric conversion. Define behavior for HTTP dates, zero, malformed and numeric headers. Assert timing with a fake clock shared across concurrent requests. |

### Additional review priorities

These are source-level observations and possible changes. Their operational frequency was not measured.

| Area | What to verify or improve |
| --- | --- |
| Reproducibility | At review time much of `backend/src`, the lockfile, tests, deploy tooling and CSS were untracked. A fresh checkout of the last commit cannot reproduce the current terminal. Review source inclusion separately from the staged database removal. The template's empty DB path and different importer env handling also warrant a fresh-install test. |
| Results during failure | The FnO board clears before its first result. Cash clears before entering the save transaction. A failed run can lose the prior set. Test injected failures and consider preserving a last complete snapshot while reporting progress. |
| Session and coverage rules | July 1 of the current year falls in the future during January–June. Strict Strategies requires 252 bars. Weekday clocks ignore exchange holidays. The 15:32 snapshot, 15:40 completion cutoff and 15:45 history refresh have distinct purposes. Test first-half dates, Mondays, holidays and same-date corrections. |
| Cache consistency | A live Strategies POST shares a cache key with daily GET and workbook export. History batches invalidate grouped history and backtest entries without clearing every aggregate. Deletes match key fragments. Check stale results after edits, backfill and an in-flight load. |
| UI consistency | `watchSignalBadges` handles only two older Cash names. Several labels embed default thresholds. `changedRender` can miss changed fields outside a signature. Use a shared label/key contract and exercise the new four-strategy set across boards, history, alerts and XLSX. |
| Runtime load | Bulk SQLite reads, per-symbol daily writes that reconcile history, full-universe scoring and XLSX compression are synchronous in one process. Measure event-loop latency and request counts before moving CPU-heavy work to workers. Multiple active Intraday tabs can trigger extra scans. |
| Export comparability | The workbook grades up to 60 candles per key while grouped history loads from its earliest selected session. Old next-day values can differ. Compare a history longer than 60 sessions and consider sharing a tested grading query. |
| Boundaries and testing | `server.mjs` combines construction, HTTP, jobs and reports. `app.js` combines state, rendering and events. Extract the app factory or a domain at a time behind existing APIs. Add route tests and browser checks before large changes. A malformed backtest body currently falls back to a write with defaults. |

## Change checklist

| Change | Trace before editing | Verification |
| --- | --- | --- |
| Add a view | Navigation, shell, `viewNames`, `openView`, state, loader, renderer, event delegation, keyboard handlers, timer and CSS order | Direct hash, browser history, keyboard navigation, failure and empty states, narrow viewport and duplicate requests |
| Add a stored metric | Source adapter → calculation → SQL or JSON → read projection → API → render signature → card and workbook | Missing values, units, round trip on fresh and existing schema, XLSX column alignment |
| Add a signal | Detector, portfolio selection, label and key maps, SQL history filters, alerts, breadth, badges, history mode, replay and export | Positive and negative fixtures, ties, no winners, duplicate symbols, future-data isolation |
| Change upstream calls | `upstox.mjs`, injected scanner callbacks, key normalization, limiter, TTL and invalidation | Mock batching, partial failure, timeout, cooldown, unavailable token and request deduplication |
| Change persistence | CREATE plus existing-store migration, prepared statements, foreign keys, delete/import semantics and indexes | Temporary new database, copied historical schema, rollback, rerun migration and regenerate source index |
| Change automation | Scheduler config, scan busy checks, startup and UI triggers, status and shutdown | Simulated IST clock across session boundaries, restart, disabled settings, busy and failed callbacks |

## Verification record

On 19 December 2026, Node 22.14.0 passed 85 tests across 22 files. An isolated authenticated loopback process using an in-memory database and no broker token served the static root and 28 JSON GET operations. The smoke check also exercised 401 responses, OPTIONS, sample stock creation, pinning, deletion, all five XLSX response signatures and shutdown. The initial unconfigured-token warning was expected.

The check did not exercise a real Upstox connection, a full live trading session, visual browser interaction, the operational database, remote deployment or workbook rendering. Existing automated tests primarily target module behavior. The source index checks structure and cannot replace behavioral tests.
