import { analyzeCashMomentumSnapshot, buildCashMomentumLevels, cashMomentumReturns, selectCashSignalPortfolio } from './cash-btst.mjs';
import { percentileRankMap } from './strategy-scoring.mjs';

const historyChunkSize = Math.min(Math.max(Number(process.env.CASH_SIGNAL_CHUNK_SIZE ?? 100), 1), 250);
const masterFallbackLimit = Math.min(Math.max(Number(process.env.CASH_SIGNAL_MASTER_FALLBACK_LIMIT ?? 30), 0), 30);
const historyConcurrency = Math.min(Math.max(Number(process.env.CASH_SIGNAL_HISTORY_CONCURRENCY ?? 20), 1), 40);

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

const istDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function dateString(value = new Date()) {
  return istDateFormatter.format(value);
}

function istClockParts(ms = Date.now()) {
  const parts = istDateTimeFormatter.formatToParts(new Date(ms));
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${byType.year}-${byType.month}-${byType.day}`,
    minuteOfDay: Number(byType.hour) * 60 + Number(byType.minute)
  };
}

function moveDate(date, days) {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function defaultHistoryStartDate() {
  return `${new Date().getUTCFullYear()}-07-01`;
}

function refreshedToday(cache, today = dateString(), nowMs = Date.now()) {
  if (!cache?.refreshedAt) return false;
  const prev = istClockParts(cache.refreshedAt);
  const now = istClockParts(nowMs);
  if (prev.date !== today) return false;
  // Before EOD settlement (~15:45 IST), avoid repeating the same check on every request.
  if (now.minuteOfDay < 15 * 60 + 45) return true;
  // After 15:45 IST, any check earlier in the day (< 15:45 IST) is stale so finalized EOD candles are fetched.
  if (prev.minuteOfDay < 15 * 60 + 45) return false;
  // Between 15:45 and 16:30 IST, allow retry after 10 minutes in case exchange EOD candles settled slightly late.
  if (prev.minuteOfDay < 16 * 60 + 30 && (nowMs - cache.refreshedAt) > 10 * 60_000) return false;
  return true;
}

export function computeRangesToFetch(coverage, cache, startDate, today = dateString(), nowMs = Date.now()) {
  if (!coverage?.earliestDate) return [{ unit: 'days', interval: '1', from: startDate, to: today }];
  const ranges = [];
  const coveredFrom = cache?.coveredFromDate ?? coverage.earliestDate;
  if (startDate < coveredFrom) ranges.push({ unit: 'days', interval: '1', from: startDate, to: moveDate(coverage.earliestDate, -1) });
  if (!refreshedToday(cache, today, nowMs) && coverage.latestDate < today) ranges.push({ unit: 'days', interval: '1', from: moveDate(coverage.latestDate, 1), to: today });
  return ranges.filter((range) => range.from <= range.to);
}

function dailyRangesToFetch(store, instrumentKey, startDate) {
  return computeRangesToFetch(store.dailyHistoryCoverage(instrumentKey), store.dailyHistoryState(instrumentKey), startDate);
}

export function istSessionFraction(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  if (byType.weekday === 'Sat' || byType.weekday === 'Sun') return 1;
  const minuteOfDay = (Number(byType.hour) * 60) + Number(byType.minute);
  if (!Number.isFinite(minuteOfDay) || minuteOfDay < 555 || minuteOfDay >= 930) return 1;
  return Math.min(Math.max((minuteOfDay - 555) / 375, 0.15), 1);
}

function themeKey(theme) {
  return String(theme ?? '').trim() || 'Unclassified';
}

function canonicalQuoteKey(responseKey, quote) {
  return quote?.instrument_token ?? String(responseKey).replace(':', '|');
}

function previousClose(quote) {
  return quote?.prev_close_price ?? quote?.ohlc?.close ?? quote?.cp ?? undefined;
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) await worker(items[cursor++]);
  });
  await Promise.all(runners);
}

export function createCashSignalScanner({ store, upstox, benchmarkInstrumentKey, onHistoryBatch = null, onScanComplete = null }) {
  let historyState = {
    status: 'idle', mode: 'history', phase: 'idle', historyStartDate: defaultHistoryStartDate(), total: 0, completed: 0,
    resolved: 0, mapped: 0, cached: 0, fetched: 0, succeeded: 0, failed: 0, pendingHistory: 0, pendingMappings: 0,
    unmatched: 0, currentSymbol: null, startedAt: null, completedAt: null, nextBatchAt: null, lastError: null,
    historyReady: 0, levelsRebuilt: 0, historyRequestsPerBatch: 450, standardRequestsPerThirtyMinutes: 1_900
  };
  let scanState = {
    status: 'idle', mode: 'scan', phase: 'idle', historyStartDate: defaultHistoryStartDate(), total: 0, completed: 0,
    mapped: 0, cached: 0, pendingMappings: 0, pendingHistory: 0, currentSymbol: null, startedAt: null, completedAt: null,
    nextBatchAt: null, lastError: null, historyReady: 0, levelsCached: 0, levelsRebuilt: 0,
    quotesRequested: 0, quotesReceived: 0, quoteBatches: 0, snapshotAt: null, succeeded: 0, failed: 0
  };
  let historyRunning = null;
  let scanRunning = null;
  let instrumentMaster = null;
  const attemptedUnmappedSymbols = new Set();
  let stopped = false;

  function historyStartDate() {
    return store.setting('cash_history_start')?.value ?? defaultHistoryStartDate();
  }

  async function mapUniverseFromMaster(universe) {
    const unmapped = universe.filter((candidate) => !candidate.instrument_key);
    if (!unmapped.length) return { resolved: 0, unmatched: 0 };
    historyState.phase = 'loading Upstox NSE instrument master';
    instrumentMaster ??= upstox.getNseEquityInstrumentMap().catch((error) => { instrumentMaster = null; throw error; });
    const master = await instrumentMaster;
    let resolved = 0;
    let fallbackResolved = 0;
    const unmatched = [];
    for (const candidate of unmapped) {
      const instrument = master.get(candidate.symbol);
      if (!instrument) { unmatched.push(candidate); continue; }
      store.saveMapping({
        symbol: candidate.symbol, instrumentKey: instrument.instrument_key, upstoxSegment: instrument.segment,
        exchange: instrument.exchange, instrumentType: instrument.instrument_type, verifiedAt: Date.now()
      });
      resolved += 1;
    }
    const fallbackCandidates = unmatched
      .filter((candidate) => !attemptedUnmappedSymbols.has(candidate.symbol))
      .slice(0, masterFallbackLimit);
    await runPool(fallbackCandidates, 8, async (candidate) => {
      if (stopped) return;
      attemptedUnmappedSymbols.add(candidate.symbol);
      try {
        const instrument = await upstox.searchNseEquity(candidate.symbol);
        if (!instrument) return;
        store.saveMapping({
          symbol: candidate.symbol, instrumentKey: instrument.instrument_key, upstoxSegment: instrument.segment,
          exchange: instrument.exchange, instrumentType: instrument.instrument_type, verifiedAt: Date.now()
        });
        fallbackResolved += 1;
      } catch { /* A failed alias lookup does not invalidate master-map results. */ }
    });
    return { resolved: resolved + fallbackResolved, unmatched: unmatched.length - fallbackResolved };
  }

  function hasFreshLevelShape(level) {
    return Boolean(
      level?.available
      && level.ema10 != null
      && level.ema20 != null
      && level.atr14 != null
      && level.prevAtr5Over20 != null
      && level.sixtySessionBase !== undefined
      && level.sixtyThreeSessionBase !== undefined
      && level.priorFifteenHigh !== undefined
      && level.avgTurnover20 !== undefined
      && level.ema50_20dAgo !== undefined
      && Array.isArray(level.recentBars)
      && level.recentBars.length >= 25
    );
  }

  function ensureLevels(instrument, knownLatestDate = null, candlesOverride = null) {
    const latestDate = knownLatestDate ?? store.dailyHistoryCoverage(instrument.instrument_key).latestDate;
    if (!latestDate) return { level: null, reused: false };
    const existing = store.cashMomentumLevel(instrument.instrument_key);
    const needEma200 = instrument.instrument_key === benchmarkInstrumentKey;
    if (existing?.historyDate === latestDate && hasFreshLevelShape(existing.level) && (!needEma200 || existing.level.ema200 != null)) {
      return { level: existing.level, reused: true };
    }
    const level = buildCashMomentumLevels(candlesOverride ?? store.dailyCandles(instrument.instrument_key, 252));
    if (!level.available) return { level: null, reused: false };
    store.saveCashMomentumLevel({ instrumentKey: instrument.instrument_key, historyDate: latestDate, level });
    return { level, reused: false };
  }

  async function cachedDailyHistory(instrument, startDate, ranges = dailyRangesToFetch(store, instrument.instrument_key, startDate)) {
    if (!ranges.length) return false;
    for (const range of ranges) {
      if (stopped) return false;
      const payload = await upstox.getHistoricalCandles({ instrumentKey: instrument.instrument_key, ...range });
      const candles = (payload.candles ?? []).map(([timestamp, open, high, low, close, volume]) => ({ timestamp, open, high, low, close, volume }));
      const coveredFrom = range.from === startDate ? startDate : null;
      store.saveDailyHistory(instrument.instrument_key, candles, Date.now(), coveredFrom);
      historyState.fetched += 1;
    }
    return true;
  }

  async function ensureInstrumentHistory(instrument) {
    if (!instrument?.instrument_key) throw new Error('No mapped Cash instrument is available for history.');
    const startDate = historyStartDate();
    const fetched = await cachedDailyHistory(instrument, startDate);
    return { fetched, startDate, coverage: store.dailyHistoryCoverage(instrument.instrument_key) };
  }

  async function runHistory() {
    let universe = store.cashUniverse(2_000);
    const startDate = historyStartDate();
    const startedAt = historyState.startedAt ?? Date.now();
    historyState = {
      ...historyState, status: 'running', mode: 'history', historyStartDate: startDate, phase: 'checking instrument map', total: universe.length,
      currentSymbol: null, startedAt, completedAt: null, nextBatchAt: null, lastError: null, levelsRebuilt: 0
    };
    let mapping = { resolved: 0, unmatched: 0 };
    try { mapping = await mapUniverseFromMaster(universe); } catch (error) { historyState.lastError = error?.message ?? 'Unable to load the Upstox NSE instrument master.'; }
    if (stopped) return;
    universe = store.cashUniverse(2_000);
    const mapped = universe.filter((candidate) => candidate.instrument_key);
    const bulkStates = store.listMappedDailyHistoryStates();
    const today = dateString();
    const historyCandidates = mapped.map((instrument) => {
      const stateRow = bulkStates.get(instrument.instrument_key);
      return {
        instrument,
        ranges: computeRangesToFetch(stateRow, stateRow, startDate, today)
      };
    });
    const fresh = historyCandidates.filter((candidate) => !candidate.ranges.length);
    const pendingHistory = historyCandidates.filter((candidate) => candidate.ranges.length);
    const pendingMappings = universe.filter((candidate) => !candidate.instrument_key);
    historyState = {
      ...historyState, status: 'running', phase: pendingHistory.length ? 'building daily cache' : 'history already current',
      total: universe.length, completed: fresh.length, resolved: mapping.resolved, mapped: mapped.length, cached: fresh.length,
      fetched: 0, succeeded: 0, failed: 0, pendingHistory: pendingHistory.length, pendingMappings: pendingMappings.length,
      unmatched: mapping.unmatched, currentSymbol: null, startedAt, completedAt: null, nextBatchAt: null
    };

    let levelsRebuilt = 0;
    let cachedCount = fresh.length;
    for (let offset = 0; offset < pendingHistory.length; offset += historyChunkSize) {
      if (stopped) return;
      const chunk = pendingHistory.slice(offset, offset + historyChunkSize);
      let chunkRebuilt = 0;
      await runPool(chunk, historyConcurrency, async ({ instrument, ranges }) => {
        if (stopped) return;
        historyState.currentSymbol = instrument.symbol;
        try {
          const fetched = await cachedDailyHistory(instrument, startDate, ranges);
          if (fetched) {
            cachedCount += 1;
            if (ensureLevels(instrument).level) {
              levelsRebuilt += 1;
              chunkRebuilt += 1;
            }
          }
        } catch (error) {
          historyState.failed += 1;
          historyState.lastError ??= error?.message ?? 'Daily history request failed.';
        }
        historyState.completed += 1;
      });
      if (stopped) return;
      historyState.cached = cachedCount;
      historyState.levelsRebuilt = levelsRebuilt;
      historyState.pendingHistory = Math.max(0, pendingHistory.length - (offset + chunk.length));
      if (chunkRebuilt > 0 && typeof onHistoryBatch === 'function') {
        try { onHistoryBatch({ completed: historyState.completed, levelsRebuilt }); } catch { /* Best-effort progressive scan trigger */ }
      }
    }

    historyState = {
      ...historyState, status: 'complete', phase: 'history cache complete',
      mapped: mapped.length, cached: cachedCount, pendingHistory: 0,
      pendingMappings: pendingMappings.length, levelsRebuilt, currentSymbol: null, completedAt: Date.now()
    };
  }

  async function runFastScan() {
    const universe = store.cashUniverse(2_000);
    const mapped = universe.filter((candidate) => candidate.instrument_key);
    const pendingMappings = universe.length - mapped.length;
    const startedAt = scanState.startedAt ?? Date.now();
    scanState = {
      ...scanState, status: 'running', mode: 'scan', historyStartDate: historyStartDate(), phase: 'loading cached price levels',
      total: universe.length, mapped: mapped.length, pendingMappings, pendingHistory: historyState.pendingHistory,
      cached: 0, historyReady: 0, levelsCached: 0, levelsRebuilt: 0,
      quotesRequested: 0, quotesReceived: 0, quoteBatches: 0, succeeded: 0, failed: 0, currentSymbol: null,
      startedAt, completedAt: null, nextBatchAt: null, lastError: null
    };

    const momentumCache = store.listMappedMomentumCache();
    const staleKeys = [];
    for (const instrument of mapped) {
      const cached = momentumCache.get(instrument.instrument_key);
      if (cached?.latestDate && !(cached.historyDate === cached.latestDate && hasFreshLevelShape(cached.level))) {
        staleKeys.push(instrument.instrument_key);
      }
    }
    const staleCandlesMap = staleKeys.length
      ? store.listDailyCandlesForKeys(staleKeys, moveDate(dateString(), -380))
      : new Map();
    const prepared = [];
    for (const instrument of mapped) {
      const cached = momentumCache.get(instrument.instrument_key);
      if (!cached?.latestDate) continue;
      if (cached.historyDate === cached.latestDate && hasFreshLevelShape(cached.level)) {
        prepared.push({ instrument, level: cached.level });
        scanState.levelsCached += 1;
      } else {
        const item = ensureLevels(instrument, cached.latestDate, staleCandlesMap.get(instrument.instrument_key) ?? null);
        if (!item.level) continue;
        prepared.push({ instrument, level: item.level });
        if (item.reused) scanState.levelsCached += 1; else scanState.levelsRebuilt += 1;
      }
    }
    scanState.historyReady = prepared.length;
    scanState.cached = prepared.length;
    if (!prepared.length) {
      scanState = { ...scanState, status: 'complete', phase: 'awaiting daily-history backfill', completedAt: Date.now() };
      return;
    }

    const requestedKeys = [...new Set([...prepared.map(({ instrument }) => instrument.instrument_key), benchmarkInstrumentKey].filter(Boolean))];
    scanState = { ...scanState, phase: 'requesting bulk market snapshots', quotesRequested: requestedKeys.length, quoteBatches: Math.ceil(requestedKeys.length / 500) };
    const payload = await upstox.getFullQuotes(requestedKeys);
    const quoteByInstrument = new Map();
    const receivedAt = Date.now();
    for (const [responseKey, quote] of Object.entries(payload ?? {})) {
      const instrumentKey = canonicalQuoteKey(responseKey, quote);
      quoteByInstrument.set(instrumentKey, quote);
      if (quote?.last_price != null) {
        store.ingestQuote({
          instrumentKey, lastPrice: quote.last_price, closePrice: previousClose(quote),
          lastTradedQuantity: quote.ltq, cumulativeVolume: quote.volume ?? quote?.ohlc?.volume, receivedAt
        });
      }
    }
    scanState.quotesReceived = quoteByInstrument.size;

    let settledSeriesMap = null;
    const getSettledSeriesMap = () => {
      if (!settledSeriesMap) {
        settledSeriesMap = store.listDailyCandleSeriesSince(moveDate(dateString(new Date(receivedAt)), -380));
      }
      return settledSeriesMap;
    };
    const quoteSettledInLevel = (quote, level) => {
      if (!quote || !level?.historyDate) return false;
      const rawTradeTs = quote.last_trade_time;
      if (rawTradeTs) {
        const ms = typeof rawTradeTs === 'number' ? rawTradeTs : /^\d+$/.test(String(rawTradeTs)) ? Number(rawTradeTs) : Date.parse(rawTradeTs);
        if (Number.isFinite(ms) && dateString(new Date(ms)) === level.historyDate) return true;
      }
      const latestBar = level.recentBars?.at(-1);
      return Boolean(latestBar && quote.last_price === latestBar.c && quote.ohlc?.high === latestBar.h && quote.ohlc?.low === latestBar.l);
    };

    const rawBenchmarkLevel = ensureLevels({ instrument_key: benchmarkInstrumentKey }).level;
    const benchmarkQuote = quoteByInstrument.get(benchmarkInstrumentKey);
    let effectiveBenchmarkLevel = rawBenchmarkLevel;
    if (quoteSettledInLevel(benchmarkQuote, rawBenchmarkLevel)) {
      const benchCandles = getSettledSeriesMap().get(benchmarkInstrumentKey) ?? store.dailyCandles(benchmarkInstrumentKey, 240);
      if (benchCandles.length > 60) effectiveBenchmarkLevel = buildCashMomentumLevels(benchCandles.slice(0, -1), 50);
    }
    const benchmarkReturns = cashMomentumReturns(effectiveBenchmarkLevel, benchmarkQuote);
    const sessionFraction = istSessionFraction(new Date(receivedAt));

    // Resolve live/settled levels once + compute SectorPercentile & MarketScore for Section 1 8-factor Cash scoring.
    const preparedEffective = [];
    const sectorScoresRaw = new Map();
    let breadthEligible = 0;
    let breadthAbove50 = 0;
    for (const { instrument, level } of prepared) {
      const quote = quoteByInstrument.get(instrument.instrument_key);
      let effectiveLevel = level;
      if (quoteSettledInLevel(quote, level)) {
        const series = getSettledSeriesMap().get(instrument.instrument_key);
        if (series?.length > 60) effectiveLevel = buildCashMomentumLevels(series.slice(0, -1), 60);
      }
      preparedEffective.push({ instrument, level: effectiveLevel, quote });
      const liveClose = Number(quote?.last_price ?? quote?.lastPrice);
      if (Number.isFinite(liveClose) && effectiveLevel?.available) {
        if (effectiveLevel.ema50 != null) {
          breadthEligible += 1;
          if (liveClose > effectiveLevel.ema50) breadthAbove50 += 1;
        }
        const rs20 = effectiveLevel.twentySessionBase > 0
          ? ((liveClose - effectiveLevel.twentySessionBase) / effectiveLevel.twentySessionBase) * 100 - (benchmarkReturns?.twenty ?? 0)
          : 0;
        const rs5 = effectiveLevel.fiveSessionBase > 0
          ? ((liveClose - effectiveLevel.fiveSessionBase) / effectiveLevel.fiveSessionBase) * 100 - (benchmarkReturns?.five ?? 0)
          : 0;
        const sKey = String(instrument.sector || instrument.business_theme || 'General').trim();
        const agg = sectorScoresRaw.get(sKey) ?? { sum: 0, count: 0 };
        agg.sum += 0.35 * rs5 + 0.65 * rs20;
        agg.count += 1;
        sectorScoresRaw.set(sKey, agg);
      }
    }
    const sectorAvgMap = new Map([...sectorScoresRaw.entries()].map(([k, v]) => [k, v.count > 0 ? v.sum / v.count : 0]));
    const sectorPercentileMap = percentileRankMap(sectorAvgMap);

    const bClose = Number(benchmarkQuote?.last_price ?? benchmarkQuote?.lastPrice ?? effectiveBenchmarkLevel?.previousClose);
    const breadth50Pct = breadthEligible > 0 ? (breadthAbove50 / breadthEligible) * 100 : 50;
    const marketScore = effectiveBenchmarkLevel
      ? (bClose > (effectiveBenchmarkLevel.ema20 ?? Infinity) ? 2 : 0)
        + (bClose > (effectiveBenchmarkLevel.ema50 ?? Infinity) ? 2 : 0)
        + (bClose > (effectiveBenchmarkLevel.ema200 ?? Infinity) ? 2 : 0)
        + ((effectiveBenchmarkLevel.ema20 ?? 0) > (effectiveBenchmarkLevel.ema50 ?? Infinity) ? 2 : 0)
        + (breadth50Pct >= 55 ? 2 : 0)
      : 5;

    const analyses = [];
    scanState.phase = 'ranking local momentum levels';
    for (const { instrument, level, quote } of preparedEffective) {
      const sKey = String(instrument.sector || instrument.business_theme || 'General').trim();
      const analysis = analyzeCashMomentumSnapshot({
        symbol: instrument.symbol,
        displayName: instrument.display_name,
        sector: sKey,
        businessTheme: instrument.business_theme,
        businessSpecialization: instrument.business_specialization,
        instrumentKey: instrument.instrument_key,
        level,
        quote,
        benchmarkReturns,
        sectorPercentile: sectorPercentileMap.get(sKey) ?? 50,
        marketScore,
        sessionFraction
      });
      if (analysis.available) analyses.push(analysis);
    }

    const themeStats = new Map();
    for (const analysis of analyses) {
      const key = themeKey(analysis.businessTheme);
      const group = themeStats.get(key) ?? { total: 0, positive: 0 };
      group.total += 1;
      if (Number(analysis.metrics.dailyChange) > 0) group.positive += 1;
      themeStats.set(key, group);
    }
    const scannedAt = Date.now();
    const winningSignals = selectCashSignalPortfolio(analyses, { themeStats }).map((item) => ({
      ...item,
      scannedAt
    }));
    store.clearCashSignals();
    store.saveCashSignals(winningSignals);
    scanState.succeeded = winningSignals.length;
    scanState = { ...scanState, status: 'complete', phase: 'fast momentum scan complete', completed: prepared.length, currentSymbol: null, completedAt: Date.now(), snapshotAt: receivedAt };
    if (typeof onScanComplete === 'function') {
      try { onScanComplete({ scannedAt, count: winningSignals.length }); } catch { /* Best-effort post-scan snapshot */ }
    }
  }

  function status() {
    const scanActive = scanState.status === 'running' || scanState.status === 'queued';
    const historyActive = historyState.status === 'running' || historyState.status === 'queued';
    const primary = scanActive ? scanState
      : historyActive ? historyState
        : (scanState.completedAt ?? 0) >= (historyState.completedAt ?? 0) && scanState.status !== 'idle'
          ? scanState
          : historyState.status !== 'idle' ? historyState : scanState;
    return {
      ...primary,
      historyReady: scanState.historyReady || historyState.historyReady,
      levelsCached: scanState.levelsCached,
      levelsRebuilt: scanState.levelsRebuilt || historyState.levelsRebuilt,
      quotesRequested: scanState.quotesRequested,
      quotesReceived: scanState.quotesReceived,
      quoteBatches: scanState.quoteBatches,
      snapshotAt: scanState.snapshotAt,
      succeeded: scanState.succeeded,
      scan: { ...scanState },
      history: { ...historyState }
    };
  }

  function start(mode = 'scan') {
    if (stopped) return status();
    if (mode === 'history') {
      if (historyRunning) return status();
      historyState = {
        ...historyState, status: 'queued', mode: 'history', phase: 'preparing local cache',
        currentSymbol: null, startedAt: Date.now(), completedAt: null, nextBatchAt: null, lastError: null
      };
      historyRunning = runHistory().catch((error) => {
        historyState = { ...historyState, status: 'failed', phase: 'failed', lastError: error.message, completedAt: Date.now() };
      }).finally(() => { historyRunning = null; });
      return status();
    }
    if (scanRunning) return status();
    scanState = {
      ...scanState, status: 'queued', mode: 'scan', phase: 'preparing fast momentum scan',
      currentSymbol: null, startedAt: Date.now(), completedAt: null, nextBatchAt: null, lastError: null
    };
    scanRunning = runFastScan().catch((error) => {
      scanState = { ...scanState, status: 'failed', phase: 'failed', lastError: error.message, completedAt: Date.now() };
    }).finally(() => { scanRunning = null; });
    return status();
  }

  function stop() {
    stopped = true;
    historyState = {
      ...historyState, status: 'stopped', phase: 'stopped by local operator', currentSymbol: null,
      nextBatchAt: null, completedAt: Date.now()
    };
    scanState = {
      ...scanState, status: 'stopped', phase: 'stopped by local operator', currentSymbol: null,
      nextBatchAt: null, completedAt: Date.now()
    };
    return status();
  }

  return { start, stop, ensureInstrumentHistory, status };
}
