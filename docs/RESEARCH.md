# How MarketScope computes and records research

[Architecture](../ARCHITECTURE.md) · [Dashboard](SECTIONS.md) · [Catalog and source links](SOURCE-INDEX.md#strategies) · [Improvement priorities](MAINTENANCE.md#verified-findings)

The rules below describe local code and defaults. They are useful for reproducing results and tracing changes. The terminal has no fill or order ledger.

| Output | Input horizon | Calculation owner | Persistence and replay |
| --- | --- | --- | --- |
| Overview | Intraday index bars and chain | `index-overview.mjs` | Quotes saved, panel cached |
| Analysis | Stock and NIFTY daily history, live quote, optional chain | `stock-analysis.mjs` | Underlying prices saved, report on demand |
| FnO Signals | Daily chart and current-month chain | `signal-scanner.mjs`, `market-signal.mjs` | Combined and eligible BTST rows, history snapshots. Replay uses chart only. |
| Cash Signals | Stored daily levels and bulk quotes | `cash-signal-scanner.mjs`, `cash-btst.mjs` | Latest and historical rows, daily replay |
| Intraday Cash | Full quotes, prior local sample and selected five-minute series | `cash-intraday.mjs` | Latest rows and metadata only |
| Strategies | Daily series across the universe, optionally blended | `daily-strategies.mjs`, `strategy-scoring.mjs` | Cached report only. The Cash backtest runs the four Cash Signals strategies. |

## Universe and historical data

1. [csv.mjs](../backend/src/csv.mjs) strips a BOM and handles quoted fields, escaped quotes and CRLF. Case-insensitive required headers are `stock name`, `symbol`, `sector`, `industry` and `fno`. Optional headers are `basic industry`, `business theme`, `business specialization` and `ownership`. Only `yes` after trimming and lowercasing selects FNO. Blank symbols drop out.
2. The [importer](../backend/scripts/import-allowlist.mjs) records the first 16 hex characters of the CSV's SHA-256 digest. `importAllowlist` keeps the last row per symbol, stages the incoming symbols, upserts them and deletes absent classifications plus unmatched current FnO and BTST rows. Retained symbols keep mappings. A partial file can remove manual entries. The import does not perform the full keyed cleanup of `deleteStock`.
3. `runHistory` considers up to 2,000 classifications. It maps missing symbols via a cached NSE master restricted to NSE_EQ/EQ. A capped eight-worker search fallback remembers symbols attempted in this process. The separate `POST /api/fno/resolve` uses exact search for unmapped FNO rows, default 20 and max 30. `GET /api/fno/instruments` returns up to 500 mapped F&O stocks.
4. `computeRangesToFetch` requests the initial interval, an earlier extension if the requested start predates recorded coverage and a later extension after the newest bar when due. Coverage tracks the requested lower bound even when the first candle comes later. Interior gaps and revisions to an already present last date are outside this algorithm. The default start in the scanner and server is July 1 of the current UTC year.
5. `refreshedToday` suppresses redundant checks before 15:45 IST. A pre-15:45 check becomes stale after that time. A previous check before 16:30 can be retried after ten minutes if the latest date is still behind. History processes chunks of 100 with concurrency 20 by default. Calls still share the REST limiter. Worker failures update counts. A chunk rebuilding usable levels can request a fast scan and invalidate history and backtest entries.
6. `ensureInstrumentHistory` fetches one symbol's uncovered ranges without running the entire history worker. This is shared by F&O, index refresh, company history and Analysis. `GET /api/market/history` is a separate dated provider request for a mapped F&O stock or static index. [history.mjs](../backend/src/history.mjs) validates interval and dates, defaults to 15-minute candles over 30 days and sorts normalized tuples oldest first. Minutes 1–15 allow 31 days, hours 1–5 allow 93, daily interval 1 allows 3,660, weekly and monthly require 1. `GET /api/fno/candles` instead reads locally sampled one-minute bars for a mapped F&O stock over 1–1,440 minutes, default 90.

## Cash signals

```mermaid
flowchart TD
  Daily["daily_candle and coverage"] --> Level["buildCashMomentumLevels"]
  Level --> Cache["cash_momentum_level"]
  Cache --> Prepare["Prepare mapped stocks with usable levels"]
  Prepare --> Quotes["Full quotes and NIFTY benchmark"]
  Quotes --> Context["Remove duplicated settled bar when detected, compute sector and market context"]
  Context --> Evaluate["analyzeCashMomentumSnapshot"]
  Evaluate --> Pick["selectCashSignalPortfolio"]
  Pick --> Latest["cash_signal_latest"]
  Latest --> Log["snapshotCurrentSignals"]
  Latest --> Alerts["collectScanAlerts"]
  Latest --> Views["Cash board, watchlist, breadth and XLSX"]
```

**Baseline.** [cash-signal-scanner.mjs](../backend/src/cash-signal-scanner.mjs) reuses JSON if the history date and required fields match. `ensureLevels` reads up to 120 stock bars or 240 benchmark bars. [buildCashMomentumLevels](../backend/src/cash-btst.mjs) normally needs 60 clean candles. The fast scan requires prepared levels and requests bulk quotes for those keys plus NIFTY. It does no per-stock history download. If trade date or price/high/low matches the last settled bar, the scanner can rebuild excluding that bar to avoid counting it twice.

**Context.** `istSessionFraction` uses elapsed time in a 375-minute weekday session with a 0.15 floor and returns 1 outside the window. Volume is projected by session progress. Exchange VWAP falls back to the mean of high, low and close. Cash signals evaluate stock-level price/volume structure and sector breadth independently of Nifty benchmark correlation. Sector rank uses the group average of 35% five-session and 65% twenty-session stock returns. Market points come from the share of universe stocks above EMA50.

**Candidate gates.** Defaults require price ≥ ₹40, median twenty-session turnover ≥ ₹10 crore, daily gain ≤ 6.5% and five-session gain ≤ 15%. The optional earnings exclusion input is not populated by the production scanner. The code flags a results check. These are key checks in addition to common filters and penalties.

| Key and log identity | Main pattern tests |
| --- | --- |
| `BTST` → `CASH_BTST_BREAKOUT` | Break prior ten-session high above EMA20 > EMA50. Daily gain 0.6–6.2%, relative volume ≥1.10, close in at least the 62nd percentile of the range and above VWAP, RSI 48–80, positive five-session relative return. |
| `SWING` → `CASH_SWING_CONSOLIDATION` | Prior five-session range ≤11%, volume ≤1.15 times baseline. Break prior 20-session high with EMA alignment, relative volume ≥1.10, close position ≥62%, RSI 48–80 and positive twenty-session relative return. |
| `TREND` → `CASH_EMA_PULLBACK` | EMA10 > EMA20 > EMA50, rising EMA20, twenty-session return ≥3.5%, 1–10% pullback into the EMA area, restrained volume, RSI 42–74 and close above open and previous high. |
| `RETEST` → `CASH_BREAKOUT_RETEST` | Look back 2–12 bars for a 20-session breakout with ≥1.15 times prior average volume. Require a retest within ±2.5%, lower average retest volume and reclaim above the level, previous high and open with EMA alignment and RSI 44–75. |

**Weights before penalties** come from `CASH_WEIGHTS`. A row's `score` counts checks. Its `rankScore` is the weighted 0–100 value.

| Key | Relative strength | Volume | Candle | Cleanliness | Setup | Sector | Entry | Market |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BTST | 20 | 25 | 20 | 5 | 10 | 5 | 10 | 5 |
| SWING | 20 | 20 | 10 | 10 | 15 | 10 | 10 | 5 |
| TREND | 15 | 15 | 10 | 25 | 10 | 5 | 15 | 5 |
| RETEST | 15 | 20 | 15 | 15 | 15 | 5 | 10 | 5 |

`selectCashSignalPortfolio` pools eligible candidates at or above the configured rank floor (65 by default), sorts by rank then turnover and keeps one per symbol. Per-strategy, sector and total caps default to infinity. Theme breadth is attached for groups with at least three analyses. Clear and save are separate calls. The save batch is transactional. The UI requests 100 rows, snapshot reads 60, alert collection reads 200 and export starts from 500. Different counts are possible without a ranking bug.

For a metric change, follow `buildCashMomentumLevels → hasFreshLevelShape → analyzeFromLevels → selectCashSignalPortfolio → saveCashSignal → latestCashSignals`. Only selected details survive JSON serialization. Update replay inputs, UI signatures, exports and tests as needed. The separate single-stock `analyzeCashBtst` synthesizes the quote from the last daily candle.

## Intraday cash

[runCashIntradayScan](../backend/src/server.mjs) takes prior quotes before ingesting the next full snapshot. It loads mapped levels and screens stocks independently of Nifty benchmark correlation. [cash-intraday.mjs](../backend/src/cash-intraday.mjs) uses two stages.

1. `analyzeCashIntradayQuote` requires usable OHLC and price. It checks turnover, projected relative volume, distance to extremes and VWAP, range position, relative change, previous quote age and book pressure. Defaults include ₹2 crore median turnover when a baseline exists, ₹5 crore traded value, range ≥1.3% and absolute change ≤11%. A recent prior sample can be up to 25 minutes old. Candidate keys are `HOD_BREAKOUT`, `SUDDEN_PUMP`, `VWAP_PULLBACK` and short `LOD_BREAKDOWN`. Ranking combines checks, volume, liquidity, close position, relative change and burst bonus.
2. `scanCashIntradayUniverse` shortlists up to 32 including up to nine shorts. Up to 16 workers retrieve five-minute bars. `analyzeFiveMinuteCandles` uses the first three bars for opening range, EMA9/20, RSI, volume spike, recent returns, compression, VWAP and reference levels. `enrichCandidateWithFiveMinute` can adjust score and upgrade a setup to Sudden Pump. Failed requests retain the first-stage result. Re-sort by rank then traded value and persist up to 25. `saveCashIntraday` replaces rows transactionally. `cash_intraday_meta` is a separate write.

## Daily strategies

The Strategies page is a buy-only pattern library. It uses `listMappedUniverse` and all available daily series. A live blend uses quote OHLC timestamps to replace the matching last bar or append a newer one in memory. A stale quote cannot append an earlier day.

- [strategy-indicators.mjs](../backend/src/strategy-indicators.mjs) implements moving averages, Wilder RSI/ATR, MACD, Bollinger and Keltner bands, directional efficiency, regression, quadratic fitting, swing points and prior extremes. Composite cleanliness uses 30% of the 10-bar score, 45% of 20 and 25% of 40 for series of at least 20 bars. Cleanliness alone conveys no direction.
- [strategy-scoring.mjs](../backend/src/strategy-scoring.mjs) builds 20/60-session stock return percentiles, risk-adjusted momentum and sector statistics. Sector score weights 5/20/60-session internal sector returns 20/35/45%. Market context uses universe breadth above EMA50 (no Nifty benchmark correlation). Context is computed before individual pattern eligibility.
- `checkUniversalEligibility` requires 65 sessions, or 252 in strict mode. Price must be at least ₹20. It rejects gains above 12%, zero-volume days in the prior 20, insufficient turnover or volume, repeated flat price locks and ATR percentages outside 0.7–11% (strict 1–8%). The HTTP turnover floor is ₹10 crore even though the standalone function's default is lower.
- [daily-strategies.mjs](../backend/src/daily-strategies.mjs) builds a shared snapshot and runs each detector. `pushMatch` uses pre-breakout cleanliness for confirmed breakouts, pre-pullback/pre-breakout cleanliness for EMA20 Pullback and Breakout Retest so short dips do not penalize trend cleanliness, and current cleanliness otherwise. Without universe context the standalone evaluator uses `fallbackScoreCandidate`. The scanner uses the full context.
- Score maxima are relative strength 15, volume 15, pattern 20, trend 10, cleanliness 10, sector 10, market 5 and entry 15. Entry uses structural reward/risk and distance from pivot. Levels include stop, targets at 1.5, 2.5 and 4 times risk, structural target and chandelier stop.
- Shared `evaluateCommonPenalties` rejects structural reward/risk below 1.5 after rounding, and can reject stale or upcoming-earnings flags when supplied. RSI above 80 costs five points or ten above 85. Extension above 2.8 ATR and risk above 5% each cost five. The helper accepting a flag does not establish an external event or freshness feed.
- Tiers start at 55 RADAR, 65 WATCHLIST, 75 TRADE_READY, 80 HIGH_CONVICTION and 90 ELITE. `pushMatch` drops REJECTED before request filters. `counts` reflects all passing hits, `byStrategy` keeps 18 per detector, and `topAll` pools the first four per detector, sorts by score then priority, deduplicates symbols and stops at 24.
- [ipo-scanner.mjs](../backend/src/ipo-scanner.mjs) attaches a dynamic `ipo` report to `scanDailyStrategiesUniverse`. Any equity whose explicit `listingDate` or first candle date is strictly later than `anchorDate + 7` days (where `anchorDate` comes from `cash_history_start` or the earliest universe bar) is classified by `ipoYear` (`2025`, `2026`, `2027+`). Eligible IPOs require ≥5 sessions, ₹20+ price, ≤12% day gain, non-zero trailing volume and `minTurnoverRupees`, surfacing all qualifying IPOs within ±20% of their 1st-day candle high (`IPO_DAY1_RANGE`) alongside `IPO_ATH_BREAKOUT`, `IPO_BASE_BREAKOUT`, `IPO_TIGHT_COIL`, `IPO_PULLBACK`, and qualifying standard strategy hits.

### Detector families

The [generated catalog](SOURCE-INDEX.md#strategies) links each detector to its emitted match, tier and automatic floor. The checks below identify where to edit a condition.

| Detector | Distinguishing input or test |
| --- | --- |
| Advanced VCP | Successive contracting swing waves, ATR contraction, volume dry-up and a tight range near breakout. |
| RS New High | Pure stock/sector 20D/60D momentum leadership coiling near its 60D high or breaking out on volume. |
| Stage 2 Breakout | Long moving-average alignment and slope, prior high and participation. |
| EMA20 Low-Vol Pullback | Ordered short EMAs, controlled retracement toward EMA20, drying volume and trigger. |
| Breakout Retest | Strong earlier breakout, quieter return toward pivot and retention of support. |
| Pocket Pivot | Up-volume compared with the highest recent declining-session volume. |
| Power Play | Strong efficient impulse followed by a shallow, lower-volume flag. |
| Enhanced Darvas Box | Range ceiling and floor, repeated touches and proximity to or break of the ceiling. |
| Tight Close | Five-session closing compression and a tight high-low range. |
| BB–Keltner Squeeze | Prior Bollinger bands within Keltner channels, narrow bandwidth and expansion state. |
| Undercut and Rally | Sweep under a prior swing low followed by a strong reclaim with a lower wick. |
| Failed Breakdown | Recent close below support followed by a high-volume recovery above that bar. |
| Advanced Cup & Handle | Prior advance, depth and rim tests, U-shaped quadratic fit, quieter handle and pivot. |
| Gap Continuation | High-volume upside gap and upper-range consolidation. The detector does not verify an earnings event. |
| Sector Rotation Leader | Sector percentile and breadth, stock relative strength and momentum percentile. |
| All-Time High | Compares against the maximum in the available local archive. Its reach depends on coverage. |
| Constant Clean Uptrend | Bullish structure, regression fit, directional efficiency and lack of jagged moves. |
| Ascending Triangle | Flat swing highs and rising lows close to the ceiling. |
| Double Bottom | Two spaced, similarly priced lows and recovery toward the neckline. |
| Rounding Bottom | Prior drop, trough location, recovery, rising right-hand side and green volume close. |
| Candlestick Reversal | Bullish candle pattern after pullback or near support with RSI, close position and volume filters. |

When adding a detector, update the emitter, `BUY_STRATEGY_CATALOG`, `STRATEGY_MIN_CLEANLINESS`, the prior-bar set if appropriate, browser category membership and fixtures. Check both direct evaluation and universe selection. The same pattern name in Cash Signals is a separate implementation.

## FnO and options

1. `scannerUniverse` combines three static indexes and up to 500 mapped F&O stocks. [signal-scanner.mjs](../backend/src/signal-scanner.mjs) clears both current sets, reads optional NIFTY benchmark history once, then reads a current-month chain and daily history sequentially for each instrument. The two requests are paced at 145 ms and a 429 gets one additional attempt after 1.5 seconds, subject to shared client cooldown.
2. [option-analysis.mjs](../backend/src/option-analysis.mjs) normalizes calls and puts, finds the nearest ATM strike and neighboring strikes, raw PCR, proximity-weighted active PCR, volume, OI changes, max pain, ATM straddle range and IV skew. With at least seven rows the wall search prefers strikes within 10% of spot on the appropriate side and falls back to the wider pool. PCR, wall imbalance, weighted OI change and near-ATM imbalance each contribute a signed point.
3. [market-signal.mjs](../backend/src/market-signal.mjs) requires 20 daily closes. Price versus EMA20, EMA5 versus EMA20 and five-day direction form the chart score. A small five-day change is neutral. The EMA50 guard softens some bearish readings. RSI, ATR, volume and normalized trend distance supply context.
4. `buildCombinedSignal` adds chart and option scores. Values ≥2 or ≤−2 produce directional headlines. Higher confidence requires agreement, magnitude ≥3, at least 12 strikes, no blocking wall and no counter-regime short. Rank also considers OI imbalance, wall space, PCR edge and trend. Scanner persistence requires an available combined result before saving either output.
5. `buildBtstSignal` derives a separate three-check option watch. At least two ATM-band strikes must show directional call OI change with compatible net flow and liquidity. CALL needs PCR ≥0.9 and put backing, PUT needs PCR ≤1.1 and call supply. Both need at least 0.75% room to the opposing wall. `saveBtst` skips unavailable and No setup rows.
6. `compactSignalRecord` and the store retain summaries. SQL orders combined rows by confidence, rank, absolute score then recency. `onComplete` snapshots the board, collects alerts and invalidates grouped history and backtest caches. Per-symbol failures can leave a smaller set.

The Overview engine [index-overview.mjs](../backend/src/index-overview.mjs) instead combines intraday EMA9/21 and a volume-weighted or time-weighted anchor with active PCR, OI imbalance and ATM pressure. The [Analysis engine](../backend/src/stock-analysis.mjs) adds Cash momentum and extension checks. Differences between these labels can reflect different horizons, benchmarks and eligibility rules.

## Grading and replay

```mermaid
flowchart LR
  Live["Cash and FnO scan completions"] --> Snap["snapshotCurrentSignals"]
  Manual["Manual snapshot and 15:32 job"] --> Snap
  Snap --> Log[("signal_history")]
  Post["POST backtest"] --> Replay["Cash daily replay / FnO chart proxy"]
  Replay --> Log
  Log --> Grade["gradeSignalHistoryRows"]
  Prices["Daily bars, local opens and latest quotes"] --> Grade
  Grade --> UI["Grouped history"]
  Grade --> Book["Workbook subset"]
  Get["GET backtest"] --> Sim["Target and stop simulation report"]
```

**Identity and time.** `snapshotCurrentSignals` maps Cash labels to history keys, including the legacy Momentum now/building keys. It stores non-Low directional FnO as `FNO_COMBINED` and eligible watches as `FNO_BTST`. Bearish and PUT use BEAR. The snapshot takes the row's scan time when present. Before 09:15 IST and on weekends the store rolls attribution to the previous weekday. Snapshots are upserts, so multiple runs in a day do not form a tick-by-tick log.

**History reads.** `signalHistoryRanked` reconciles day closes from daily candles, filters by strategy, caps legacy Cash labels at 20 each per date and ranks rows per day. `buildGroupedSignalHistory` loads candles from the oldest selected date. `ensureSignalHistoryRecentCandles` checks the latest expected completed weekday using 15:40 IST. With a token, it can ingest full quotes for up to 500 missing keys, then request history for up to 25 remaining keys with ten workers and a two-minute per-key cooldown. A GET can write prices and update day closes.

**Returns.** [gradeSignalHistoryRows](../backend/src/signal-backtest.mjs) takes same-day daily close, stored day close or entry as the base in that order. It measures 1/3/5 later sessions, latest and next-open-to-latest, with up to ten daily progression rows. A sufficiently recent quote can supply latest. The first locally observed minute after 09:15 or a provider open can supply an unfinished session. Missing horizons stay pending. BEAR reverses the sign. A win requires a positive rounded return. Day summaries use displayed rows while overall and strategy summaries use the full graded selection.

**Simulation and replay.**

| Path | Behavior and limits |
| --- | --- |
| GET Cash | Uses 230 calendar days of input at the route, up to 120 recent trades returned, 65 clean bars required, prefilters including five-day gain ≤13%. Simplified context differs from logged replay. BTST simulation uses 2% target, 1.5% stop, two sessions. Other setups use 4.5%, 2.25% and seven or ten sessions. |
| POST Cash | Reads from 340 calendar days before the requested date. `backtestCashSignalsToLog` builds date-indexed historical sector returns and universe breadth above EMA50 (without Nifty coupling), uses prior bars for levels and the session bar as a quote, then applies portfolio selection (`rankScore >= 65`) and writes results. It uses current classification membership. |
| GET/POST FnO | `runFnoStrategyBacktest` uses daily underlying price trend, benchmark and volatility. It cannot replay historical option positioning. It uses ATR-scaled target/stop and up to five sessions. GET returns up to 120 recent trades. POST takes up to 500 recent trades before date filtering and writes them under `FNO_COMBINED`. |
| Simulation versus display | `simulateTargetStop` tests opening gaps first, then gives a stop precedence when both thresholds are reached within a daily bar. The log grades directional underlying price changes. Those numbers do not model execution, costs, option premiums or fills. |

**Interpretation risk.** Replay and observed snapshots share a primary key with no provenance field. Running replay can replace a live observation. The XLSX grading subset also has a shorter candle window than some log views. See [maintenance](MAINTENANCE.md#verified-findings) before changing these contracts.
