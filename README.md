# MarketScope

**Live Portfolio Demo:** **[https://arpitgupta4.github.io/MarketScopee/](https://arpitgupta4.github.io/MarketScopee/)** *(sanitized read-only market archive hosted on GitHub Pages — zero live broker credentials required)*

MarketScope is a full-stack Indian equities (NSE Cash & F&O) market-data terminal, multi-strategy quantitative scanner, and local walk-forward backtesting workstation. It runs as a self-hosted Node.js (`>= 22.13`) + SQLite (`node:sqlite` WAL) application connected to read-only Upstox APIs on a workstation or cloud VM, and includes a static browser-demo mode for instant portfolio/interview walkthroughs.

> **Security notice:** All broker tokens stay strictly server-side in `backend/.env`. Live credentials, personal databases (`data/*.sqlite*`), `.deploy.env`, SSH keys, and logs are excluded via `.gitignore` and are never uploaded or exposed to browser code.

---

## Why MarketScope Was Built

Retail and quant traders typically jump across disconnected screeners, option-chain sheets, chart websites, and CSV logs—without unified relative-strength filters, historical validation, or control over rate limits. MarketScope consolidates the entire workflow into one low-latency workspace:

1. **Multi-horizon Market Context:** Live Nifty 50 / Bank Nifty / Sensex / India VIX intraday tracking (`VIX/√252`, `0.85× ATM Straddle`, DTE-scaled Put/Call Skew IV, `VIX/√52`) alongside FII/DII institutional flows and 58-industry market breadth.
2. **Precomputed Low-Latency Scanning:** Incremental SQLite OHLCV storage avoids re-downloading covered history; daily strategy levels (`cash_momentum_level`) allow scanning ~1,500 equities in just 3 bulk quote batches.
3. **Explainable Quantitative Engines:** Explicit, auditable scoring across Cash Swing/BTST, 5-minute Intraday 15m ORB, 21 Daily Pattern Detectors with multi-horizon Chart Cleanliness (`C10/C20/C40`), and F&O Combined OI + Trend signals.
4. **Integrated Signal Validation:** Automated EOD snapshots and zero-API historical replay grade forward performance (`+10% / -7%`, `Close -> Today`, `Next Open -> Today`) and generate multi-sheet `.xlsx` reports natively via `zlib`/CRC32.

---

## Architecture & Repository Map

```text
MarketScope
├── backend/
│   ├── src/
│   │   ├── server.mjs               # HTTP API, static server, response cache & orchestrator
│   │   ├── storage.mjs              # Built-in node:sqlite (WAL) persistence & queries
│   │   ├── upstox.mjs               # Rate-limited Upstox REST v2/v3 client
│   │   ├── live-feed.mjs            # Upstox MarketDataStreamerV3 WebSocket manager
│   │   ├── auto-scheduler.mjs       # IST market-hours scanner & EOD snapshot scheduler
│   │   ├── index-overview.mjs       # Intraday index analytics & multi-horizon VIX/Straddle ranges
│   │   ├── option-analysis.mjs      # PCR, Max Pain, OI walls, IV skew & implied move
│   │   ├── cash-btst.mjs            # 3 Cash Swing/BTST strategies & overlap ranking
│   │   ├── cash-intraday.mjs        # Two-stage 15m ORB (5m candle) intraday scanner
│   │   ├── daily-strategies.mjs     # 21 buy-side daily pattern & reversal detectors
│   │   ├── strategy-indicators.mjs  # Wilder ATR/RSI, quadratic curvature & Cleanliness v2
│   │   ├── strategy-scoring.mjs     # 100-pt cross-sectional quant ranker & R-targets
│   │   ├── market-signal.mjs        # FnO daily trend + option-chain directional engine
│   │   ├── stock-analysis.mjs       # Single-stock deep analysis (chart + fundamentals + OI)
│   │   ├── signal-backtest.mjs      # Walk-forward Cash/FnO signal replay & grading engine
│   │   ├── market-breadth.mjs       # Industry / Theme / Sector breadth + stock cards aggregator
│   │   ├── fii-dii-scanner.mjs      # Fiscal-year FII/DII cash flow incremental sync
│   │   ├── news-scanner.mjs         # 7-day NSE news fetcher (30-key batches, 45 req/min)
│   │   ├── xlsx.mjs                 # Dependency-free multi-sheet XLSX ZIP writer
│   │   └── auth.mjs, csv.mjs, history.mjs, options.mjs, market-instruments.mjs, ...
│   ├── scripts/
│   │   ├── import-allowlist.mjs     # CSV universe importer (Sector/Industry/Theme/F&O)
│   │   └── export-demo-snapshot.mjs # Sanitized JSON snapshot exporter for GitHub Pages
│   └── test/                        # 87 automated unit tests (node:test)
├── dist/                            # Buildless SPA frontend (vanilla JS/HTML/CSS + SVG charts)
│   ├── index.html, app.js, theme.css, *.css
│   ├── demo.js                      # Lazy-loaded GitHub Pages static API shim
│   └── demo/                        # 20 sanitized JSON snapshots for the live demo
├── deploy/                          # Oracle Cloud Ubuntu systemd service & bootstrap scripts
├── .github/workflows/pages.yml      # Auto-deploys dist/ to GitHub Pages on push to main
└── docs/                            # Technical map, sections, research rules & source index
```

### Engineering & Performance Highlights
- **Two-Tier Caching:** Server-side in-memory `sectionCache` & `historyCache` (single-flight request deduplication + automatic mutation invalidation) paired with browser RAM LRU (`160` entries) + `sessionStorage` Stale-While-Revalidate (`SWR`) for instant tab switching.
- **Zero-Build Frontend:** Fast vanilla ES modules + inline SVG charting without bundler overhead; responsive 3-column card UI shared consistently across signals, strategies, intraday, and industries.
- **Static Portfolio Mode (`?demo=1` / `github.io`):** `api()` lazily imports `dist/demo.js` only on GitHub Pages or `?demo=1`, enabling interactive strategy filtering, searches, chart inspection, session `★` pinning, and `#industry` swipe navigation with zero server cost and zero cold starts.

---

## Dashboard Sections (Point-to-Point)

1. **Overview (`#overview`)**
   - Tracks **Nifty 50**, **Bank Nifty**, **Sensex**, and **India VIX** (`NSE_INDEX|India VIX`) live prices alongside interactive 1m / 5m / 15m intraday index charts.
   - Computes **multi-horizon Nifty 50 1σ expected ranges**: **Today 1D (`VIX / √252`)**, **Expiry `0.85 × ATM Straddle`**, **DTE-scaled Put/Call Skew IV**, and **Weekly (`VIX / √52`)**.
   - Resolves nearest active option expiry and calculates S1/S2 support walls, R1/R2 resistance walls, PCR, and intraday index signals (with 6-day historical fallback outside live hours).

2. **Watchlist (`#watchlist`)**
   - Joins up to 2,000 allowlisted NSE equities with live LTPC/close quotes and active Cash/FnO signal badges.
   - Supports **Starred Focus Pins** (`watchlist_pin`), symbol/theme/sector search, `% Change` sorting, and one-click refresh.

3. **Analysis (`#analysis`)**
   - Single-stock deep-dive blending live intraday data into 260 daily candles alongside Nifty benchmark RS, company fundamentals (consolidated/standalone), and F&O option chain (when F&O-enabled).
   - Outputs an explainable `BUY`, `SELL`, or `WAIT` research verdict with chart S/R levels, ATR/RSI, EMA20 extension, and OI wall proximity.

4. **FnO Signals (`#signals`)**
   - Scans mapped F&O underlyings + pinned indexes sequentially (rate-limit paced), combining **daily chart trend** with **current-month option chains**.
   - Separates **Higher/Moderate** Bullish & Bearish setups from **Option BTST Watches** (`CALL` / `PUT`); card clicks copy symbol, **Analyse** opens `#analysis`, and **Chart** links directly to Upstox via `exchange_token`.

5. **Option Intelligence (`#options`)**
   - Strike-by-strike Call/Put option chain across selectable weekly/monthly expiries (`current_month`, `next_week`, etc.) with COI, OI, IV, Greeks (`Δ`), Active/Weighted PCR, Max Pain, Expected Move (`ATM straddle`), OI walls, and BTST checklist.

6. **Cash Signals (`#cash-signals`)**
   - Runs a 3-batch bulk quote scan across ~1,500+ NSE Cash equities against precomputed `cash_momentum_level` records.
   - Ranks non-duplicate setups across **3 Swing/BTST strategies**, enforcing priority `Swing > BTST > Pullback`.

7. **Intraday Cash (`#intraday`)**
   - Two-stage **15-Minute Opening Range Breakout (15m ORB)** scanner in the **5-minute timeframe** (auto-refreshes every **5 minutes** when enabled).
   - Separates **Top Picks · Trade Ready (`4–5/5`)** from **Watchlist & Forming** setups, with sortable Table view and CSV export.

8. **Strategies (`#strategies`)**
   - Daily timeframe, **buy-only** pattern library running **21 detectors** across stored OHLCV history (with optional live-session quote blend).
   - Filters by Category (`Pre-breakout & Coils`, `Breakouts & Leaders`, `Pullbacks & Reversals`, **`IPO`**), Quant Score (`55+` to `85+`), multi-horizon Chart Cleanliness (`Auto`, `40%+` to `75%+`), and Flexible/Strict universe rules (`₹10 Cr+` turnover floor).
   - **Dynamic IPO Scanner (`backend/src/ipo-scanner.mjs`):** Automatically classifies post-backfill listings (`2025`, `2026`, and any future `2027+` year) from `>= 5` trading sessions onward, surfacing all liquid IPOs within **`±20%` of their 1st-day candle high** (`Near Day-1 High (±20%)`) alongside year-by-year pills (`All IPOs`, `2026`, `2025`, ...) and `IPO High Breakout`, `IPO Base Breakout`, `IPO Tight Coil`, and `Post-IPO Pullback` setups.

9. **Hit-Rate & Log (`#backtest`)**
   - Captures live snapshots (`Snapshot today`) and runs local zero-API historical backtests (`Backtest to log`) from any chosen start date.
   - Grades **Day Close -> Today Close**, **Next Open -> Today Close**, `+1D / +3D / +5D`, daily return pills, and **`+10% Target / -7% Stop / > +3% Next-Open Gap Skip`** bracket outcomes, with multi-sheet **Cash + FnO** `.xlsx` export.

10. **Cash Research (`#cash`)**
    - Classification tree (`Sector -> Industry -> Basic Industry -> Theme -> Specialization`), theme chips, and 2,000-candle daily history inspection.

11. **Fundamentals (`#fundamentals`)**
    - Cached (15-min TTL) Upstox company profile, key ratios, P&L (`yearly`/`quarterly`), balance sheet, cash flow, shareholdings, corporate actions, and peers by ISIN.

12. **News (`#news`)**
    - Fetches 7-day headlines across mapped NSE equities in rate-safe 30-key batches, searchable by symbol/company/headline, and feeds the Intraday News Catalyst score.

13. **Data (`#data`) & Industry Cards (`#industry/<Name>`)**
    - **Industry, Theme & Sector Cards:** Cash-Signals-style rotation cards showing advancing/declining counts, `1D AVG`, `5D AVG`, green breadth %, and clickable top movers. Clicking any tile opens its dedicated **`#industry/<Name>`** stock-cards view with left/right swipe navigation (touch, trackpad horizontal scroll, arrow keys, `‹ Prev`/`Next ›`).
    - **FII / DII Activity:** Daily NSE institutional buy/sell/net cash flows (in ₹ Cr) with fiscal-year incremental backfill.

14. **Settings (`#settings`)**
    - Configures history backfill start date, **Auto-Scan Scheduler** (NSE Mon–Fri `09:15–15:30 IST`, EOD `15:32 IST` snapshot, post-close FII/DII sync, browser alerts), custom stock add/delete, and safe background task shutdown.

---

## Strategy Logic (Point-to-Point)

### A. Cash Signals — 3 Strategies (`backend/src/cash-btst.mjs`)

- **Common Filters:**
  - Price `>= ₹50` and 20D avg daily turnover `>= ₹10 Cr`.
  - Stage-2 alignment: `Close > EMA50 > EMA200`.
  - Pure stock momentum & price structure (no Nifty correlation / Nifty regime dependency).
  - Not overextended: `Close <= 1.10 * EMA20` and `Daily Gain < 8%`.
  - Portfolio rules: Minimum `rankScore >= 65`; overlap resolved as **`Swing > BTST > Pullback`**; 14-day per-`(symbol, strategy)` cooldown during historical backtest.

1. **Swing — Base Breakout (`CASH_SWING_CONSOLIDATION`)**
   - Prior 15-session range tightness `(HH15 - LL15) / LL15 <= 14%` with `Prev 5D Avg Volume < 20D Avg Volume`.
   - Breakout: Green close `> Prior 15D High` in top 35% of range (`CLV >= 65%`) on `RVOL >= 1.5x`; stop `min(LL5, Today Low)` skipped if `> 7%`.
2. **BTST — Strong Close (`CASH_BTST_BREAKOUT`)**
   - Strong close thrust: `Daily Gain >= +3.0%`, `RVOL >= 1.5x`, and close in top 25% of range (`CLV >= 75%`), with bonus weight on `HH10` / VWAP break.
3. **Pullback Buy — EMA Dip & Retest (`CASH_EMA_PULLBACK`)**
   - Uptrend (`EMA20 > EMA50`, rising `EMA20`, `20D Return >= +5%`, `Cleanliness >= 50`), controlled 5D dip `3%–8%` off `HH10` touching `<= 1.015 * EMA20` on dry volume, closing `> Yesterday High` & `> Open` with stop `<= 7%`.

### B. Intraday Cash — 15-Min ORB Breakout (`backend/src/cash-intraday.mjs`)

- **Universe (`Long-Only`):** `LTP >= ₹100`, 20D avg/median turnover `>= ₹100 Cr`, `ADR >= 2.8%`, `Close > EMA50`, opening gap `+0.5%` to `+4.0%`, `LTP > VWAP` (no Nifty correlation gate).
- **15m ORB Window (`09:30–10:45 IST`):** `ORH`/`ORL` set from `09:15–09:30` (three 5m candles). Triggers when a 5m bar closes `> ORH` and `> VWAP` on `>= 2.0×` median 5m volume; breakouts after `10:45 IST` are rejected.
- **Risk & Exits:** Stop at closer of `ORB Low` or `VWAP` (`<= 1.5%` max distance); scale out `1/3` at `+2.0%`, `1/3` at `+3.5%`, trail `1/3` under prior 5m low; flags 45-min `< +0.75%` stalls; 5-pt score (`News`, `Gap > Prev High`, `Sector >55% > VWAP`, `>= 2.5× Vol`, `>= 90% of 52W High`).

### C. FnO Signals — 2 Strategies (`backend/src/market-signal.mjs`, `option-analysis.mjs`)

1. **FnO Combined Setup (`FNO_COMBINED`):** Blends Chart Score (`-3` to `+3`) with Option Score (`-3` to `+3` from Active PCR, OI walls, proximity-weighted OI change, and near-ATM flow); downgrades counter-trend shorts and caps conviction (`wallBlocked`) within `< 0.6%` of active walls.
2. **FnO Option BTST Watch (`FNO_BTST`):** Triggers `CALL`/`PUT` watches only when ATM OI unwinding/writing (`>= 2` strikes), active PCR, and wall headroom (`>= 0.75%`) align.

### D. Daily Strategies — 21 Buy-Side Detectors (`backend/src/daily-strategies.mjs`)

- **Eligibility & Cleanliness (`0–100`):** `>= 65` daily bars (`>= 252` Strict), `Price >= ₹20`, `Turnover >= ₹10 Cr`. Cleanliness weights `0.30*C10 + 0.45*C20 + 0.25*C40` (`Cn = 45*R² + 35*Efficiency + max(0, 20 - SpikePenalty)`), enforcing `BullishTrend` and strategy-specific floors (`35%–70%`). Cross-sectional RS, sector breadth, and market breadth are computed purely across the stock universe without Nifty benchmark subtraction.
- **100-Pt Score:** `RS (15) + Volume (15) + Pattern (20) + Trend (10) + Cleanliness (10) + Sector (10) + Market (5) + Entry/Risk (15) - Penalties`.
- **21 Patterns:** `Advanced VCP`, `Enhanced Darvas Box`, `Tight Close Accumulation`, `BB–Keltner Squeeze`, `Rounding Bottom Uptrend`, `Ascending Triangle`, `Double Bottom`, `RS New High`, `Stage 2 Breakout`, `Pocket Pivot Accumulation`, `Power Play / High Tight Flag`, `Advanced Cup & Handle`, `High-Volume Gap Continuation`, `Sector Rotation Leader`, `All-Time High Breakout`, `Constant Clean Uptrend`, `EMA20 Low-Volume Pullback`, `Breakout Retest`, `Undercut and Rally`, `Failed Breakdown Reclaim`, and `Candlestick Reversal`.

---

## Prerequisites & Local Real-Time Setup

- **Node.js `>= 22.13.0`** (uses built-in `node:sqlite` and `node:test`)
- **Upstox Analytics Token** (read-only market-data token from Upstox Developer / Analytics console)
- *(Optional)* Python 3 if launching via `start.py`

### 1. Install & configure environment
```bash
cd backend
npm ci
cp .env.example .env
```

Edit `backend/.env` (never commit this file):
```env
UPSTOX_ANALYTICS_TOKEN=paste_your_upstox_analytics_token_here
DASHBOARD_ORIGIN=http://127.0.0.1:8787
HOST=127.0.0.1
PORT=8787
UPSTOX_LIVE_FEED_ENABLED=true
```
- Remove any blank `MARKETSCOPE_DB_PATH=` line to use `data/marketscope.sqlite`, or provide an explicit `.sqlite` path.
- When hosting outside `127.0.0.1`, set `MARKETSCOPE_AUTH_PASS` to enable HTTP Basic Auth.

### 2. Import stock universe (first-time empty database)
```bash
cd backend
npm run import:allowlist -- --source /absolute/path/to/classification.csv
```
*(You can also add/delete individual stocks inside **Settings**.)*

### 3. Run locally
```bash
cd backend
npm start
# Or from repo root (detached server + opens Chrome on macOS):
python3 start.py
```
Open **http://127.0.0.1:8787/** (or **http://127.0.0.1:8787/?demo=1** to preview the static resume demo locally).

---

## Upstox Verification & Daily Workflow

1. **Verify Token Status:** Check the sidebar feed indicator or `GET http://127.0.0.1:8787/api/health` (`configured`, `tokenExpiresAt`, `tokenDaysLeft`, `tokenExpired`, mapped counts, `liveFeed`).
2. **Map F&O Symbols:** Run `POST /api/fno/resolve?limit=20` for any unmapped F&O underlyings.
3. **Backfill Cash Daily History:** In **Settings -> Daily-cache start date**, set your start date (e.g. `2025-01-01`), click **Save date**, then **Backfill missing history**.
4. **Sync News & FII/DII:** Click **Fetch 7d news** in `#news` and open `#data` to sync FII/DII & Market Breadth.
5. **Run Backtest & Export:** Open **Hit-Rate & Log**, pick a start date, click **Backtest to log**, and export multi-sheet `.xlsx` workbooks.

---

## GitHub Pages Resume Demo & Oracle Cloud Deployment

### GitHub Pages Static Demo (`https://arpitgupta4.github.io/MarketScopee/`)
`.github/workflows/pages.yml` automatically deploys `./dist` to GitHub Pages on pushes to `main`. To refresh the sanitized demo snapshots from your local SQLite archive:
```bash
cd backend
npm run demo:export
```
In GitHub repository **Settings -> Pages**, set **Source** to **GitHub Actions**.

### Oracle Cloud / Ubuntu `systemd` Deployment
```bash
./deploy.sh --host ubuntu@<VM_IP> --key ~/.ssh/your.key
sudo bash /opt/marketscope/deploy/bootstrap-oracle.sh --with-tailscale
```

---

## Verification & Docs

From the repository root (`/usr/local/bin/node` on macOS if default PATH Node fails):
```bash
node --test backend/test/*.test.mjs
node --check dist/app.js
node docs/map.mjs --check
```

Deep technical documentation: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/SECTIONS.md](docs/SECTIONS.md) · [docs/RESEARCH.md](docs/RESEARCH.md) · [docs/MAINTENANCE.md](docs/MAINTENANCE.md) · [docs/SOURCE-INDEX.md](docs/SOURCE-INDEX.md)
