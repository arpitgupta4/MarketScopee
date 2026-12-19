const startDate = '2026-04-01';
const oneDayMs = 86_400_000;

function isoDate(timestamp) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp));
}

function nextDay(date) {
  return new Date(`${date}T00:00:00.000Z`).getTime() + oneDayMs;
}

function toCrore(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  // The activity endpoint currently returns NSE cash values in crore-scale
  // figures (for example 10626.52), while some generic field documentation
  // describes monetary values as INR. Retain both formats safely.
  return Math.abs(amount) < 1_000_000 ? amount : amount / 10_000_000;
}

function activityRows(payload) {
  return payload?.['NSE_EQ|CASH'] ?? [];
}

export function mergeCashActivity(fiiPayload, diiPayload) {
  const byDate = new Map();
  for (const [kind, rows] of [['fii', activityRows(fiiPayload)], ['dii', activityRows(diiPayload)]]) {
    for (const row of rows) {
      const tradingDate = isoDate(row.time_stamp);
      const result = byDate.get(tradingDate) ?? { tradingDate, fiiBuyCrore: null, fiiSellCrore: null, diiBuyCrore: null, diiSellCrore: null };
      result[`${kind}BuyCrore`] = toCrore(row.buy_amount);
      result[`${kind}SellCrore`] = toCrore(row.sell_amount);
      byDate.set(tradingDate, result);
    }
  }
  return [...byDate.values()].sort((left, right) => left.tradingDate.localeCompare(right.tradingDate));
}

export function createFiiDiiScanner({ store, upstox, now = () => Date.now() }) {
  let state = { status: 'idle', mode: 'backfill', from: startDate, latestStoredDate: null, sourceLastAvailableDate: null, batches: 0, records: 0, startedAt: null, completedAt: null, lastError: null };
  let running = null;

  async function run() {
    const today = isoDate(now());
    const range = store.fiiDiiActivityRange();
    const syncState = store.fiiDiiSyncState();
    const mode = syncState.historyComplete ? 'incremental' : 'backfill';
    // Upstox returns the preceding 30 trading days for a supplied `from` date.
    // Begin at tomorrow to include today's completed session, then walk backward.
    let from = isoDate(nextDay(today));
    state = { status: 'running', mode, from, latestStoredDate: range.latestDate, sourceLastAvailableDate: range.latestDate, batches: 0, records: 0, startedAt: now(), completedAt: null, lastError: null };
    while (true) {
      const [fii, dii] = await Promise.all([upstox.getFiiActivity({ from }), upstox.getDiiActivity({ from })]);
      const sourceRows = mergeCashActivity(fii, dii);
      const candidateSourceLastDate = sourceRows.at(-1)?.tradingDate;
      const sourceLastAvailableDate = !candidateSourceLastDate || (state.sourceLastAvailableDate && state.sourceLastAvailableDate > candidateSourceLastDate)
        ? state.sourceLastAvailableDate
        : candidateSourceLastDate;
      const rows = sourceRows.filter((row) => row.tradingDate >= startDate && row.tradingDate <= today && (mode === 'backfill' || row.tradingDate > (range.latestDate ?? '')));
      state = { ...state, sourceLastAvailableDate };
      if (!rows.length) break;
      store.saveFiiDiiActivity(rows, now());
      const latest = rows.at(-1).tradingDate;
      state = { ...state, batches: state.batches + 1, records: state.records + rows.length, latestStoredDate: latest };
      if (mode === 'incremental') break;
      const earliest = sourceRows.at(0)?.tradingDate;
      if (!earliest || earliest <= startDate) { store.markFiiDiiHistoryComplete(now()); break; }
      if (earliest >= from) break;
      from = earliest;
      state = { ...state, from };
    }
    const stored = store.fiiDiiActivityRange();
    state = { ...state, status: 'complete', completedAt: now(), latestStoredDate: stored.latestDate, historyComplete: store.fiiDiiSyncState().historyComplete };
  }

  return {
    start() {
      if (running) return state;
      running = run().catch((error) => { state = { ...state, status: 'failed', lastError: error.message, completedAt: now() }; }).finally(() => { running = null; });
      return state;
    },
    status: () => state
  };
}
