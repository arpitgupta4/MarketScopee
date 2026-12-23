# Dashboard and API guide

[Architecture](../ARCHITECTURE.md) · [HTML targets](SOURCE-INDEX.md#views) · [Route and caller links](SOURCE-INDEX.md#http) · [Research rules](RESEARCH.md) · [Tests](SOURCE-INDEX.md#tests)

Use the hash in the first column to find `data-view` and `data-view-page` in [index.html](../dist/index.html). Search [app.js](../dist/app.js) by function name. Paths below include the `/api` prefix. Test names correspond to `backend/test/<name>.test.mjs`.

| Workspace | Browser entry | Main server or store entry | CSS beyond the shared files |
| --- | --- | --- | --- |
| [#overview](#overview) | `loadOverviewIndexes` | `indexOverviewSnapshot` | Shared |
| [#watchlist](#watchlist) | `loadWatchlist`, `togglePin` | `watchlist`, `pinSymbol` | watchlist |
| [#analysis](#analysis) | `loadStockAnalysis` | `stockAnalysisSnapshot` | analysis, fundamentals |
| [#signals](#signals) | `loadSignals` | `createSignalScanner` | Shared |
| [#options](#options) | `loadChain` | `optionChainSnapshot` | Shared |
| [#cash-signals](#cash-signals) | `loadCashSignals` | `createCashSignalScanner` | Shared |
| [#intraday](#intraday) | `loadCashIntraday` | `runCashIntradayScan` | intraday |
| [#strategies](#strategies) | `loadCashStrategies` | `buildDailyStrategyScan` | strategies |
| [#backtest](#backtest) | `loadBacktestView` | `buildGroupedSignalHistory` | backtest |
| [#cash](#cash) | `loadCashSummary`, `searchCash` | `searchCash`, `dailyCandles` | cash-tree |
| [#fundamentals](#fundamentals) | `loadFundamentals` | `fundamentalsSnapshot` | fundamentals |
| [#news](#news) | `loadNews` | `createNewsScanner` | news |
| [#data](#data) | `loadFiiDii`, `loadBreadthHeatmap` | `createFiiDiiScanner`, `computeMarketBreadth` | data |
| [#industry](#data) | `openIndustryView`, `loadIndustryView` | `computeMarketBreadth`, `searchCash` | data |
| [#settings](#settings) | `loadCashHistorySettings`, `loadAutoScanSettings`, `loadStockFields` | `cashHistorySettings`, `autoScheduler`, `addStock`, `deleteStock` | settings |

## Shared browser behavior

- `state` holds selections, data sets, status, filters, alerts, timers and in-memory sets/maps. `viewNames` validates hashes. `openView` changes visibility, rail state, labels and scroll position, uses `history.pushState` and dispatches selected loaders. `hashchange` handles browser navigation. Initializers run at the bottom of the script after HTML loads.
- `api` unwraps JSON or throws the first error, and automatically clears matching entries in the browser `SECTION_MEMORY_CACHE` / `sessionStorage` (`ms_sc_v1:`) on mutations (`POST`, `PUT`, `DELETE`). `cachedApi` provides single-flight deduplication and stale-while-revalidate caching across all sections, while server-side `sectionCache` and `historyCache` deduplicate concurrent reads and invalidate on scans, refreshes, pins and stock changes. `changedRender` skips repeated DOM updates based on a manually selected signature. When adding a field, include it in the signature if its change alone must redraw the view. Use `escapeHtml` for interpolated text. Generated cards rely on delegated handlers for pinning, copying, chart links and Analysis.
- Every five seconds `loadDashboard` reads `GET /api/health`, `GET /api/fno/indexes` and `GET /api/fno/quotes`. The latter reads up to 500 stocks. A separate interval polls only the active Overview, FnO Signals, Cash Signals, log, News, Data or Settings workspace. Intraday can **start scans** every third active tick. Other screens are interaction-driven. A dashboard poll does not itself refresh every watchlist row.
- `/` focuses the relevant search or opens Analysis. Escape closes popovers. Lowercase `r` calls `refreshActiveView` outside inputs. It reads saved results on the two signal boards, performs scans on Intraday and Strategies, and has no Cash research or Fundamentals branch. The top refresh button independently calls `POST /api/market/refresh`.
- `GET /api/health` returns token configuration and decoded expiry metadata, classified counts, feed state, signal freshness, scheduler status and alert metadata. Token expiry is decoded locally without verifying broker acceptance. `GET /api/fno/feed-status` returns the feed status alone.
- `collectScanAlerts` checks up to 200 Cash and 220 FnO rows, excluding low-confidence FnO. Pinned qualifying rows and up to five unpinned top picks per kind enter the alert path. A session, symbol and signal key suppresses repeats. The newest 40 alerts remain in process memory. `GET /api/alerts` accepts an optional millisecond `since`. The browser reads the list initially and when health reports a new timestamp. It can toast and notify the first new item after establishing a baseline, subject to browser permission.

## Overview

`loadOverviewIndexes → renderOverviewVixRange / renderOverviewIndexes → bindOverviewCharts` draws the multi-horizon Nifty expected range panel (Today 1D `VIX / √252`, Expiry `0.85 × ATM Straddle`, DTE-scaled asymmetric Put/Call skew IV, and weekly `VIX / √52` using `NSE_INDEX|India VIX`), two interactive intraday charts, levels and signal summaries. Hover pauses normal chart replacement. Changing interval or expiry forces a render. Dashboard counts include the additional SENSEX index.

`GET /api/overview/indexes` accepts 1, 5 or 15 minute intervals, default 5, and expiry, default `auto`. It tries LTP (including `NSE_INDEX|India VIX`), then stored quotes or session/daily candles for VIX (`computeNiftyVixRange`), resolves the earliest nonexpired contract or `current_month`, and requests candles and chain in parallel for each index. Empty or failed intraday data triggers a six-day historical lookback and selection of the latest available session. Check `sessionMode`, missing chain and quote timestamps before interpreting a panel as live. A 200 response can contain partial results.

**Change checks** — [index-overview](../backend/test/index-overview.test.mjs), option-analysis and history. Exercise missing volume, nearest expiry, fallback candles, hover and interval changes.

## Watchlist

`GET /api/watchlist` joins up to 2,000 classifications with optional mapping, quote, Cash, FnO and BTST rows. `renderWatchlist` searches the loaded list by symbol, name, theme and specialization, filters pins and cycles change sort through descending, ascending and default. Row clicks open Analysis. `POST /api/watchlist/refresh` invokes the full market refresh, including background history and scan work.

`GET /api/watchlist/pins` returns `pins` and enriched `items`. POST to that path accepts `{symbol, note?}`. DELETE uses `?symbol=…`. These operations update `watchlist_pin`, then `refreshPinButtons` synchronizes visible stars. The underlying stock is retained on unpin. `watchSignalBadges` currently recognizes only legacy Cash labels.

**Change checks** — storage and stock-management. Test unmapped stocks, blank prices, pin versus row click, filtering and persistence across reload.

## Analysis

`openStockAnalysis` can prefill the symbol from a card, alert, watch row or heatmap. Autocomplete uses `GET /api/cash/symbols`. `GET /api/analysis` takes `symbol`, `expiry`, `type` and `period`. `resolveCashSymbol` verifies classification and attempts mapping if absent. Stock and NIFTY quotes, both histories, fundamentals and an F&O-only chain load concurrently. A failure can be represented in `quoteError`, `historyError`, `fundamentals` or `options.error`.

The server ingests quotes, uses stored fallbacks and blends timestamped OHLC into copies of up to 260 daily bars. [analyzeStock](../backend/src/stock-analysis.mjs) merges a live candle, evaluates chart, momentum and optional positioning, then produces BUY, SELL or WAIT research labels. Strong upward extension or a nearby active call wall can force WAIT. With no usable chain the chart-only branch can still return a directional label. The payload includes the last 120 chart candles. `renderStockAnalysis` shares the financial renderer, binds the chart and conditionally shows `renderAnalysisOptions`. Opening the full chain forwards symbol and expiry.

**Change checks** — stock-analysis, cash-btst, market-signal and option-analysis. Compare a Cash stock, an F&O stock and isolated missing data for each upstream resource.

## Signals

The FnO board calls `GET /api/signals` (default 24, max 220), `GET /api/btst` (default 24, max input 40) and `GET /api/signals/status` together. `POST /api/signals/scan` returns 202 with current state. Repeated starts during a run reuse that run. `renderSignals` hides Low confidence, splits bullish and bearish cards and applies `signalLimit` per direction. BTST display is capped at 10 per direction. The store independently queries half the requested BTST limit, rounded up, for each side.

The [F&O workflow](RESEARCH.md#fno-and-options) clears prior rows on start and publishes per instrument. A complete status can include failures. Compare `completed`, `succeeded`, `failed` and `lastError` with the saved results. The success count refers to processed setups before UI filtering.

**Change checks** — signal-scanner, market-signal, option-analysis, storage and signal-backtest. Verify one-direction results, partial scans, stale labels and workbook inclusion.

## Options

Option intelligence populates its selector from dashboard stock quotes. `loadChain` calls `GET /api/fno/options/signal` with `symbol` and `expiry`. It sorts strikes, highlights the closest to spot and renders chain rows, combined signal, positioning analysis and BTST checks. In this view `renderAnalysis` means option positioning. The company page uses `renderStockAnalysis`.

The stock options endpoints require a mapped F&O underlying. `GET /api/fno/options/contracts` accepts an optional expiry. `GET /api/fno/options/chain` returns strikes. `GET /api/fno/options/analysis` adds positioning. `/signal` adds daily chart, combined signal, BTST and coverage. The last three require expiry. [validateExpiry](../backend/src/options.mjs) accepts date-shaped strings and current, next or far week/month keywords such as `next_week`. Overview resolves `auto` separately. The single-stock option endpoint omits the scanner's benchmark chart.

**Change checks** — options, option-analysis, market-signal and upstox. Check empty chains, missing previous OI, zero denominators, ATM edges, sorting and selected expiry.

## Cash signals

`GET /api/cash/signals` returns stored picks (default 40, max 100). `GET /api/cash/signals/status` includes nested `scan` and `history`. `POST /api/cash/signals/scan` requests a fast scan and returns 202. The progress UI distinguishes quote batches, reusable levels and history coverage.

`loadCashSignals` filters recognized labels. `renderCashSignals` groups unique winners by BTST, Swing, Trend and Retest, including compatibility labels. A valid scan can select zero stocks. A run awaiting history exits earlier without replacing stored picks. See [Cash scoring](RESEARCH.md#cash-signals) for rank versus check count and differences between the stored, displayed, logged and exported sets.

**Change checks** — cash-btst, cash-signal-scanner, signal-backtest, storage and market-breadth. Trace label changes into watchlist badges, alerts, snapshots, chart analysis and exports.

## Intraday

`GET /api/cash/intraday` reads up to 25 rows, summary metadata and whether a job is running. Entering the page triggers a scan if empty or older than 60 seconds. With auto-refresh on, the visible workspace submits `POST /api/cash/intraday/scan` roughly every 15 seconds, independent of the server scheduler. The POST waits for results and shares an in-flight promise with concurrent callers.

`renderCashIntraday` supports cards and a sortable table. `filteredIntradayRows` applies strategy, minimum relative volume and free text. The optional chime and toast track new Sudden Pump or Fresh HOD Breakout symbol/strategy pairs during the browser session. The section CSV uses those filtered rows. Missing five-minute data leaves the initial candidate in place.

**Change checks** — cash-intraday, upstox and storage. Exercise failed enrichment, fresh versus repeated alerts, both layouts, the auto switch and CSV.

## Strategies

`GET /api/cash/strategies` computes a report from stored daily series on a cache miss. `POST /api/cash/strategies/scan` invalidates existing strategy reports, optionally adds live quotes to working copies when a token exists, runs synchronously within the request and repopulates the same cache. A subsequent GET may show a blended report. `liveBlendedCount` indicates how many series changed. There is no dedicated strategy-results table.

GET query or POST JSON/query fields are `minTurnoverCr` (10–50, default 10), `minCleanliness` (`auto` or 30–90), `minQuantScore` (0–95, default 65) and `strictEligibility` (off by default). `filteredStrategyRows` chooses a specific pattern, the combined list, the best row per symbol in a category, or the dynamic `IPO` view (which segments post-anchor listings by `ipoYear` such as `2026`, `2025`, and future years `2027+`). Sector chips update the search. Category counts can exceed visible rows because the server counts matches before clipping and the browser deduplicates again. [Daily strategies](RESEARCH.md#daily-strategies) maps the 21 detectors and [ipo-scanner.mjs](../backend/src/ipo-scanner.mjs) maps the 4 dedicated IPO setups. Export supports `strategyKey=IPO` or `IPO:YYYY`.

**Change checks** — daily-strategies covers the detector, indicator and scoring modules. Test daily-only and blended input, strict history length, threshold boundaries, category inclusion and export scope.

## Backtest

Hit-Rate & Log displays **stored history**. `loadSignalHistory` requests `GET /api/signals/history` with `strategy` (all, cash, fno or a specific key), `perDay` (20, range 5–250), `maxDays` (45, range 5–90) and comma-separated `expandDates`. `historyReq` discards older responses. Mode/filter changes reset expanded dates. `renderBacktestReport` reads `overall` while `renderSignalHistory` draws summaries and day groups.

| Action | Effect |
| --- | --- |
| Snapshot now | `POST /api/signals/history/snapshot` saves both latest sets using their scan dates. |
| Backtest to log | `POST /api/signals/backtest` accepts `{mode, fromDate}`, defaults to Cash and `2026-12-01` and upserts records, then the browser reloads history. |
| Clear log | `DELETE /api/signals/history` clears **all** strategies and dates, independent of visible filters. |
| Standalone report API | `GET /api/signals/backtest` accepts `mode` and `lookback` (35, range 10–90). Returns a simulation report without logging trades. The screen's button uses POST. |

**Change checks** — signal-backtest and storage. Read [grading and replay](RESEARCH.md#grading-and-replay) before comparing UI, replay and workbook. Use a temporary database for mutation tests.

## Cash

Cash research starts with `GET /api/cash/summary` for counts and up to 12 theme chips. `GET /api/cash/search` accepts `q` and `limit` (30, max 60, UI requests 40). It matches symbol, company, sector, industry, basic industry, theme, specialization and ownership. Exact symbol, theme and specialization receive priority. `renderCashTree` adapts the hierarchy and `cashTreeOpen` tracks expansion. The tree covers the returned subset.

`showCashCompany` uses the local row and `GET /api/cash/history?symbol=…`. Already mapped stocks get an incremental refresh attempt and up to 2,000 daily candles with coverage and a possible `refreshError`. A request counter protects against stale chart responses. The separate `GET /api/cash/btst` can resolve a mapping and fetches LTP alongside history. Its analysis uses the final daily bar. The tree does not call it.

**Change checks** — storage, stock-management, cash-signal-scanner and cash-btst. Test repeated classifications, missing mapping, rapid selection and cached history after provider failure.

## Fundamentals

`GET /api/cash/symbols?q=…` is also used by Analysis and stock deletion. It searches symbol prefixes and company names (default 10, max 15). `GET /api/fundamentals` accepts `symbol`, `type` (consolidated or standalone) and `period` (yearly or quarterly). The server validates the ISIN and loads profile, ratios, income, balance sheet, cash flow, shareholdings, corporate actions and competitors. Type applies to statements. Period applies to income. Each resource can carry its own error.

`renderFundamentals` accepts a target container so the same renderer serves two pages. Keep partial results usable and preserve section-specific units.

**Change checks** — upstox and stock-analysis. Check both containers, incomplete statements, missing ISIN and type/period cache separation.

## News

`GET /api/news` searches symbol, company or heading (100 by default, max 250, UI requests 150). `GET /api/news/status` supplies progress. `POST /api/news/scan` returns 202. [news-scanner.mjs](../backend/src/news-scanner.mjs) prunes articles older than seven days at scan start, groups distinct mapped NSE equity keys by 30 and pages up to 100 pages of 100 articles per group. It paces pages and batches. A failed run can leave earlier pages stored. `safeNewsLink` accepts HTTP(S) article links.

**Change checks** — news-scanner, storage and upstox. Verify duplicate links across equities, page counts, retention and search after a partial scan.

## Data

`GET /api/data/fii-dii` reads the local series from `from` or the current April fiscal start calculated in UTC. The UI also reads `GET /api/data/fii-dii/status`. An empty idle series triggers one automatic `POST /api/data/fii-dii/sync` per browser state. Manual sync and the post-close job also start this worker.

[fii-dii-scanner.mjs](../backend/src/fii-dii-scanner.mjs) requests FII and DII in parallel, starts from tomorrow, merges by IST date and walks backward toward **2026-04-01**. After the completion flag is set, it takes one rolling window and keeps newer dates. It treats absolute amounts below one million as crore and otherwise divides by ten million. The store calculates net flows on read. Check this unit heuristic if the feed changes.

`GET /api/data/breadth` joins classifications, quotes, level bases and current Cash signals. [market-breadth.mjs](../backend/src/market-breadth.mjs) treats moves within ±0.05% as unchanged. It splits themes on semicolons or vertical bars and returns up to 80 industries, 36 themes and 30 sectors, with sorted stock lists, leaders and latest/five-session institutional context. Heat uses breadth, average daily move and signal counts. Tile clicks open the standalone `#industry/<Name>` page (`openIndustryView` / `loadIndustryView`, with `/api/cash/search` fallback if `stocks` is absent) rendering Cash-Signal-styled cards with left/right swipe (`touchstart`/`touchend`, `pointerdown`/`pointerup`, horizontal `wheel`), `‹ Prev`/`Next ›` buttons and arrow keys; leader clicks open Analysis.

**Change checks** — fii-dii-scanner, market-breadth, storage and upstox. Check missing sides, rolling windows, fiscal boundaries, multi-theme stocks and partially priced groups.

## Settings

| Panel | Requests and persistence |
| --- | --- |
| History | GET/PUT `/api/settings/cash-history` reads coverage or saves `{startDate}` after calendar and future-date validation. Save and backfill additionally POSTs `/api/cash/history/backfill` (202). Changing the start date keeps existing history. |
| Automation | GET/PUT `/api/settings/auto-scan` reads status or patches `enabled`, `cashIntervalMinutes` (0/5/10/15/30/60), `fnoIntervalMinutes` (0/15/30/60), `syncFiiDiiAfterClose` and `browserAlerts`. Unknown intervals fall back to current values. Notification permission belongs to each browser. |
| Add stock | `GET /api/settings/stock-fields` supplies suggestions. `POST /api/settings/stocks` requires `symbol`, `displayName`, `sector` and `industry`. Optional `segment`, `basicIndustry`, `businessTheme`, `businessSpecialization` and `ownership`. Symbols allow 1–30 letters, digits, ampersands and hyphens after uppercasing. Duplicate returns 409. A 201 can report an unmapped row and `mappingError`. |
| Delete stock | `DELETE /api/settings/stocks?symbol=…` runs transactional cleanup including prices, history, news, pins and signals. Review `removedRows`. The handler invalidates matching cache keys. Aggregate reports may still be cached. |
| Stop service | `POST /api/system/shutdown` returns 202 if accepted. The page clears both timers. See [process lifetime](../ARCHITECTURE.md#startup-and-lifetime) for systemd behavior. |

**Change checks** — auth, auto-scheduler, stock-management and cash-signal-scanner. Verify invalid input, user edits during polling, partial mapping and deletion rollback on a disposable store.

## Exports and chart links

`exportSignals` calls `GET /api/signals/export` with a scope. Despite several button IDs ending in `-csv`, Cash, FnO, Strategies and Hit-Rate buttons download XLSX. Intraday has a separate local CSV handler. The header defaults to `all` outside those four XLSX contexts. Cash and FnO freshness flags can prompt before export.

| Scope | Actual content |
| --- | --- |
| `cash` | Up to 500 recognized Cash records, giving breakout labels priority. |
| `fno` | Up to 220 combined records before excluding Low confidence, plus up to 40 BTST watches. |
| `hitrate` | Cash and FnO sheets separately graded from up to 2,000 history rows each, with up to 60 candles per key. |
| `strategies` | `strategyKey` selects `byStrategy` or `topAll`. Server-side thresholds carry over. Browser text and category filtering are absent. |
| `all` | Cash, FnO and HitRate. The latter grades up to 2,000 combined log rows and limits detail to 500. |

`exportWorkbook` owns selection and columns. [xlsx.mjs](../backend/src/xlsx.mjs) writes typed cells, escaped XML, widths, styles, relationships, CRC32 and deflated ZIP entries. Response headers carry a filename, data date and Cash/FnO stale flags. `upstoxChartUrl` builds a direct external chart link if the exchange token exists. Otherwise `GET /api/chart?symbol=…` may sync tokens and return a 302 using token or mapped key.

**Change checks** — xlsx and signal-backtest. Check filenames, sheet selection, row counts, numeric cell types, missing values and stale-data confirmation.
