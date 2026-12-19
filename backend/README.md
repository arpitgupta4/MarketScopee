# MarketScope F&O data service

This is a private, local data service for the owner-only dashboard. It uses an Upstox Analytics Token for read-only market data and never exposes that token to browser code.

See the [architecture map](../ARCHITECTURE.md), [dashboard and API guide](../docs/SECTIONS.md), [research engines](../docs/RESEARCH.md) and [operations guide](../docs/MAINTENANCE.md). The [source index](../docs/SOURCE-INDEX.md) links each route to its handler and browser references.

## Storage model

- `instrument_allowlist` holds one normalized row per classified stock and a source revision.
- `instrument_mapping` associates an approved symbol with its verified Upstox `instrument_key`.
- `quote_latest` holds the most recently ingested quote per instrument.
- `candle_1m` holds local OHLC samples in integer paise. The explicit prune endpoint removes samples older than 30 days. Provider history uses a separate path.
- `cash_momentum_level` caches daily indicator values, reference levels and recent bars for the Cash scanner.

Current quotes use indexed lookups. Quote requests are batched in groups of at most 500 keys. The database also stores user classifications, settings, pins and signal history.

## Setup

For a fresh installation use Node ≥22.13.0 and the locked dependencies. In `.env`, remove the blank `MARKETSCOPE_DB_PATH=` line to use the default database, or set an explicit path. The import script reads the shell environment directly. Export the same custom path in the shell if using one.

**Import replaces the classification list.** Use a complete CSV and check the target database before importing. Skip the import when starting an existing installation.

```bash
cd backend
npm ci
test -f .env || cp .env.example .env
# Add UPSTOX_ANALYTICS_TOKEN to .env through your secret manager or shell, never source control.
# For a new universe only, after configuring the database
# npm run import:allowlist -- --source /absolute/path/to/classification.csv
npm start
```

`npm start` loads the local `.env` when present. Keep credentials outside source control.

After starting, open [MarketScope](http://127.0.0.1:8787/). The same local process serves the dashboard and API. Upstox credentials stay on the server.

## Safe activation sequence

1. Populate a new universe through the importer or the Settings panel.
2. Configure `UPSTOX_ANALYTICS_TOKEN` server-side. For REST-only setup, set `UPSTOX_LIVE_FEED_ENABLED=false` before startup.
3. The history worker attempts automatic mapping. For unmapped F&O symbols, `POST /api/fno/resolve?limit=20` returns resolved and unresolved names.
4. To enable streaming after mapping, set `UPSTOX_LIVE_FEED_ENABLED=true` and restart. The V3 `ltpc` subscription includes three static indexes and mapped F&O underlyings.
5. Check `GET /api/fno/feed-status` or `GET /api/health`. The F&O feed persists only the current quote and one-minute OHLC aggregates.
6. `POST /api/fno/refresh` remains available for an on-demand REST snapshot if the live feed is disabled.

## Option contracts and put/call chains

Both endpoints require a mapped F&O underlying in the classification list, whether imported or added in Settings.

- `GET /api/fno/options/contracts?symbol=RELIANCE&expiry=current_month` returns the option-contract list. `expiry` is optional and supports `YYYY-MM-DD`, `current_week`, `next_week`, `far_week`, `current_month`, `next_month`, and `far_month`.
- `GET /api/fno/options/chain?symbol=RELIANCE&expiry=current_month` returns strike-wise calls/puts, PCR, market data, open interest, and Greeks. `expiry` is required.

Contract responses are held in memory for 10 minutes and chains for 2 seconds to protect rate limits. Neither raw option-chain snapshots nor ticks are written to SQLite.

The stock feed follows verified NSE equity underlyings. Subscribing to individual futures or options would require an expiry-aware NSE_FO instrument universe.

No trade, modify, cancel, user-profile, or portfolio endpoint is included in this service.

## Cash momentum scan performance

Cash Signals separates historical backfill from momentum refresh.

1. **Historical backfill** requests only uncovered daily ranges and remains rate-limited. It is for building or extending the local daily-candle archive.
2. **Momentum refresh** reuses or rebuilds daily levels locally and requests full quotes for prepared instruments plus the benchmark in batches of up to 500. It ranks the four Cash strategies locally.

The scanner checks the latest daily date and cached fields before reusing a level. See [Cash scoring](../docs/RESEARCH.md#cash-signals) for eligibility, de-duplication and the different UI, log and export limits.
