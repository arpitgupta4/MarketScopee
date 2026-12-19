# MarketScope

Private Indian equities (NSE Cash & F&O) market-data terminal, strategy scanner, and local backtesting workstation powered by Node.js, SQLite, and Upstox read-only market data APIs.

> **Security notice:** All broker tokens stay strictly server-side in `backend/.env`. Live credentials, personal databases (`data/*.sqlite*`), and logs are excluded via `.gitignore` and are never included in this repository or sent to browser code.

---

## Features at a Glance

- **Overview & Watchlist:** Track pinned indexes, mapped F&O underlyings, starred focus list, market breadth heatmap, and FII/DII institutional flows.
- **FnO Intelligence & Signals:** Option-chain OI walls, PCR, implied move, intraday multi-strike signals, and BTST option watches over Upstox V3 LTPC WebSocket + REST snapshots.
- **Cash Signals (3 Strategies):** Swing — Base Breakout, BTST — Strong Close, and Pullback Buy — EMA Dip & Retest filtered by `Nifty > 50EMA`, Stage-2 alignment, `RS63 >= +10%`, and liquidity (`>= ₹10 Cr`).
- **Intraday Cash Scanner:** 5-minute ORB / HOD breakout / sudden-pump scanner capped to top setups.
- **Daily Strategies:** Multi-strategy pattern & quantitative scorer (VCP, RS New High, Stage 2 Breakout, Darvas Box, BB–Keltner Squeeze, Cup & Handle, All-Time High Breakout, etc.) with multi-horizon trend cleanliness.
- **Hit-Rate & Signal Log:** Zero-API local backtester (`Backtest to log`), daily return tracking (`Day Close -> Today Close`, `Next Open -> Today`), `+10% Target / -7% Stop / >3% Gap Skip` grading, and multi-sheet `.xlsx` exports.

---

## Prerequisites

- **Node.js `>= 22.13.0`** (uses built-in `node:sqlite` and `node:test`)
- **Upstox Analytics Token** (read-only market-data access token from your Upstox Developer / Analytics console — no order-placement or account-modification permissions required)
- *(Optional)* Python 3 if you want to launch via `start.py`

---

## Quick Start (Local)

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
- Set `UPSTOX_LIVE_FEED_ENABLED=false` if you only want REST snapshots without the V3 WebSocket stream.
- When exposing the server outside `127.0.0.1`, always set `MARKETSCOPE_AUTH_PASS` to enable HTTP Basic Auth.

### 3. Import Stock Universe (First-Time Empty Database)

A fresh database starts with an empty stock allowlist. Populate your NSE universe using a CSV file with headers:
`Stock Name, Symbol, Sector, Industry, Basic Industry, Business Theme, Business Specialization, Ownership, FNO` (`Yes` or `No`):

```bash
cd backend
npm run import:allowlist -- --source /absolute/path/to/classification.csv
```

*(You can also add or remove individual stocks later in the **Settings** view inside the dashboard.)*

### 4. Start MarketScope

From `backend/`:

```bash
npm start
```

Or from the project root (starts the background server and opens Chrome on macOS):

```bash
python3 start.py
```

Open **http://127.0.0.1:8787/** in your browser.

---

## Upstox Verification & Data Sync Workflow

Once running, verify your Upstox setup and populate local history:

1. **Verify token status:** Call `GET http://127.0.0.1:8787/api/health` (or check the **Overview / Feed** status in the sidebar). It reports `configured: true`, `tokenExpiresAt`, `tokenDaysLeft`, `tokenExpired`, mapped counts, and `liveFeed` status. When your Upstox Analytics Token nears expiry or rotates, update `UPSTOX_ANALYTICS_TOKEN` in `backend/.env` and restart the server.
2. **Map F&O symbols:** Unmapped F&O underlyings can be resolved against Upstox via `POST /api/fno/resolve?limit=20` (or restart after token configuration).
3. **Backfill Cash daily history:** Go to **Settings -> Daily-cache start date**, pick a start date (for example `2025-01-01`), click **Save date**, and click **Backfill missing history**. This resolves NSE equity keys from the Upstox instrument master and caches uncovered daily OHLCV sessions locally in SQLite.
4. **Refresh FII/DII & News:** Use the **Data** and **News** views (or enable post-close FII/DII sync in **Settings -> Auto-scan scheduler**).
5. **Backtest & Snapshot:** In **Hit-Rate & Log**, pick a start date and click **Backtest to log** to evaluate signals against stored daily candles without calling Upstox APIs.

---

## Verification & Checks

Run from the repository root (if `node` on `PATH` has issues on macOS, use `/usr/local/bin/node`):

```bash
node --test backend/test/*.test.mjs
node --check dist/app.js
node docs/map.mjs --check
```

---

## Cloud Deployment (Oracle Cloud / Ubuntu + systemd)

Deployment scripts live in [deploy.sh](deploy.sh), [deploy/bootstrap-oracle.sh](deploy/bootstrap-oracle.sh), and [deploy/marketscope.service](deploy/marketscope.service):

1. Provision an Ubuntu VM, sync initial files with `./deploy.sh --host ubuntu@<VM_IP> --key ~/.ssh/your.key`, and run one-time setup on the VM:
   ```bash
   sudo bash /opt/marketscope/deploy/bootstrap-oracle.sh --with-tailscale
   ```
2. Put your Upstox token inside `/opt/marketscope/backend/.env` on the server (or deploy with `--with-env` from local `backend/.env`), then manage via `systemctl status marketscope`.
3. For architecture and rule details, see [ARCHITECTURE.md](ARCHITECTURE.md), [docs/SECTIONS.md](docs/SECTIONS.md), [docs/RESEARCH.md](docs/RESEARCH.md), and [docs/MAINTENANCE.md](docs/MAINTENANCE.md).
