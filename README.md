# MarketScope

> **Live Portfolio Demo (GitHub Pages):** **[https://arpitgupta4.github.io/MarketScopee/](https://arpitgupta4.github.io/MarketScopee/)** *(uses sanitized read-only historical/snapshot data — zero live credentials)*

Private Indian equities (NSE Cash & F&O) market-data terminal, quantitative strategy scanner, and local backtesting workstation powered by Node.js (`>= 22.13`), built-in SQLite, vanilla JS/HTML/CSS (`dist/`), and read-only Upstox APIs.

> **Security notice:** All broker tokens stay strictly server-side in `backend/.env`. Live credentials, personal databases (`data/*.sqlite*`), and logs are excluded via `.gitignore` and are never included in this repository or sent to browser code.

---

## Dashboard Sections (Point-to-Point)

1. **Overview (`#overview`)**
   - Tracks **Nifty 50**, **Bank Nifty**, **Sensex**, and **India VIX** (`NSE_INDEX|India VIX`) live prices alongside interactive 1m / 5m / 15m intraday index charts.
   - Displays **multi-horizon Nifty 50 1σ expected ranges** computed from **Today 1D (`VIX / √252`)**, **Expiry `0.85 × ATM Straddle`**, **DTE-scaled Put/Call Skew IV**, and **Weekly (`VIX / √52`)**.
   - Resolves nearest active option expiry and computes S1/S2 support walls, R1/R2 resistance walls, PCR, and intraday index signals; falls back cleanly to stored 6-day historical bars outside live hours.

2. **Watchlist (`#watchlist`)**
   - Joins up to 2,000 allowlisted NSE stocks with live LTPC/close quotes and active Cash/FnO signal badges.
   - Supports grid or table layout, **Starred Focus Pins** (`watchlist_pin` table), symbol/theme/sector search, % change sorting, and one-click refresh.

3. **Analysis (`#analysis`)**
   - Single-stock deep-dive blending today's live candle into up to 260 daily candles alongside Nifty benchmark RS, company fundamentals (consolidated/standalone), and F&O option chain (when F&O-enabled).
   - Emits an explainable `BUY`, `SELL`, or `WAIT` research verdict with chart support/resistance, ATR/RSI, extension checks, and OI wall proximity.

4. **FnO Signals (`#signals`)**
   - Scans mapped F&O underlyings + pinned indexes sequentially (rate-limit paced) combining **daily chart trend** with **current-month option chains**.
   - Splits **Higher/Moderate** Bullish & Bearish setups separately from **Option BTST Watches** (`CALL` / `PUT`); excludes `Low` confidence from the active board.
   - Clicking a card copies the symbol; clicking **Analyse** opens `#analysis`; clicking **Chart** opens the external Upstox TradingView chart via `exchange_token`.

5. **Option Intelligence (`#options`)**
   - Displays full strike-by-strike Call/Put option chain for any F&O stock across selectable weekly/monthly expiries (`current_month`, `next_week`, etc.).
   - Highlights ATM strike, COI (Change in OI), IV, Greeks (`Δ`), Active/Weighted PCR, Max Pain, Expected Implied Move (`ATM straddle`), OI walls, and BTST checklist.

6. **Cash Signals (`#cash-signals`)**
   - Runs a fast 3-batch bulk quote scan across ~1,500+ NSE Cash equities against precomputed daily indicators (`cash_momentum_level`).
   - Ranks non-duplicate setups across **3 Swing/BTST strategies**, enforcing priority `Swing > BTST > Pullback`.

7. **Intraday Cash (`#intraday`)**
   - Two-stage **15-Minute Opening Range Breakout (15m ORB)** scanner in the **5-minute timeframe** (auto-refreshes every **5 minutes** when enabled).
   - Stage 1 screens full quotes for pre-open gap-up, liquidity, ADR, Nifty/Sector VWAP context; Stage 2 fetches live 5m candles to verify breakout, stop risk, and 5-point score.
   - Uses grid cards (matching Cash Signals) separated into **Top Picks · Trade Ready (`4–5/5`)** and **Watchlist & Forming**, plus a sortable Table view and CSV export.

8. **Strategies (`#strategies`)**
   - Daily timeframe, **buy-only** pattern library running **21 detectors** across stored OHLCV history (with optional live-session quote blend).
   - Filters by category (`Pre-breakout & Coils`, `Breakouts & Leaders`, `Pullbacks & Reversals`), quant score (`55+` to `85+`), multi-horizon Chart Cleanliness (`Auto`, `40%+` to `75%+`), and Flexible/Strict universe eligibility (`₹10 Cr+` turnover fixed floor).

9. **Hit-Rate & Log (`#backtest`)**
   - Stores live snapshots (`Snapshot today`) and runs zero-API local historical backtests (`Backtest to log`) from any chosen start date.
   - Evaluates forward performance on **Day Close -> Today Close**, **Next Open -> Today Close**, `+1D / +3D / +5D`, daily return pills, and **`+10% Target / -7% Stop / > +3% Next-Open Gap Skip`** bracket outcomes.
   - Paginates UI to latest 25 session tables (with **Show older sessions**) while grading up to 365+ sessions cleanly into summary cards and multi-sheet **Cash + FnO** `.xlsx` exports.

10. **Cash Research (`#cash`)**
    - Interactive classification browser grouped by Sector → Industry → Theme → Specialization with quick theme chips and up to 2,000-candle daily history inspection.

11. **Fundamentals (`#fundamentals`)**
    - Fetches and caches (15-min TTL) Upstox company profile, key ratios, P&L (`yearly`/`quarterly`), balance sheet, cash flow, shareholdings, corporate actions, and peers by ISIN.

12. **News (`#news`)**
    - Fetches 7-day headlines across mapped NSE equities in rate-safe 30-key batches, searchable by symbol, company, or headline, and feeds the Intraday News Catalyst score.

13. **Data (`#data` & `#industry/<Name>`)**
    - **Industry, Theme & Sector Breadth:** Cash-Signals-style cards displaying advancing/declining counts, `1D AVG`, `5D AVG`, green breadth %, and clickable top movers. Clicking any group opens its standalone **`#industry/<Name>`** stock-cards view with left/right swipe (touch, trackpad, arrow keys, Prev/Next).
    - **FII / DII Activity:** Daily NSE institutional buy/sell/net cash flows (in ₹ Cr) with automatic incremental backfill from fiscal year start.

14. **Settings (`#settings`) & Fast Caching**
    - Configure Cash daily-history backfill start date and trigger incremental downloads (skips already-covered dates).
    - Configure **Auto-Scan Scheduler** (NSE Mon–Fri `09:15–15:30 IST`, EOD `15:32 IST` snapshot, optional post-close FII/DII sync, browser alerts).
    - Add or delete stocks from SQLite (`symbol`, sector/industry metadata) or stop all background tasks safely.
    - All sections use a two-tier cache: server-side in-memory `sectionCache`/`historyCache` (single-flight deduplication + mutation invalidation) paired with browser RAM + `sessionStorage` Stale-While-Revalidate caching for instant section switching.

---

## Strategy Logic (Point-to-Point)

### A. Cash Signals — 3 Strategies (`backend/src/cash-btst.mjs`)

- **Common Filters (all 3 strategies):**
  - Price `>= ₹50` and 20D avg daily turnover `>= ₹10 Cr`.
  - Stage-2 alignment: `Close > EMA50 > EMA200`.
  - Relative Strength leader: `63D Return - Nifty 63D Return >= +10%`.
  - Market regime filter: `Nifty 50 > Nifty EMA50` (stays in cash during Nifty pullbacks below 50EMA).
  - Not overextended: `Close <= 1.10 * EMA20` and `Daily Gain < 8%`.
  - Portfolio rules: Minimum `rankScore >= 50`; overlap resolved strictly as **`Swing > BTST > Pullback`**; 14-day per-`(symbol, strategy)` cooldown during historical backtest.

1. **Swing — Base Breakout (`CASH_SWING_CONSOLIDATION`)**
   - Prior 15-session range tightness: `(HH15 - LL15) / LL15 <= 14%`.
   - Volume dry-up: `Prev 5D Avg Volume < 20D Avg Volume`.
   - Breakout trigger: `Close > Prior 15D High` on `RVOL >= 1.5x`.
   - Stop gate: `Stop = min(LL5, Today Low)` — skipped if stop distance `> 7%`.
   - Target structure: `+10% / +2R` style swing continuation trailing `EMA10`.

2. **BTST — Strong Close (`CASH_BTST_BREAKOUT`)**
   - Strong thrust trigger: `Daily Gain >= +3.0%` (eliminates weak `<3%` pokes), `RVOL >= 1.5x`, and strong close in top 25% of day's range (`CLV >= 75%`).
   - Bonus setup points when simultaneously breaking above prior 10D high (`HH10`) or intraday VWAP.
   - Structural evaluation: overnight `1D` follow-through or `+10% Target / -7% Stop` swing hold.

3. **Pullback Buy — EMA Dip & Retest (`CASH_EMA_PULLBACK`)**
   - Trend structure: `EMA20 > EMA50`, `EMA20 > EMA20 (10D ago)`, `20D Return >= +5%`, and smooth uptrend **`Cleanliness >= 50`**.
   - Controlled dip: lowest low of last 5 bars is `3%–8%` below 10D high and touches/approaches EMA20 (`<= 1.015 * EMA20`) on light volume (`5D Pullback Avg Vol < 20D Avg Vol`).
   - Reclaim trigger: `Close > Yesterday High` and `Close > Open` (bullish candle) with pullback-low stop distance `<= 7%`.

---

### B. Intraday Cash — 15-Min ORB Breakout (`backend/src/cash-intraday.mjs`)

- **Step 1 — Pre-Open / Universe Selection (Long-Only Momentum):**
  - Liquid active movers only: `LTP >= ₹100`, 20D avg/median daily turnover `>= ₹100 Cr`, typical 20D daily range (`ADR`) `>= 2.8%`.
  - Uptrend & gap: `Close > EMA50` and opening gap between **`+0.5%` and `+4.0%`** vs previous close.
  - Intraday strength: `LTP > VWAP` and outperforming Nifty (`Stock % > Nifty %`).

- **Step 2 — Market & Sector Context:**
  - Tracks live **Nifty 50 vs 5m VWAP/TWAP** (`marketAboveVwap`) and **Sector Strength** (`>= 55%` of sector peers above VWAP and positive).

- **Step 3 — 15m ORB Entry Window (`09:30–10:45 IST`):**
  - First 15 minutes (`09:15–09:30 IST`, first three 5m candles) fix **`ORH` (Opening Range High)** and **`ORL` (Opening Range Low)**.
  - Trigger: a 5-minute candle closes **above `ORH`** and **above `VWAP`** with **5m volume `>= 2.0×` median prior 5m bar volume**.
  - Breakouts that first occur **after `10:45 IST`** are rejected (`lateBreakoutOnly`).

- **Step 4 & 5 — Stop Gate (`<= 1.5%`) & Piece-wise Exits:**
  - **Stop Loss:** Closer of `ORB Low` and `VWAP` below entry (`max(orbLow, vwap)`); skipped automatically if stop risk **`> 1.5%`**.
  - **Targets:** Sell `1/3` at **`+2.0%`**, sell `1/3` at **`+3.5%`**, trail remaining `1/3` under **previous 5m candle low**.
  - **Time Rules:** Flag stalled breakouts if **`+0.75%`** is not hit within **45 minutes**; square off by **15:15 IST**.

- **Step 6 — 5-Point Discipline Score (Top 2–3 Daily Picks when `>= 4/5`):**
  - `+1` **News catalyst** (recent headline in SQLite `news_article`)
  - `+1` **Gap holds above previous day's high** (`Open > Prev High`)
  - `+1` **Strong sector** (`Sector > VWAP` breadth `>= 55%`)
  - `+1` **Heavy early volume** (`>= 2.5×` 5m spike or RVOL)
  - `+1` **Near 52-week high** (`LTP >= 90%` of 252D high)

---

### C. FnO Signals — 2 Strategies (`backend/src/market-signal.mjs`, `option-analysis.mjs`)

1. **FnO Combined Setup (`FNO_COMBINED`)**
   - **Chart Score (`-3` to `+3`):** Evaluates 20–260 daily bars using closing slope, `EMA5 / EMA20` spread, RSI, and multi-day returns.
   - **Option Score (`-3` to `+3`):** Combines Active/Weighted **PCR**, major **Put vs Call OI Wall ratio**, **weighted OI change**, and **near-ATM OI imbalance** (preferring strikes within ±10% of spot).
   - **Guardrails:** Downgrades counter-regime Bearish setups if stock or Nifty remains in an active structural uptrend; flags/caps confidence (`wallBlocked`) if spot is within `< 0.6%` of a rising overhead Call OI wall (or Put wall for shorts).

2. **FnO Option BTST Watch (`FNO_BTST`)**
   - Surfaces **CALL** or **PUT** watches only when all 3 live option-chain checks pass:
     - ATM-band Call OI unwinding (`>= 2` negative Call OI strikes for CALL) or fresh Call writing (for PUT) with active ATM volume.
     - Active PCR confirmation (`>= 0.9` with Put support for CALL; `<= 1.1` with Call supply for PUT).
     - Sufficient headroom (`>= 0.75%`) before the next overhead Call/Put OI wall.

---

### D. Daily Strategies — 21 Buy-Side Detectors (`backend/src/daily-strategies.mjs`)

- **Universal Eligibility & Cleanliness (`strategy-indicators.mjs`, `strategy-scoring.mjs`):**
  - Requires `>= 65` daily bars (`>= 252` in Strict mode), `Price >= ₹20`, `Turnover >= ₹10 Cr`, `ATR%` in `0.7%–11%` (Strict `1%–8%`), no upper-circuit price locks, no zero-volume dead sessions.
  - **Cleanliness (`0–100`):** Weighted multi-horizon trend smoothness **`0.30*C10 + 0.45*C20 + 0.25*C40`** where each `Cn = 45*R² + 35*DirectionalEfficiency + max(0, 20 - SpikePenalty)` with `BullishTrend` slope/EMA guard and `Auto` strategy-specific minimum cleanliness floors (`35%–70%`).
  - **100-Pt Quantitative Score:** `RS (15) + Volume (15) + Pattern (20) + Trend (10) + Cleanliness (10) + Sector (10) + Market (5) + Entry R:R & Chase Distance (15) - Penalties`, assigning `RADAR (55+)`, `WATCHLIST (65+)`, `TRADE_READY (75+)`, `HIGH_CONVICTION (80+)`, `ELITE (90+)`.

- **21 Pattern Detectors:**
  - **Pre-Breakout & Coils:** `Advanced VCP` (3 progressive depth contractions + ATR/vol dry-up), `Enhanced Darvas Box`, `Tight Close Accumulation` (5D close spread `<= 2.5%`), `BB–Keltner Squeeze`, `Rounding Bottom Uptrend`, `Ascending Triangle`, `Double Bottom`.
  - **Breakouts & Leaders:** `RS New High`, `Stage 2 Breakout` (`EMA50 > 150 > rising 200`), `Pocket Pivot Accumulation`, `Power Play / High Tight Flag`, `Advanced Cup & Handle` (U-shape quadratic `R² >= 0.65`), `High-Volume Gap Continuation`, `Sector Rotation Leader`, `All-Time High Breakout`, `Constant Clean Uptrend`.
  - **Pullbacks & Reversals:** `EMA20 Low-Volume Pullback`, `Breakout Retest`, `Undercut and Rally`, `Failed Breakdown Reclaim`, `Candlestick Reversal` (Engulfing, Hammer/Pin, Morning Star, Inside-Break, Piercing).

---

## Prerequisites

- **Node.js `>= 22.13.0`** (uses built-in `node:sqlite` and `node:test`)
- **Upstox Analytics Token** (read-only market-data token from your Upstox Developer / Analytics console — no order or portfolio write access needed)
- *(Optional)* Python 3 if launching via `start.py`

---

## Quick Start & Upstox Setup

### 1. Install dependencies

```bash
cd backend
npm ci
```

### 2. Upload / Configure Upstox Token & Environment

Create your server-only env file from the template:

```bash
cp .env.example .env
```

Edit `backend/.env` and set your **Upstox Analytics Token** (never commit this file):

```env
UPSTOX_ANALYTICS_TOKEN=paste_your_upstox_analytics_token_here
DASHBOARD_ORIGIN=http://127.0.0.1:8787
HOST=127.0.0.1
PORT=8787
UPSTOX_LIVE_FEED_ENABLED=true
```

Notes:
- Remove any blank `MARKETSCOPE_DB_PATH=` line to use the default `data/marketscope.sqlite`, or set an explicit `.sqlite` path.
- Set `UPSTOX_LIVE_FEED_ENABLED=false` for REST-only snapshots without the V3 WebSocket stream.
- When hosting outside `127.0.0.1`, always set `MARKETSCOPE_AUTH_PASS` to enable HTTP Basic Auth.

### 3. Import Stock Universe (First-Time Empty Database)

Import your NSE universe CSV (`Stock Name, Symbol, Sector, Industry, Basic Industry, Business Theme, Business Specialization, Ownership, FNO`):

```bash
cd backend
npm run import:allowlist -- --source /absolute/path/to/classification.csv
```

*(You can also add/delete individual stocks inside **Settings** in the UI.)*

### 4. Start MarketScope

From `backend/`:

```bash
npm start
```

Or from root (starts detached backend + opens Chrome on macOS):

```bash
python3 start.py
```

Open **http://127.0.0.1:8787/** in your browser.

---

## Upstox Verification & Data Workflow

1. **Verify Token Status:** Check the sidebar feed pill or `GET http://127.0.0.1:8787/api/health` (`configured`, `tokenExpiresAt`, `tokenDaysLeft`, `tokenExpired`, mapped counts, `liveFeed`). When your Upstox token expires/rotates, replace `UPSTOX_ANALYTICS_TOKEN` in `backend/.env` and restart.
2. **Map F&O Symbols:** Run `POST /api/fno/resolve?limit=20` for any unmapped F&O underlyings.
3. **Backfill Cash Daily History:** Go to **Settings -> Daily-cache start date**, pick a start date (e.g. `2025-01-01`), click **Save date**, and click **Backfill missing history** to map NSE keys and cache daily candles locally.
4. **Sync News & FII/DII:** Click **Fetch 7d news** in `#news` (used by Intraday 15m ORB news scoring) and open `#data` to sync FII/DII & Market Breadth.
5. **Run Local Backtest:** Open **Hit-Rate & Log**, pick a start date, click **Backtest to log**, and export multi-sheet `.xlsx` reports.

---

## Verification & Cloud Deployment

Run checks from the repository root (`/usr/local/bin/node` on macOS if `PATH` `node` fails):

```bash
node --test backend/test/*.test.mjs
node --check dist/app.js
node docs/map.mjs --check
```

For GitHub Pages static resume demo (`https://arpitgupta4.github.io/MarketScopee/` via `.github/workflows/pages.yml` deploying `dist/`):

```bash
cd backend && npm run demo:export
```

This exports sanitized read-only snapshots from local SQLite into `dist/demo/` (with zero Upstox tokens or database files). Preview demo mode locally at `http://127.0.0.1:8787/?demo=1`.

For Oracle Cloud / Ubuntu `systemd` deployment (`deploy.sh`, `deploy/bootstrap-oracle.sh`, `deploy/marketscope.service`):

```bash
./deploy.sh --host ubuntu@<VM_IP> --key ~/.ssh/your.key
sudo bash /opt/marketscope/deploy/bootstrap-oracle.sh --with-tailscale
```

See [ARCHITECTURE.md](ARCHITECTURE.md), [docs/SECTIONS.md](docs/SECTIONS.md), [docs/RESEARCH.md](docs/RESEARCH.md), and [docs/MAINTENANCE.md](docs/MAINTENANCE.md) for deep technical maps.
