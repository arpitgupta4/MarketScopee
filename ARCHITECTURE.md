# MarketScope architecture

MarketScope is a private Indian equities and F&O research terminal. A single Node process serves the browser, collects Upstox market data, runs scans and manages a SQLite database. Broker access is read-only. The local API **does write** settings, stock classifications, pins, prices and signal history. There is no order execution path.

This guide describes the working tree reviewed on 19 December 2026, including files absent from the last commit. It documents implementation behavior. It makes no claim about market performance or current broker limits.

| I need to… | Start here |
| --- | --- |
| Change a screen, filter, chart or export | [All 14 sections and their data flows](docs/SECTIONS.md) |
| Locate a handler or browser caller | [63 method and path pairs](docs/SOURCE-INDEX.md#http) |
| Trace imports or storage | [26 modules](docs/SOURCE-INDEX.md#modules) · [17 tables and their columns](docs/SOURCE-INDEX.md#sqlite) |
| Change how a signal is calculated or graded | [Research engines](docs/RESEARCH.md) · [21 daily strategy detectors](docs/SOURCE-INDEX.md#strategies) |
| Start, test, deploy or investigate a failure | [Operations and improvement priorities](docs/MAINTENANCE.md) · [22 test files](docs/SOURCE-INDEX.md#tests) |
| Carry this map into the next change | [Working instructions](AGENTS.md) · [Index generator](docs/map.mjs) |

## System boundaries

```mermaid
flowchart LR
  Browser["Browser · dist/index.html + app.js + CSS"]
  Launch["npm start / start.py / systemd"] --> Server
  Browser -->|"HTTP · JSON, pages, XLSX"| Server["backend/src/server.mjs"]
  Server -->|"optional Basic auth"| Auth["auth.mjs"]
  Server --> Cache["In-memory responses and in-flight requests"]
  Server --> Schedule["auto-scheduler.mjs"]
  Schedule --> Workers["Cash history and scans · FnO · FII/DII"]
  Server --> Workers
  Server --> News["News scanner"]
  Server --> Studies["On-demand analysis · intraday · strategies · replay"]
  Server --> Client["upstox.mjs"]
  News --> Client
  Workers --> Client
  Client -->|"limited REST"| API["Upstox API"]
  Client -->|"direct download"| Master["NSE master"]
  API -->|"SDK LTPC stream"| Feed["live-feed.mjs"]
  Feed --> Store["storage.mjs · synchronous SQLite"]
  Workers --> Store
  News --> Store
  Server --> Store
  CSV["CSV import CLI"] --> Store
  Store --> DB[("data/marketscope.sqlite")]
  Server --> Export["xlsx.mjs"]
```

The browser uses relative `/api/` URLs. The optional WebSocket ends at the backend. A browser refresh reads server state through HTTP. Browser chart links can open Upstox separately. The HTML also loads Google Fonts. [Static hosting metadata](.openai/hosting.json) describes only `dist/`. Serving that directory alone leaves the API unavailable.

## Repository ownership

| Location | What runs and what belongs here |
| --- | --- |
| [backend/package.json](backend/package.json) and [lockfile](backend/package-lock.json) | ESM, Node ≥22.13.0, built-in HTTP, SQLite and test runner. The direct npm dependency is `upstox-js-sdk`. |
| [backend/src/server.mjs](backend/src/server.mjs) | Composition root. Constructs services at module load, injects callbacks, defines snapshots, HTTP handlers, exports, startup and shutdown. Importing it starts the service. |
| [backend/src/storage.mjs](backend/src/storage.mjs) | Schema, additive migrations, prepared SQL, bulk operations and row translation. All runtime SQLite access goes through `openStore`. |
| [backend/src](backend/src/) | Adapters, validators, analyzers, scanners and scheduling. See [module dependencies](docs/SOURCE-INDEX.md#modules) for the full list. |
| [backend/scripts/import-allowlist.mjs](backend/scripts/import-allowlist.mjs) | Independent CSV import process. Uses the same store as the server. |
| [backend/test](backend/test/) | `node:test` suites with fixtures, mock clients, simulated clocks and temporary stores. |
| [dist](dist/) | Editable HTML, JavaScript and 12 CSS files. No frontend build step. `theme.css` loads last and can override section styles. |
| [start.py](start.py) | Local launcher that checks health, starts a detached service if needed and opens Chrome. Closing the tab leaves the server running. |
| [deploy.sh](deploy.sh) and [deploy](deploy/) | Worktree-based rsync deployment, Ubuntu bootstrap and systemd configuration. |
| `data/`, `backend/.env`, `backend/.marketscope-server.log` | Operational state, secrets and logs. The database includes user-created data. Treat it as durable. |
| [docs](docs/) and [AGENTS.md](AGENTS.md) | Project knowledge and offline index tooling. These files are outside the served application. |

## Startup and lifetime

1. Start from `backend/`. The server resolves `../dist` and the default `../data/marketscope.sqlite` from the **working directory**. `npm start` uses `node --env-file-if-exists=.env src/server.mjs`. See [configuration](docs/MAINTENANCE.md#configuration) before using the template.
2. `openStore` creates the parent directory, enables WAL, NORMAL synchronization and foreign keys, creates tables/indexes, adds missing columns and prepares queries. The server constructs the REST client, feed, three caches, scanners and scheduler.
3. On listen, the optional feed starts, `refreshMarketData` runs asynchronously, scheduling begins and missing chart tokens can trigger an NSE master download. With a token a second check after two seconds starts history work if idle. An initial refresh failure is logged. HTTP can be healthy before market data is ready.
4. Browser bootstrap reads the hash, initializes shared option headers, loads the dashboard, pins, alerts, overview and both signal boards. Two independent five-second timers refresh the dashboard and selected workspace. The [view guide](docs/SECTIONS.md#shared-browser-behavior) covers exceptions and actions that start real jobs.
5. SIGINT, SIGTERM or `POST /api/system/shutdown` stops the scheduler, feed and Cash scanner. Listener close starts after 25 ms. A one-second fallback closes the store and exits. Other outstanding work has no full drain guarantee. A second shutdown request can return 409. The supplied systemd unit restarts the process.

### Market refresh

```mermaid
sequenceDiagram
  participant UI as Startup or refresh button
  participant S as refreshMarketData
  participant U as UpstoxClient
  participant D as SQLite
  participant J as Scanners
  UI->>S: Startup, market/refresh or watchlist/refresh
  par F&O and static indexes
    S->>U: LTP for distinct keys
    U-->>S: Quotes
    S->>D: Ingest then prune unmapped quotes
  and Remaining mapped equities
    S->>U: LTP excluding F&O keys
    U-->>S: Quotes
    S->>D: Ingest
  end
  S->>U: Check missing daily ranges for each static index
  S->>J: Start fast Cash scan and history independently
  S->>J: Start FnO scan if configured and due
  S-->>UI: Counts and current job states
  J->>D: Latest picks and session snapshots
```

The two quote requests run with `Promise.all`. If either fails the rest of this refresh path is skipped, though some quotes may have been written. Each pinned history failure is counted independently. The refresh response does not guarantee completed rankings. Scan callbacks handle snapshots, alerts and selected cache invalidations. The current orphan cleanup also removes static index quotes, as detailed in [verified findings](docs/MAINTENANCE.md#verified-findings).

## Data model and identity

| Identifier | Meaning and joins |
| --- | --- |
| `symbol` | Normalized uppercase classification key. `instrument_allowlist.segment` is `CASH` or `FNO`. The Cash research universe includes both. |
| `instrument_key` | Unique broker identity on `instrument_mapping`. Use the returned `instrument_token` for quote joins when available. Display keys can use different syntax. Mapped F&O stocks are equity underlyings. |
| `upstox_segment` | Exchange segment such as `NSE_EQ`. Some response builders call this `segment`. Use `allowlistSegment` or the original allowlist row when deciding whether options apply. |
| `exchange_token` | Separate identifier for chart links. Fundamentals derive a 12-character ISIN from the instrument key. |
| Static index key | [market-instruments.mjs](backend/src/market-instruments.mjs) declares NIFTY50, BANKNIFTY and SENSEX outside the allowlist. Only the first two have Overview panels. User watchlist pins are unrelated. |
| `session_date` and `trading_date` | Day strings. Session attribution uses IST rules with weekday approximations. Receipt timestamps are milliseconds. Daily writes take the first ten timestamp characters. |

```mermaid
erDiagram
  instrument_allowlist ||--o| instrument_mapping : "symbol FK"
  instrument_allowlist ||--o| watchlist_pin : "symbol FK"
  instrument_allowlist ||--o| cash_signal_latest : "symbol FK"
  instrument_allowlist ||--o| cash_intraday_latest : "symbol FK"
  instrument_mapping o|..o| quote_latest : "instrument key"
  instrument_mapping o|..o{ candle_1m : "instrument key"
  instrument_mapping o|..o{ daily_candle : "instrument key"
  instrument_mapping o|..o| daily_history_state : "coverage"
  instrument_mapping o|..o| cash_momentum_level : "derived levels"
  instrument_mapping o|..o{ news_article : "instrument key"
  signal_latest o|..o{ signal_history : "combined snapshots"
  btst_latest o|..o{ signal_history : "option watches"
  cash_signal_latest o|..o{ signal_history : "Cash snapshots"
  daily_candle }o..o{ signal_history : "grade by key and date"
```

Solid edges are cascading foreign keys. Dashed edges are logical associations or derivations. `app_setting`, `fii_dii_activity` and `fii_dii_sync_state` stand independently. See [migrated schema](docs/SOURCE-INDEX.md#sqlite) for exact field names. Most tables use `WITHOUT ROWID`.

| Storage area | Writers, readers and retention |
| --- | --- |
| Universe and pins | CLI import or Settings adds classifications. Master download, search or manual resolution saves mappings. Pins hold one note and timestamp per symbol. Reimport and explicit deletion have different cleanup behavior. |
| `quote_latest` and `candle_1m` | REST and LTPC both call `ingestQuote`. Last arrival replaces the quote. The first receipt in a minute sets OHLC and later samples update highs, lows, close, count and cumulative volume. These bars reflect local observations. `POST /api/fno/prune` removes bars older than 30 days across keys. No periodic prune is wired. |
| `daily_candle` and `daily_history_state` | Daily OHLCV upserts, coverage, count and last refresh. Reads return ascending series. `saveDailyHistory` also reconciles log day closes. No automatic daily retention window. |
| `cash_momentum_level` | JSON calculated from daily bars, checked by last date and expected fields, reused across fast scans. Intraday and breadth consume related reference values. |
| `cash_signal_latest` and `cash_intraday_latest` | Cash uses selected columns plus `details_json`. Intraday stores `metrics_json` and saves its summary separately. Successful replacements can be empty. |
| `signal_latest` and `btst_latest` | F&O scan clears current rows then writes compact results per symbol. Raw chains and ticks are transient. |
| `signal_history` | Session snapshots and replays upsert on `(strategy, session_date, symbol)`. Current results and the historical log have separate lifetimes. Explicit clear deletes the whole log. |
| News and institutional flows | News keyed by instrument and link, pruned at scan start. One institutional record per trading date plus a singleton backfill flag. |
| `app_setting` | String values keyed by `cash_history_start`, `auto_scan_config` and `cash_intraday_meta`. The last two store JSON. |

Price columns ending in `_paise` generally store rupees multiplied by 100, rounded. Turnover fields explicitly named `_rupees` stay in rupees. Institutional `_crore_paise` fields store **hundredths of a crore**. JSON and API values have their own units. Use `toPaise` and `fromPaise` at the correct boundary.

## HTTP, broker and cache contracts

- The Node HTTP router answers OPTIONS with 204 before checking optional [Basic authentication](backend/src/auth.mjs). All other requests, including HTML and health, pass through it. JSON and workbook responses optionally set one configured origin. The app uses same-origin requests. Static GET/HEAD resolves paths under `dist/` and sends `no-store`. Unknown routes return a JSON 404.
- Normal responses contain `{status: 'success', data}` or `{status: 'error', errors: [...]}`. Local errors use `LOCAL…` codes, unconfigured requests can return 503 and `UpstoxApiError` carries upstream status and errors. JSON body parsing defaults to a 1 MiB limit. The backtest POST catches parse failures and uses defaults. Chart redirects and XLSX downloads bypass the regular envelope.
- [upstox.mjs](backend/src/upstox.mjs) handles Bearer authentication, API envelopes, a 20-second request timeout and one serialized rate reservation queue. Defaults are 20/s, 450/min and 1,900/30 min with 50 ms minimum spacing. An HTTP 429 invokes shared backoff. The two master-download paths use direct fetch, a minimum 45-second timeout and gzip or plain JSON parsing.
- LTP and full quotes batch up to 500 keys. V3 also supplies historical and intraday candles. V2 supplies options, fundamentals, news and institutional activity. The [SDK feed](backend/src/live-feed.mjs) subscribes once at start to static indexes plus up to 5,000 mapped F&O stocks in `ltpc` mode. Its reconnect guard serializes connect attempts and disarms on stop. Changes to mappings do not automatically rebuild this subscription.
- [options.mjs](backend/src/options.mjs) supplies three in-process cache instances. Each shares pending loads by key and retains up to 250 completed entries. TTL is checked by the caller on read. Substring invalidation removes completed entries only. The database persists through restarts. Timers, current job status, alerts, rate windows and these caches reset.

| Cache | Request identity and reuse |
| --- | --- |
| `optionCache` | Chain by key and expiry for 2 s, contracts by key and expiry or all for 10 min. The bulk F&O scanner calls the client directly. |
| `historyCache` | Overview 4 s, historical requests and index fallback 60 s, breadth 10 s, grouped history 5 s, GET backtests 10 min, daily strategy reports 10 min or 5 min for export. |
| `fundamentalsCache` | ISIN, statement type and period for 15 min. Per-resource errors can be cached alongside successes. |

## Scheduling and background work

[auto-scheduler.mjs](backend/src/auto-scheduler.mjs) polls every 30 seconds. Automatic work requires an enabled config and a nonempty token. Its clock uses Asia/Kolkata and excludes weekends. There is no exchange holiday calendar. The defaults below are local program behavior.

| IST window or threshold | Action |
| --- | --- |
| Weekdays 09:15–15:30 inclusive | If idle and due, request Cash every 15 minutes and FnO every 30. Zero disables that interval. |
| From 15:32 | Snapshot both current signal sets. |
| From 15:45 | Request daily history if idle. |
| From 18:30 | Start institutional sync if configured, enabled by default. |

Post-close actions are marked by date **in memory before callbacks run**. Restarting can repeat them. A failed or busy callback may miss its retry that day. Manual scans, startup refresh, Cash history batch callbacks and browser-driven Intraday scans have separate triggers. Disabling the scheduler leaves these paths active.

For feature-specific rules, known inconsistencies and safe checks, continue to [sections](docs/SECTIONS.md), [research](docs/RESEARCH.md) and [maintenance](docs/MAINTENANCE.md).
