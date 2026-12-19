# MarketScope working guide

Use [ARCHITECTURE.md](ARCHITECTURE.md) as the repository map. Read the relevant section before a change, then verify it against the current code and working tree.

- [Dashboard sections](docs/SECTIONS.md) connects each hash view to browser functions, endpoint behavior and tests.
- [Source index](docs/SOURCE-INDEX.md) links handlers, callers, modules, daily strategies, migrated schema and test files.
- [Research rules](docs/RESEARCH.md) distinguishes Cash Signals, Intraday Cash, Strategies, FnO, Analysis and the historical replay paths.
- [Maintenance](docs/MAINTENANCE.md) records setup, configuration, deployment, reproducible findings and change checks.

## Working conventions

- Run the server from `backend/`. `src/server.mjs` starts the listener and jobs on import. `dist/` is hand-edited frontend source. There is no frontend build. Check `theme.css` after page CSS and `changedRender` after UI data changes.
- Keep credentials server-side. Preserve user work, including untracked files, and use temporary databases for tests. The main SQLite database holds user settings, pins and logged observations alongside market data. Import replaces membership. Replay can overwrite existing log keys. Starting the normal service can perform writes.
- Cash research includes F&O equities. Static indexes live outside the allowlist. Keep broker keys, exchange tokens and symbols distinct. Preserve price, turnover and crore units and IST session semantics.
- Follow changes through calculation, storage, API, UI, alerts, replay and exports where relevant. Verify live versus simulated inputs separately.

## Checks and upkeep

From the root, run `node --test backend/test/*.test.mjs` and `node --check dist/app.js` as relevant. Use Node ≥22.13.0. On this Mac `/usr/local/bin/node` worked when the PATH binary failed to load a Homebrew library.

Run `node docs/map.mjs --check` after structural edits. Regenerate with `node docs/map.mjs` and review the result if it changed. Update the corresponding hand-written guide when behavior or decisions change. Keep durable project knowledge here and in the linked files so future sessions can recover it.
