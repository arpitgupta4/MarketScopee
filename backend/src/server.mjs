import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { createLiveFnoFeed } from './live-feed.mjs';
import { analyzePriceHistory, buildBtstSignal, buildCombinedSignal } from './market-signal.mjs';
import { analyzeOptionChain } from './option-analysis.mjs';
import { analyzeCashBtst } from './cash-btst.mjs';
import { enrichCandidateWithFiveMinute, scanCashIntradayUniverse } from './cash-intraday.mjs';
import { scanDailyStrategiesUniverse } from './daily-strategies.mjs';
import { createCashSignalScanner, istSessionFraction } from './cash-signal-scanner.mjs';
import { createFiiDiiScanner } from './fii-dii-scanner.mjs';
import { createNewsScanner } from './news-scanner.mjs';
import { normalizeHistoricalCandles, validateHistoryRequest } from './history.mjs';
import { INDIA_VIX_INDEX, PINNED_INDEXES, pinnedIndexForSymbol } from './market-instruments.mjs';
import { analyzeIndexIntraday, computeNiftyVixRange } from './index-overview.mjs';
import { createSignalScanner } from './signal-scanner.mjs';
import { createOptionResponseCache, validateExpiry } from './options.mjs';
import { openStore } from './storage.mjs';
import { analyzeStock } from './stock-analysis.mjs';
import { UpstoxApiError, UpstoxClient } from './upstox.mjs';
import { buildWorkbookXlsx } from './xlsx.mjs';
import { computeMarketBreadth } from './market-breadth.mjs';
import { backtestCashSignalsToLog, gradeSignalHistoryRows, runCashStrategyBacktest, runFnoStrategyBacktest } from './signal-backtest.mjs';
import { createAutoScheduler } from './auto-scheduler.mjs';
import { basicAuthConfigFromEnv, isAuthorizedRequest, sendAuthChallenge } from './auth.mjs';

const databasePath = process.env.MARKETSCOPE_DB_PATH ?? resolve('../data/marketscope.sqlite');
const frontendPath = resolve('../dist');
const dashboardOrigin = process.env.DASHBOARD_ORIGIN;
const listenHost = process.env.HOST || '127.0.0.1';
const authConfig = basicAuthConfigFromEnv(process.env);
const store = openStore(databasePath);
const upstox = new UpstoxClient({ analyticsToken: process.env.UPSTOX_ANALYTICS_TOKEN });
const liveFnoFeed = createLiveFnoFeed({ analyticsToken: process.env.UPSTOX_ANALYTICS_TOKEN, store, staticInstrumentKeys: [...PINNED_INDEXES.map(({ instrumentKey }) => instrumentKey), INDIA_VIX_INDEX.instrumentKey] });
const optionCache = createOptionResponseCache();
const historyCache = createOptionResponseCache();
const fundamentalsCache = createOptionResponseCache();
const sectionCache = createOptionResponseCache({ maxEntries: 500 });

function invalidateSectionCaches(scope = 'all') {
  const clearQuotes = () => {
    for (const prefix of ['watchlist', 'market-breadth', 'fno-', 'cash-', 'analysis:']) {
      sectionCache.invalidateMatching(prefix);
    }
    historyCache.invalidateMatching('overview:');
  };
  if (scope === 'quotes') return clearQuotes();
  if (scope === 'fno') {
    for (const prefix of ['fno-', 'watchlist', 'analysis:', 'signal-history:']) sectionCache.invalidateMatching(prefix);
    historyCache.invalidateMatching('signal-history:');
    historyCache.invalidateMatching('backtest:');
    return;
  }
  if (scope === 'cash') {
    for (const prefix of ['cash-', 'watchlist', 'market-breadth', 'analysis:', 'signal-history:']) sectionCache.invalidateMatching(prefix);
    historyCache.invalidateMatching('signal-history:');
    historyCache.invalidateMatching('backtest:');
    historyCache.invalidateMatching('daily-strategies:');
    return;
  }
  if (scope === 'intraday') return sectionCache.invalidateMatching('cash-intraday');
  if (scope === 'news') return sectionCache.invalidateMatching('news:');
  if (scope === 'fii-dii') {
    sectionCache.invalidateMatching('fii-dii:');
    sectionCache.invalidateMatching('market-breadth');
    return;
  }
  if (scope === 'universe') {
    for (const prefix of ['cash-', 'watchlist', 'market-breadth', 'analysis:', 'news:', 'stock-fields']) sectionCache.invalidateMatching(prefix);
    return;
  }
  if (scope === 'pins') {
    sectionCache.invalidateMatching('watchlist');
    return;
  }
  for (const prefix of ['watchlist', 'market-breadth', 'fno-', 'cash-', 'analysis:', 'news:', 'fii-dii:', 'signal-history:', 'stock-fields']) {
    sectionCache.invalidateMatching(prefix);
  }
  historyCache.invalidateMatching('signal-history:');
  historyCache.invalidateMatching('backtest:');
  historyCache.invalidateMatching('daily-strategies:');
}

async function optionChainSnapshot(underlying, expiry) {
  const cacheKey = `chain:${underlying.instrument_key}:${expiry}`;
  return optionCache.get(cacheKey, 2_000, () => upstox.getPutCallOptionChain(underlying.instrument_key, expiry));
}

async function resolveNearestIndexExpiry(instrumentKey, requestedExpiry = 'auto') {
  if (requestedExpiry && requestedExpiry !== 'auto') return validateExpiry(requestedExpiry, { required: true });
  try {
    const contracts = await optionCache.get(`contracts:${instrumentKey}:all`, 10 * 60_000, () => upstox.getOptionContracts(instrumentKey));
    const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const expiries = [...new Set((Array.isArray(contracts) ? contracts : []).map((row) => row.expiry).filter((date) => date && date >= todayIst))].sort();
    if (expiries.length) return expiries[0];
  } catch { /* fall back to current_month */ }
  return 'current_month';
}

async function indexSessionCandles(instrumentKey, interval = '5') {
  try {
    const intraday = await upstox.getIntradayCandles({ instrumentKey, unit: 'minutes', interval });
    const normalized = normalizeHistoricalCandles(intraday?.candles ?? []);
    if (normalized.length) return { candles: normalized, sessionMode: 'live' };
  } catch { /* fall back to latest completed session */ }

  const today = new Date().toISOString().slice(0, 10);
  const fiveDaysAgo = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10);
  const history = validateHistoryRequest({ unit: 'minutes', interval, from: fiveDaysAgo, to: today });
  const payload = await historyCache.get(
    `overview-fallback:${instrumentKey}:${interval}:${today}`,
    60_000,
    () => upstox.getHistoricalCandles({ instrumentKey, ...history })
  );
  const all = normalizeHistoricalCandles(payload?.candles ?? []);
  if (!all.length) return { candles: [], sessionMode: 'empty' };
  const latestDate = String(all.at(-1).timestamp).slice(0, 10);
  return {
    candles: all.filter((candle) => String(candle.timestamp).slice(0, 10) === latestDate),
    sessionMode: 'latest_session'
  };
}

async function indexOverviewSnapshot(intervalInput = '5', expiryInput = 'auto') {
  const interval = ['1', '5', '15'].includes(String(intervalInput)) ? String(intervalInput) : '5';
  const overviewIndexes = PINNED_INDEXES.filter((item) => item.symbol === 'NIFTY50' || item.symbol === 'BANKNIFTY');
  return historyCache.get(`overview:${interval}:${expiryInput}`, 4_000, async () => {
    let ltpByKey = new Map();
    const ltpKeys = [...overviewIndexes.map((item) => item.instrumentKey), INDIA_VIX_INDEX.instrumentKey];
    try {
      const ltpPayload = await upstox.getLtp(ltpKeys);
      for (const [responseKey, quote] of Object.entries(ltpPayload ?? {})) {
        const key = quote?.instrument_token ?? String(responseKey).replace(':', '|');
        ltpByKey.set(key, { lastPrice: quote.last_price, closePrice: quote.cp, receivedAt: Date.now() });
        if (quote?.last_price != null) {
          store.ingestQuote({
            instrumentKey: key,
            lastPrice: quote.last_price,
            closePrice: quote.cp,
            lastTradedQuantity: quote.ltq,
            cumulativeVolume: quote.volume,
            receivedAt: Date.now()
          });
        }
      }
    } catch { /* fallback to store quotes */ }

    const storedQuotes = store.latestQuotesByInstrumentKeys(ltpKeys);
    const items = await Promise.all(overviewIndexes.map(async (instrument, indexPos) => {
      const quote = ltpByKey.get(instrument.instrumentKey) ?? storedQuotes[indexPos] ?? null;
      const resolvedExpiry = await resolveNearestIndexExpiry(instrument.instrumentKey, expiryInput);
      const [{ candles, sessionMode }, chain] = await Promise.all([
        indexSessionCandles(instrument.instrumentKey, interval).catch(() => ({ candles: [], sessionMode: 'error' })),
        optionChainSnapshot({ instrument_key: instrument.instrumentKey }, resolvedExpiry).catch(() => [])
      ]);
      return {
        ...analyzeIndexIntraday({ instrument, candles, quote, chain, expiry: resolvedExpiry }),
        interval,
        sessionMode
      };
    }));

    let vixQuote = ltpByKey.get(INDIA_VIX_INDEX.instrumentKey)
      ?? [...ltpByKey.entries()].find(([k]) => k.toLowerCase() === INDIA_VIX_INDEX.instrumentKey.toLowerCase())?.[1]
      ?? storedQuotes[overviewIndexes.length]
      ?? null;
    if (vixQuote?.lastPrice == null) {
      const vixSession = await indexSessionCandles(INDIA_VIX_INDEX.instrumentKey, interval).catch(() => null);
      const latestCandle = vixSession?.candles?.at(-1);
      if (latestCandle?.close != null) {
        const prevCandle = vixSession.candles.length > 1 ? vixSession.candles[0] : null;
        vixQuote = { lastPrice: latestCandle.close, closePrice: prevCandle?.open ?? null, receivedAt: Date.now() };
      } else {
        let dailyVix = store.dailyCandles(INDIA_VIX_INDEX.instrumentKey, 2);
        if (!dailyVix.length) {
          const today = new Date().toISOString().slice(0, 10);
          const weekAgo = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
          const histReq = validateHistoryRequest({ unit: 'days', interval: '1', from: weekAgo, to: today });
          const histPayload = await historyCache.get(
            `vix-daily:${histReq.to}:${histReq.from}`,
            300_000,
            () => upstox.getHistoricalCandles({ instrumentKey: INDIA_VIX_INDEX.instrumentKey, ...histReq })
          ).catch(() => null);
          dailyVix = normalizeHistoricalCandles(histPayload?.candles ?? []);
        }
        const latestDaily = dailyVix.at(-1);
        if (latestDaily?.close != null) {
          vixQuote = { lastPrice: latestDaily.close, closePrice: dailyVix.length > 1 ? dailyVix.at(-2).close : null, receivedAt: Date.now() };
        }
      }
    }
    const niftyItem = items.find((item) => item.instrument?.symbol === 'NIFTY50');
    const indiaVix = computeNiftyVixRange({
      niftyPrice: niftyItem?.quote?.lastPrice,
      vixValue: vixQuote?.lastPrice,
      vixPrevClose: vixQuote?.closePrice,
      vixReceivedAt: vixQuote?.receivedAt,
      optionMetrics: niftyItem?.optionMetrics ?? null,
      expiry: niftyItem?.expiry ?? null
    });
    return { interval, expiry: expiryInput, fetchedAt: Date.now(), indexes: items, indiaVix };
  });
}

async function dailyHistorySnapshot(instrument) {
  const instrumentKey = instrument.instrumentKey ?? instrument.instrument_key;
  if (!instrumentKey) throw new Error('No instrument key is available for daily history.');
  // The shared Cash universe includes FnO stocks. This updates only the date
  // range after the newest stored candle, then reads the local compact cache.
  await cashSignalScanner.ensureInstrumentHistory({ instrument_key: instrumentKey });
  const coverage = store.dailyHistoryCoverage(instrumentKey);
  return {
    unit: 'days', interval: '1', from: coverage.earliestDate, to: coverage.latestDate,
    candles: store.dailyCandles(instrumentKey, 260)
  };
}

function scannerUniverse() {
  const indexes = PINNED_INDEXES.map((index) => ({ ...index, isIndex: true }));
  const stocks = store.listMapped('FNO', 500).map((stock) => ({ symbol: stock.symbol, displayName: stock.display_name, instrumentKey: stock.instrument_key, exchange: stock.exchange, segment: stock.upstox_segment, isIndex: false }));
  return [...indexes, ...stocks];
}
const liveAlerts = [];
const seenAlertKeys = new Set();

function pushAlert(entry) {
  const sessionKey = `${entry.sessionDate ?? 'live'}:${entry.symbol}:${entry.signal}`;
  if (seenAlertKeys.has(sessionKey)) return;
  if (seenAlertKeys.size > 2_000) seenAlertKeys.clear();
  seenAlertKeys.add(sessionKey);
  liveAlerts.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ...entry });
  if (liveAlerts.length > 40) liveAlerts.length = 40;
}

function decodeTokenMeta(token) {
  const raw = String(token ?? '').trim();
  if (!raw) return { configured: false, expiresAt: null, daysLeft: null, expired: false };
  try {
    const payloadSegment = raw.split('.')[1];
    if (!payloadSegment) return { configured: true, expiresAt: null, daysLeft: null, expired: false };
    const decoded = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
    const expMs = Number.isFinite(Number(decoded?.exp)) ? Number(decoded.exp) * 1000 : null;
    if (!expMs) return { configured: true, expiresAt: null, daysLeft: null, expired: false };
    const now = Date.now();
    return {
      configured: true,
      expiresAt: expMs,
      daysLeft: Math.round(((expMs - now) / 86_400_000) * 10) / 10,
      expired: expMs <= now
    };
  } catch {
    return { configured: true, expiresAt: null, daysLeft: null, expired: false };
  }
}

function currentFiscalStart(now = new Date()) {
  const year = now.getUTCFullYear();
  const fiscalYear = now.getUTCMonth() >= 3 ? year : year - 1;
  return `${fiscalYear}-04-01`;
}

const signalCandleSyncCooldown = new Map();
const istYmdFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function expectedCompletedSessionDate(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date(nowMs));
  const part = (type) => parts.find((item) => item.type === type)?.value ?? '';
  const istDate = `${part('year')}-${part('month')}-${part('day')}`;
  const weekday = part('weekday');
  const minutesOfDay = Number(part('hour')) * 60 + Number(part('minute'));
  const isMarketClosedForToday = !['Sat', 'Sun'].includes(weekday) && minutesOfDay >= 15 * 60 + 40;
  if (isMarketClosedForToday) return { istDate, completedDate: istDate, isMarketClosedForToday };
  if (weekday === 'Sat') return { istDate, completedDate: new Date(Date.parse(`${istDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10), isMarketClosedForToday: false };
  if (weekday === 'Sun') return { istDate, completedDate: new Date(Date.parse(`${istDate}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10), isMarketClosedForToday: false };
  const backDays = weekday === 'Mon' ? 3 : 1;
  return { istDate, completedDate: new Date(Date.parse(`${istDate}T00:00:00Z`) - backDays * 86_400_000).toISOString().slice(0, 10), isMarketClosedForToday: false };
}

async function ensureSignalHistoryRecentCandles(rows, candlesByKey, fromDate) {
  if (!upstox.analyticsToken || !rows.length) return { updated: false, liveOpens: new Map() };
  const { istDate, completedDate } = expectedCompletedSessionDate();
  const now = Date.now();
  const missingKeys = [];
  const seenKeys = new Set();
  for (const row of rows) {
    const key = row.instrumentKey;
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    const lastDate = String(candlesByKey.get(key)?.at(-1)?.timestamp ?? '').slice(0, 10);
    if (lastDate >= completedDate) continue;
    if (now - (signalCandleSyncCooldown.get(key) ?? 0) < 120_000) continue;
    missingKeys.push({ key, lastDate });
  }
  if (!missingKeys.length) return { updated: false, liveOpens: new Map() };

  let updated = false;
  const liveOpens = new Map();
  // Step 1: Single bulk getFullQuotes call (<200ms for up to 500 keys) gives the latest OHLC bar & LTP cleanly.
  try {
    const payload = await upstox.getFullQuotes(missingKeys.slice(0, 500).map((item) => item.key));
    const receivedAt = Date.now();
    for (const [responseKey, quote] of Object.entries(payload ?? {})) {
      const key = quote?.instrument_token ?? String(responseKey).replace(':', '|');
      if (!key) continue;
      if (Number(quote?.last_price) > 0) {
        store.ingestQuote({
          instrumentKey: key,
          lastPrice: quote.last_price,
          closePrice: quote.prev_close_price ?? quote.cp ?? null,
          lastTradedQuantity: quote.ltq ?? null,
          cumulativeVolume: quote.volume ?? null,
          receivedAt
        });
      }
      const ohlc = quote?.ohlc;
      const tsMs = Number(ohlc?.ts);
      const barDate = Number.isFinite(tsMs) && tsMs > 0 ? istYmdFormatter.format(new Date(tsMs)) : null;
      const open = Number(ohlc?.open);
      const high = Number(ohlc?.high);
      const low = Number(ohlc?.low);
      const close = Number(ohlc?.close) > 0 ? Number(ohlc.close) : Number(quote?.last_price);
      if (barDate && open > 0 && close > 0) {
        if (barDate <= completedDate) {
          store.saveDailyHistory(key, [{
            timestamp: barDate,
            open,
            high: high > 0 ? high : Math.max(open, close),
            low: low > 0 ? low : Math.min(open, close),
            close,
            volume: Number(ohlc?.volume ?? quote?.volume ?? 0)
          }], receivedAt);
          signalCandleSyncCooldown.set(key, receivedAt);
          updated = true;
        } else if (barDate === istDate) {
          liveOpens.set(key, { tradingDate: barDate, open, bucketStartMs: receivedAt });
        }
      }
    }
  } catch { /* fall through to historical fallback if needed */ }

  // Step 2: Fetch historical candles only for any key that still has multi-day gaps before completedDate.
  const stillMissing = missingKeys.filter(({ key }) => !signalCandleSyncCooldown.has(key) || (now - (signalCandleSyncCooldown.get(key) ?? 0) >= 120_000)).slice(0, 25);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(10, stillMissing.length) }, async () => {
    while (cursor < stillMissing.length) {
      const item = stillMissing[cursor++];
      try {
        const payload = await upstox.getHistoricalCandles({ instrumentKey: item.key, unit: 'days', interval: '1', from: item.lastDate || fromDate, to: istDate });
        const candles = (payload?.candles ?? []).map(([timestamp, open, high, low, close, volume]) => ({ timestamp, open, high, low, close, volume }));
        if (candles.length) {
          store.saveDailyHistory(item.key, candles, Date.now());
          signalCandleSyncCooldown.set(item.key, Date.now());
          updated = true;
        }
      } catch { /* leave cooldown unset on transient error so next request can retry */ }
    }
  });
  await Promise.all(workers);
  return { updated, liveOpens };
}

function oldestSessionFromDate(rows) {
  let oldest = '';
  for (const row of rows ?? []) {
    if (row.sessionDate && (!oldest || row.sessionDate < oldest)) oldest = row.sessionDate;
  }
  return oldest || new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
}

async function buildGroupedSignalHistory({ strategy = 'all', perDay = 20, expandDates = [], maxDays = 365 } = {}) {
  const expandedSet = new Set((expandDates ?? []).filter(Boolean));
  let allRows = store.signalHistoryRanked({ strategy, maxDays });
  if (!allRows.length) {
    return { rows: [], dayGroups: [], summaries: [], totalLogged: 0, perDay };
  }
  const keys = allRows.map((row) => row.instrumentKey).filter(Boolean);
  const fromDate = oldestSessionFromDate(allRows);
  let candlesByKey = store.listDailyCandlesForKeys(keys, fromDate);
  const prioritized = allRows.slice().sort((left, right) => (left.dayRank ?? 999) - (right.dayRank ?? 999));
  const syncResult = await ensureSignalHistoryRecentCandles(prioritized, candlesByKey, fromDate);
  if (syncResult.updated) {
    allRows = store.signalHistoryRanked({ strategy, maxDays });
    candlesByKey = store.listDailyCandlesForKeys(keys, fromDate);
  }
  const latestQuoteByKey = store.latestQuotesMap();
  const todayOpenByKey = store.latestIntradayOpensMap();
  for (const [key, openInfo] of syncResult.liveOpens) {
    if (!todayOpenByKey.has(key)) todayOpenByKey.set(key, openInfo);
  }
  const graded = gradeSignalHistoryRows({ rows: allRows, candlesByKey, latestQuoteByKey, todayOpenByKey });

  const grouped = new Map();
  for (const row of graded.rows) {
    let bucket = grouped.get(row.sessionDate);
    if (!bucket) {
      bucket = [];
      grouped.set(row.sessionDate, bucket);
    }
    bucket.push(row);
  }

  const dayGroups = [];
  const visibleRows = [];
  const avg = (vals) => {
    const clean = vals.filter(Number.isFinite);
    return clean.length ? Number((clean.reduce((sum, v) => sum + v, 0) / clean.length).toFixed(2)) : null;
  };
  const winPct = (vals) => {
    const clean = vals.filter(Number.isFinite);
    return clean.length ? Number(((clean.filter((v) => v > 0).length / clean.length) * 100).toFixed(1)) : null;
  };

  for (const [sessionDate, list] of grouped.entries()) {
    const expanded = expandedSet.has(sessionDate) || list.length <= perDay;
    const shown = expanded ? list : list.slice(0, perDay);
    visibleRows.push(...shown);
    dayGroups.push({
      sessionDate,
      totalSignals: list.length,
      shownCount: shown.length,
      expanded,
      hasMore: list.length > shown.length,
      nextDayDate: list.find((item) => item.nextDayDate)?.nextDayDate ?? null,
      latestDate: list.find((item) => item.latestDate)?.latestDate ?? null,
      avgOpenToLatest: avg(shown.map((item) => item.retOpenToLatest)),
      winRateOpenToLatest: winPct(shown.map((item) => item.retOpenToLatest)),
      avgCloseToLatest: avg(shown.map((item) => item.retLatest)),
      winRateCloseToLatest: winPct(shown.map((item) => item.retLatest)),
      rows: shown
    });
  }

  const closeEvaluated = graded.rows.filter((r) => Number.isFinite(r.retLatest));
  const closeWins = closeEvaluated.filter((r) => r.retLatest > 0).length;
  const latestDateOverall = graded.rows.map((r) => r.latestDate).filter(Boolean).sort().at(-1) ?? null;
  const bestTrade = closeEvaluated.length
    ? closeEvaluated.reduce((best, r) => (r.retLatest > best.retLatest ? r : best), closeEvaluated[0])
    : null;
  const worstTrade = closeEvaluated.length
    ? closeEvaluated.reduce((worst, r) => (r.retLatest < worst.retLatest ? r : worst), closeEvaluated[0])
    : null;

  const ruleEvaluated = graded.rows.filter((r) => Number.isFinite(r.rule10_7Return));
  const ruleTargets = graded.rows.filter((r) => r.rule10_7Outcome === 'TARGET_10').length;
  const ruleStops = graded.rows.filter((r) => r.rule10_7Outcome === 'STOP_7').length;
  const ruleSkippedGap = graded.rows.filter((r) => r.rule10_7Outcome === 'SKIP_GAP').length;
  const ruleOpen = graded.rows.filter((r) => r.rule10_7Outcome === 'OPEN').length;

  return {
    rows: visibleRows,
    dayGroups,
    summaries: graded.summaries,
    overall: {
      totalSignals: graded.rows.length,
      evaluated: closeEvaluated.length,
      wins: closeWins,
      winRateCloseToLatest: closeEvaluated.length ? Number(((closeWins / closeEvaluated.length) * 100).toFixed(1)) : null,
      avgCloseToLatest: avg(closeEvaluated.map((r) => r.retLatest)),
      winRateOpenToLatest: winPct(graded.rows.map((r) => r.retOpenToLatest)),
      avgOpenToLatest: avg(graded.rows.map((r) => r.retOpenToLatest)),
      rule10_7: {
        evaluated: ruleEvaluated.length,
        targets: ruleTargets,
        stops: ruleStops,
        open: ruleOpen,
        skippedGap: ruleSkippedGap,
        avgReturn: avg(ruleEvaluated.map((r) => r.rule10_7Return))
      },
      latestDate: latestDateOverall,
      bestTrade: bestTrade ? { symbol: bestTrade.symbol, sessionDate: bestTrade.sessionDate, retLatest: bestTrade.retLatest } : null,
      worstTrade: worstTrade ? { symbol: worstTrade.symbol, sessionDate: worstTrade.sessionDate, retLatest: worstTrade.retLatest } : null
    },
    totalLogged: graded.rows.length,
    perDay
  };
}

function collectScanAlerts(kind) {
  const pinnedSet = new Set(store.listPinnedSymbols());
  const sessionDate = store.signalFreshness().dataDate ?? new Date().toISOString().slice(0, 10);
  const nowMs = Date.now();
  if (kind === 'cash') {
    const rows = store.latestCashSignals(200);
    let topAdded = 0;
    for (const row of rows) {
      const isPinned = pinnedSet.has(row.symbol);
      const topBreakout = row.signal === 'BTST — Strong Close' || row.signal === 'Swing — Base Breakout' || row.signal === 'BTST — Momentum Breakout' || (row.signal === 'Momentum now' && row.score === 5);
      if (isPinned || (topBreakout && topAdded < 5)) {
        if (!isPinned && topBreakout) topAdded += 1;
        pushAlert({
          symbol: row.symbol,
          kind: 'CASH',
          signal: row.signal,
          score: `${row.score}/5`,
          detail: `${row.dailyChange == null ? '' : `${row.dailyChange >= 0 ? '+' : ''}${row.dailyChange}% · `}${row.businessTheme || 'Cash equity'}`,
          isPinned,
          sessionDate,
          createdAt: nowMs
        });
      }
    }
  } else if (kind === 'fno') {
    const rows = store.latestSignals(220).filter((row) => row.confidence !== 'Low');
    let topAdded = 0;
    for (const row of rows) {
      const isPinned = pinnedSet.has(row.symbol);
      const topSetup = row.confidence === 'Higher';
      if (isPinned || (topSetup && topAdded < 5)) {
        if (!isPinned && topSetup) topAdded += 1;
        pushAlert({
          symbol: row.symbol,
          kind: 'FNO',
          signal: row.signal,
          score: row.confidence,
          detail: `PCR ${row.pcr ?? '—'} · S ${row.supportStrike ?? '—'} / R ${row.resistanceStrike ?? '—'}`,
          isPinned,
          sessionDate,
          createdAt: nowMs
        });
      }
    }
  }
}

const signalScanner = createSignalScanner({
  getUniverse: scannerUniverse,
  getChain: (instrument) => upstox.getPutCallOptionChain(instrument.instrumentKey, 'current_month'),
  getHistory: async (instrument) => (await dailyHistorySnapshot(instrument)).candles,
  getBenchmarkHistory: async () => (await dailyHistorySnapshot({ instrumentKey: 'NSE_INDEX|Nifty 50' })).candles,
  saveRecord: (record) => {
    store.saveSignal(record);
    store.saveBtst({ ...record.btst, symbol: record.symbol, displayName: record.displayName, instrumentKey: record.instrumentKey, isIndex: record.isIndex, chainRows: record.chainRows, scannedAt: record.scannedAt });
  },
  clearRecords: () => { store.clearSignals(); store.clearBtst(); },
  onComplete: () => {
    store.snapshotCurrentSignals('fno');
    collectScanAlerts('fno');
    invalidateSectionCaches('fno');
  }
});
const cashSignalScanner = createCashSignalScanner({
  store,
  upstox,
  benchmarkInstrumentKey: 'NSE_INDEX|Nifty 50',
  onHistoryBatch: () => {
    historyCache.invalidateMatching('backtest:');
    historyCache.invalidateMatching('signal-history:');
    invalidateSectionCaches('cash');
    if (process.env.UPSTOX_ANALYTICS_TOKEN) cashSignalScanner.start('scan');
  },
  onScanComplete: ({ scannedAt }) => {
    store.snapshotCurrentSignals('cash', { nowMs: scannedAt });
    collectScanAlerts('cash');
    invalidateSectionCaches('cash');
  }
});
const newsScanner = createNewsScanner({ store, upstox });
const fiiDiiScanner = createFiiDiiScanner({ store, upstox });
const autoScheduler = createAutoScheduler({
  loadConfig: () => {
    const raw = store.setting('auto_scan_config')?.value;
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  },
  saveConfig: (config) => {
    store.saveSetting('auto_scan_config', JSON.stringify(config));
  },
  hasToken: () => Boolean(process.env.UPSTOX_ANALYTICS_TOKEN),
  isCashBusy: () => ['running', 'queued'].includes(cashSignalScanner.status().scan?.status),
  isFnoBusy: () => signalScanner.status().status === 'running',
  runCashScan: async () => {
    cashSignalScanner.start('scan');
  },
  runFnoScan: async () => {
    signalScanner.start();
  },
  snapshotEod: () => {
    store.snapshotCurrentSignals('all');
  },
  runDailyHistorySync: () => {
    if (!['running', 'queued'].includes(cashSignalScanner.status().history?.status)) {
      cashSignalScanner.start('history');
    }
  },
  runFiiDiiSync: () => {
    fiiDiiScanner.start();
  }
});
let shuttingDown = false;
let shutdownFinished = false;

function defaultCashHistoryStartDate() {
  return `${new Date().getUTCFullYear()}-07-01`;
}

function cashHistorySettings() {
  const stored = store.setting('cash_history_start');
  const startDate = stored?.value ?? defaultCashHistoryStartDate();
  return { startDate, updatedAt: stored?.updatedAt ?? null, coverage: store.cashHistoryCoverage(startDate) };
}

function validateCashHistoryStartDate(value) {
  const date = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Object.assign(new Error('Start date must use YYYY-MM-DD.'), { statusCode: 400, code: 'LOCAL400' });
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw Object.assign(new Error('Start date must be a valid calendar date.'), { statusCode: 400, code: 'LOCAL400' });
  if (date > new Date().toISOString().slice(0, 10)) throw Object.assign(new Error('Start date cannot be in the future.'), { statusCode: 400, code: 'LOCAL400' });
  return date;
}

async function readJson(request, maxBytes = 1_048_576) {
  let body = '';
  let byteLength = 0;
  for await (const chunk of request) {
    byteLength += chunk.length;
    if (byteLength > maxBytes) throw Object.assign(new Error('Request payload too large.'), { statusCode: 413, code: 'LOCAL413' });
    body += chunk;
  }
  try { return JSON.parse(body || '{}'); } catch { throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400, code: 'LOCAL400' }); }
}

function json(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...(dashboardOrigin ? { 'Access-Control-Allow-Origin': dashboardOrigin, Vary: 'Origin' } : {})
  });
  response.end(JSON.stringify(body));
}

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

async function serveFrontend(request, response, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) return false;
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = resolve(frontendPath, relativePath);
  if (filePath !== frontendPath && !filePath.startsWith(`${frontendPath}${sep}`)) return false;
  try {
    const content = await readFile(filePath);
    response.writeHead(200, { 'Content-Type': contentTypes[extname(filePath)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    if (request.method === 'GET') response.end(content); else response.end();
    return true;
  } catch {
    return false;
  }
}

async function resolveFno(limit) {
  const candidates = store.listUnmapped('FNO', limit);
  const resolved = [];
  const unresolved = [];
  for (const candidate of candidates) {
    const instrument = await upstox.searchNseEquity(candidate.symbol);
    if (!instrument) { unresolved.push(candidate.symbol); continue; }
    store.saveMapping({
      symbol: candidate.symbol,
      instrumentKey: instrument.instrument_key,
      upstoxSegment: instrument.segment,
      exchange: instrument.exchange,
      instrumentType: instrument.instrument_type,
      verifiedAt: Date.now()
    });
    resolved.push(candidate.symbol);
  }
  return { attempted: candidates.length, resolved, unresolved };
}

function mappedInstrumentPayload(instrument) {
  return {
    symbol: instrument.symbol,
    displayName: instrument.display_name,
    sector: instrument.sector,
    industry: instrument.industry,
    basicIndustry: instrument.basic_industry,
    businessTheme: instrument.business_theme,
    businessSpecialization: instrument.business_specialization,
    ownership: instrument.ownership,
    instrumentKey: instrument.instrument_key,
    exchange: instrument.exchange,
    segment: instrument.upstox_segment
  };
}

async function resolveCashSymbol(symbol) {
  const normalized = String(symbol ?? '').trim().toUpperCase();
  if (!normalized) throw Object.assign(new Error('symbol is required.'), { statusCode: 400, code: 'LOCAL400' });
  const candidate = store.findCashUniverseSymbol(normalized);
  if (!candidate) throw Object.assign(new Error('symbol is not in the Cash classification universe.'), { statusCode: 404, code: 'LOCAL404' });
  if (candidate.instrument_key) return candidate;
  const instrument = await upstox.searchNseEquity(candidate.symbol);
  if (!instrument) throw Object.assign(new Error(`No active NSE equity mapping was found for ${candidate.symbol}.`), { statusCode: 404, code: 'LOCAL404' });
  store.saveMapping({
    symbol: candidate.symbol,
    instrumentKey: instrument.instrument_key,
    upstoxSegment: instrument.segment,
    exchange: instrument.exchange,
    instrumentType: instrument.instrument_type,
    verifiedAt: Date.now()
  });
  return store.findCashUniverseSymbol(candidate.symbol);
}

async function cashBtstSnapshot(symbol) {
  const instrument = await resolveCashSymbol(symbol);
  const [ltpPayload] = await Promise.all([
    upstox.getLtp([instrument.instrument_key]),
    cashSignalScanner.ensureInstrumentHistory(instrument)
  ]);
  const quote = Object.values(ltpPayload)[0];
  if (!quote) throw Object.assign(new Error('No quote was returned for the selected Cash stock.'), { statusCode: 502, code: 'LOCAL502' });
  store.ingestQuote({
    instrumentKey: quote.instrument_token ?? instrument.instrument_key,
    lastPrice: quote.last_price,
    closePrice: quote.cp,
    lastTradedQuantity: quote.ltq,
    cumulativeVolume: quote.volume,
    receivedAt: Date.now()
  });
  const latestQuote = store.latestQuotesByInstrumentKeys([instrument.instrument_key])[0];
  const candles = store.dailyCandles(instrument.instrument_key, 2_000);
  return {
    instrument: mappedInstrumentPayload(instrument),
    quote: latestQuote,
    history: { from: candles[0]?.timestamp ?? null, to: candles.at(-1)?.timestamp ?? null, candleCount: candles.length },
    analysis: analyzeCashBtst({ symbol: instrument.symbol, displayName: instrument.display_name, businessTheme: instrument.business_theme, businessSpecialization: instrument.business_specialization, instrumentKey: instrument.instrument_key, candles })
  };
}

function isinFromInstrument(instrument) {
  const isin = String(instrument?.instrument_key ?? '').split('|').at(-1);
  if (!/^[A-Z0-9]{12}$/.test(isin)) throw Object.assign(new Error('This mapped instrument does not include a valid NSE ISIN for fundamentals.'), { statusCode: 422, code: 'LOCAL422' });
  return isin;
}

async function fundamentalsSnapshot(symbol, statementType = 'consolidated', timePeriod = 'yearly') {
  const type = statementType === 'standalone' ? 'standalone' : 'consolidated';
  const period = timePeriod === 'quarterly' ? 'quarterly' : 'yearly';
  const instrument = await resolveCashSymbol(symbol);
  const isin = isinFromInstrument(instrument);
  const cacheKey = `${isin}:${type}:${period}`;
  return fundamentalsCache.get(cacheKey, 15 * 60_000, async () => {
    const requests = {
      profile: upstox.getFundamental(isin, 'profile'),
      ratios: upstox.getFundamental(isin, 'key-ratios'),
      income: upstox.getFundamental(isin, 'income-statement', { type, time_period: period }),
      balanceSheet: upstox.getFundamental(isin, 'balance-sheet', { type }),
      cashFlow: upstox.getFundamental(isin, 'cash-flow', { type }),
      shareholdings: upstox.getFundamental(isin, 'share-holdings'),
      corporateActions: upstox.getFundamental(isin, 'corporate-actions'),
      competitors: upstox.getFundamental(isin, 'competitors')
    };
    const entries = await Promise.all(Object.entries(requests).map(async ([name, request]) => {
      try { return [name, { data: await request }]; } catch (error) { return [name, { data: null, error: error.message }]; }
    }));
    return { instrument: mappedInstrumentPayload(instrument), isin, statementType: type, timePeriod: period, ...Object.fromEntries(entries) };
  });
}

function blendQuoteIntoDailyCandles(series, quote) {
  const ohlc = quote?.ohlc;
  const tsMs = Number(ohlc?.ts);
  const barDate = Number.isFinite(tsMs) && tsMs > 0 ? istYmdFormatter.format(new Date(tsMs)) : null;
  const open = Number(ohlc?.open);
  const high = Number(ohlc?.high);
  const low = Number(ohlc?.low);
  const close = Number(quote?.last_price) > 0 ? Number(quote.last_price) : Number(ohlc?.close);
  if (!barDate || !(open > 0) || !(close > 0)) return false;
  const out = Array.isArray(series) ? series : [];
  const bar = {
    timestamp: barDate,
    open,
    high: high > 0 ? Math.max(high, open, close) : Math.max(open, close),
    low: low > 0 ? Math.min(low, open, close) : Math.min(open, close),
    close,
    volume: Number(quote?.volume ?? ohlc?.volume ?? 0)
  };
  const lastDate = out.length ? String(out.at(-1).timestamp).slice(0, 10) : '';
  if (lastDate === barDate) {
    out[out.length - 1] = bar;
    return true;
  }
  if (!lastDate || barDate > lastDate) {
    out.push(bar);
    return true;
  }
  return false;
}

async function stockAnalysisSnapshot(symbol, expiry = 'current_month', statementType = 'consolidated', timePeriod = 'yearly') {
  const instrument = await resolveCashSymbol(symbol);
  const isFno = instrument.segment === 'FNO';
  const validExpiry = isFno ? validateExpiry(expiry || 'current_month', { required: true }) : null;
  const benchmarkKey = 'NSE_INDEX|Nifty 50';

  let quotesPayload = {};
  let quoteError = null;
  let historyError = null;
  let fundamentals = null;
  let fundamentalsError = null;
  let chain = null;
  let optionError = null;

  await Promise.all([
    upstox.getFullQuotes([instrument.instrument_key, benchmarkKey])
      .then((payload) => { quotesPayload = payload ?? {}; })
      .catch((error) => { quoteError = error.message; }),
    cashSignalScanner.ensureInstrumentHistory(instrument)
      .then((res) => { if (res?.fetched) historyCache.invalidateMatching('daily-strategies:'); })
      .catch((error) => { historyError = error.message; }),
    cashSignalScanner.ensureInstrumentHistory({ instrument_key: benchmarkKey }).catch(() => null),
    fundamentalsSnapshot(instrument.symbol, statementType, timePeriod)
      .then((data) => { fundamentals = data; })
      .catch((error) => { fundamentalsError = error.message; }),
    isFno
      ? optionChainSnapshot(instrument, validExpiry)
        .then((data) => { chain = data; })
        .catch((error) => { optionError = error.message; })
      : Promise.resolve()
  ]);

  const quoteByKey = new Map();
  const receivedAt = Date.now();
  for (const [responseKey, quote] of Object.entries(quotesPayload)) {
    const key = quote?.instrument_token ?? String(responseKey).replace(':', '|');
    quoteByKey.set(key, quote);
    if (quote?.last_price != null) {
      store.ingestQuote({
        instrumentKey: key,
        lastPrice: quote.last_price,
        closePrice: quote.prev_close_price ?? quote?.ohlc?.close ?? quote.cp,
        lastTradedQuantity: quote.ltq,
        cumulativeVolume: quote.volume ?? quote?.ohlc?.volume,
        receivedAt
      });
    }
  }

  const storedFallback = store.latestQuotesByInstrumentKeys([instrument.instrument_key, benchmarkKey]);
  const liveQuote = quoteByKey.get(instrument.instrument_key) ?? storedFallback[0];
  const benchmarkQuote = quoteByKey.get(benchmarkKey) ?? storedFallback[1];
  const candles = store.dailyCandles(instrument.instrument_key, 260);
  const benchmarkCandles = store.dailyCandles(benchmarkKey, 260);
  blendQuoteIntoDailyCandles(candles, quoteByKey.get(instrument.instrument_key));
  blendQuoteIntoDailyCandles(benchmarkCandles, quoteByKey.get(benchmarkKey));
  const analysis = analyzeStock({
    instrument,
    quote: liveQuote,
    candles,
    benchmarkQuote,
    benchmarkCandles,
    chain,
    sessionFraction: quoteByKey.has(instrument.instrument_key) ? istSessionFraction() : 1
  });

  return {
    instrument: { ...mappedInstrumentPayload(instrument), allowlistSegment: instrument.segment },
    isFno,
    expiry: validExpiry,
    fetchedAt: receivedAt,
    quoteError,
    historyError,
    history: {
      from: candles[0]?.timestamp ?? null,
      to: candles.at(-1)?.timestamp ?? null,
      candleCount: candles.length,
      candles: candles.slice(-120)
    },
    analysis,
    fundamentals: fundamentals ?? { error: fundamentalsError ?? 'Fundamentals unavailable.' },
    options: isFno
      ? {
          expiry: validExpiry,
          error: optionError,
          chain: Array.isArray(chain) ? chain : [],
          analysis: analysis.optionAnalysis,
          combinedSignal: analysis.combinedSignal,
          btst: analysis.btstSignal
        }
      : null
  };
}

function fnoQuoteInstrumentKeys() {
  const instruments = store.listMapped('FNO', 500);
  return [...new Set([...PINNED_INDEXES.map(({ instrumentKey }) => instrumentKey), INDIA_VIX_INDEX.instrumentKey, ...instruments.map((instrument) => instrument.instrument_key)])];
}

async function refreshFnoQuotes(instrumentKeys = fnoQuoteInstrumentKeys()) {
  const payload = await upstox.getLtp(instrumentKeys);
  const receivedAt = Date.now();
  for (const [responseKey, quote] of Object.entries(payload)) {
    store.ingestQuote({
      // V3 REST response object keys use display syntax (for example NSE_EQ:ABC),
      // while the canonical key that matches our allowlist mapping is instrument_token.
      instrumentKey: quote.instrument_token ?? responseKey,
      lastPrice: quote.last_price,
      closePrice: quote.cp,
      lastTradedQuantity: quote.ltq,
      cumulativeVolume: quote.volume,
      receivedAt
    });
  }
  invalidateSectionCaches('quotes');
  return {
    requested: instrumentKeys.length,
    received: Object.keys(payload).length,
    removedOrphanQuotes: store.pruneUnmappedQuotes(),
    receivedAt
  };
}

async function refreshWatchlistQuotes(excludedInstrumentKeys = new Set()) {
  const instruments = store.cashUniverse(2_000).filter((instrument) => instrument.instrument_key && !excludedInstrumentKeys.has(instrument.instrument_key));
  const payload = await upstox.getLtp(instruments.map((instrument) => instrument.instrument_key));
  const receivedAt = Date.now();
  for (const [responseKey, quote] of Object.entries(payload)) {
    store.ingestQuote({
      instrumentKey: quote.instrument_token ?? responseKey,
      lastPrice: quote.last_price,
      closePrice: quote.cp,
      lastTradedQuantity: quote.ltq,
      cumulativeVolume: quote.volume,
      receivedAt
    });
  }
  invalidateSectionCaches('quotes');
  return { requested: instruments.length, received: Object.keys(payload).length, receivedAt };
}

async function refreshPinnedIndexHistory() {
  let requested = 0;
  let failed = 0;
  // Keep these sequential. Alongside the 55-stock Cash batch this stays
  // within the historical request budget while still updating every index.
  for (const index of PINNED_INDEXES) {
    try {
      const result = await cashSignalScanner.ensureInstrumentHistory({ instrument_key: index.instrumentKey });
      if (result.fetched) requested += 1;
    } catch {
      failed += 1;
    }
  }
  return { requested, failed };
}

async function refreshMarketData() {
  const fnoKeys = fnoQuoteInstrumentKeys();
  // The cash universe includes FnO names, so exclude those keys here. Each
  // quote is requested exactly once while both dashboard sections are updated.
  const [fno, cash] = await Promise.all([refreshFnoQuotes(fnoKeys), refreshWatchlistQuotes(new Set(fnoKeys))]);
  const indexes = await refreshPinnedIndexHistory();
  // Cash history intentionally includes Cash and FnO stocks. The scanner uses
  // each instrument's latest stored date and requests only uncovered sessions.
  const scan = cashSignalScanner.start('scan');
  const history = cashSignalScanner.start('history');
  const fnoSignals = process.env.UPSTOX_ANALYTICS_TOKEN && store.signalFreshness().fnoNeedsRefresh
    ? signalScanner.start()
    : signalScanner.status();
  historyCache.invalidateMatching('signal-history:');
  historyCache.invalidateMatching('backtest:');
  return { fno, cash, indexes, scan, history, fnoSignals };
}

function formatExportTimestamp(ms) {
  if (!ms) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(ms)).replace(', ', ' ');
}

function buildHitRateSheetRows(graded) {
  return [
    ['Strategy', 'Logged', 'Close→Today Eval', 'Close→Today Win %', 'Close→Today Avg %', '+10% Targets', '-7% Stops', 'Skipped >3% Gap', '+10/-7 Avg %', '+1D Win %', '+3D Win %', '+5D Win %'],
    ...graded.summaries.map((s) => [
      s.strategy,
      s.totalSignals,
      s.latest?.evaluated ?? 0,
      s.latest?.winRate ?? null,
      s.latest?.avgReturn ?? null,
      s.rule10_7?.targets ?? 0,
      s.rule10_7?.stops ?? 0,
      s.rule10_7?.skippedGap ?? 0,
      s.rule10_7?.avgReturn ?? null,
      s.oneDay?.winRate ?? null,
      s.threeDay?.winRate ?? null,
      s.fiveDay?.winRate ?? null
    ]),
    [],
    ['Session Date', 'Symbol', 'Strategy', 'Signal', 'Score', 'Day Close', 'Today Close', 'Close→Today %', 'Next Open', 'Open→Today %', 'Rule (+10/-7)', 'Rule %', '+1D %', '+3D %', '+5D %'],
    ...graded.rows.map((row) => [
      row.sessionDate,
      row.symbol,
      row.strategy,
      row.signal,
      row.rankScore ?? row.score,
      row.dayClose ?? row.entryPrice,
      row.latestClose,
      row.retLatest,
      row.nextDayOpen,
      row.retOpenToLatest,
      row.rule10_7Outcome,
      row.rule10_7Return,
      row.ret1d,
      row.ret3d,
      row.ret5d
    ])
  ];
}

function gradeHistorySubset(strategy = 'all', limit = 5_000) {
  const historyRows = store.signalHistory({ strategy, limit });
  if (!historyRows.length) return { rows: [], summaries: [] };
  const keys = historyRows.map((row) => row.instrumentKey).filter(Boolean);
  const fromDate = oldestSessionFromDate(historyRows);
  const historyCandlesByKey = store.listDailyCandlesForKeys(keys, fromDate);
  return gradeSignalHistoryRows({
    rows: historyRows,
    candlesByKey: historyCandlesByKey,
    latestQuoteByKey: store.latestQuotesMap(),
    todayOpenByKey: store.latestIntradayOpensMap()
  });
}

function exportWorkbook({ scope = 'all', strategyReport = null, strategyKey = 'ALL' } = {}) {
  const freshness = store.signalFreshness();
  const dataDate = freshness.dataDate;
  const fileStem = dataDate && /^\d{4}-\d{2}-\d{2}$/.test(dataDate) ? dataDate.slice(5) : (dataDate ?? 'signals');
  const activeCashSet = new Set(['Swing — Base Breakout', 'BTST — Strong Close', 'Pullback Buy — EMA Dip & Retest', 'BTST — Momentum Breakout', 'Swing — Consolidation Breakout', 'Ride the Trend — EMA Pullback', 'Breakout Retest', 'Momentum now', 'Momentum building']);
  const cashSignals = store.latestCashSignals(500)
    .filter((row) => activeCashSet.has(row.signal))
    .sort((left, right) => {
      if (left.signal !== right.signal && (left.signal.startsWith('BTST') || left.signal === 'Momentum now')) return -1;
      if (left.signal !== right.signal && (right.signal.startsWith('BTST') || right.signal === 'Momentum now')) return 1;
      return (right.rankScore ?? right.score ?? 0) - (left.rankScore ?? left.score ?? 0);
    });
  const fnoSetups = store.latestSignals(220).filter((row) => row.confidence !== 'Low');
  const fnoBtst = store.latestBtst(40);

  const cashSheet = {
    name: 'Cash',
    rows: [
      ['Symbol', 'Price', 'Strategy', '1D %', '5D %', '20D %', 'RVOL', 'RSI14', 'CLV %', 'Score', 'Theme', 'Scanned'],
      ...cashSignals.map((row) => [
        row.symbol,
        row.close,
        row.signal,
        row.dailyChange,
        row.fiveDayReturn,
        row.twentyDayReturn ?? row.tenDayReturn,
        row.volumeRatio,
        row.rsi14,
        row.closePosition,
        row.rankScore ?? row.score,
        row.businessTheme,
        formatExportTimestamp(row.scannedAt)
      ])
    ]
  };
  const fnoSheet = {
    name: 'FnO',
    rows: [
      ['Symbol', 'Price', 'Reason', 'Type', 'Confidence', 'Score', 'PCR', 'Support', 'Resistance', 'Scanned', 'Details'],
      ...fnoSetups.map((row) => [
        row.symbol,
        row.spot,
        row.signal,
        'Combined setup',
        row.confidence,
        row.score,
        row.pcr,
        row.supportStrike,
        row.resistanceStrike,
        formatExportTimestamp(row.scannedAt),
        `${row.chartBias} · ${row.optionBias}`
      ]),
      ...fnoBtst.map((row) => [
        row.symbol,
        row.spot,
        row.signal,
        'BTST watch',
        row.confidence,
        row.checks,
        row.pcr,
        row.supportStrike,
        row.resistanceStrike,
        formatExportTimestamp(row.scannedAt),
        row.reason
      ])
    ]
  };

  if (scope === 'hitrate') {
    const cashGraded = gradeHistorySubset('cash', 5_000);
    const fnoGraded = gradeHistorySubset('fno', 5_000);
    const workbook = buildWorkbookXlsx([
      { name: 'Cash', rows: buildHitRateSheetRows(cashGraded) },
      { name: 'FnO', rows: buildHitRateSheetRows(fnoGraded) }
    ]);
    return { filename: `${fileStem}-hit-rate.xlsx`, workbook, freshness };
  }

  if (scope === 'cash') {
    return { filename: `${fileStem}-cash.xlsx`, workbook: buildWorkbookXlsx([cashSheet]), freshness };
  }

  if (scope === 'fno') {
    return { filename: `${fileStem}-fno.xlsx`, workbook: buildWorkbookXlsx([fnoSheet]), freshness };
  }

  if (scope === 'strategies') {
    const isIpoScope = strategyKey === 'IPO' || strategyKey.startsWith('IPO:');
    const ipoYearFilter = strategyKey.startsWith('IPO:') ? strategyKey.slice(4) : null;
    const list = isIpoScope
      ? (ipoYearFilter && ipoYearFilter !== 'ALL'
          ? (strategyReport?.ipo?.byYear?.[ipoYearFilter] ?? [])
          : (strategyReport?.ipo?.topAll ?? []))
      : strategyKey === 'ALL'
        ? (strategyReport?.topAll ?? [])
        : (strategyReport?.byStrategy?.[strategyKey] ?? []);
    const stratSheet = {
      name: isIpoScope ? 'IPO_Strategies' : 'Strategies',
      rows: [
        ['Symbol', 'Strategy', 'Category', 'Pattern', 'Sector', 'QuantScore', 'Tier', 'Stage', 'Clean%', 'VolRatio', 'Close', '1D%', '20D%', 'TurnoverCr', 'IPOYear', 'ListingDate', 'Day1High', 'VsDay1High%', 'Date'],
        ...list.map((r) => {
          const ind = r.indicators ?? {};
          return [r.symbol, r.strategy, r.category, r.pattern, r.sector ?? ind.sector, r.quantScore ?? r.rankScore, r.classification, r.stage, ind.cleanliness, ind.volRatio, ind.close, ind.dailyPct, ind.ret20d, ind.turnoverCr, r.ipoYear ?? ind.ipoYear ?? '', r.listingDate ?? ind.listingDate ?? '', ind.day1High ?? '', ind.diffFromDay1HighPct ?? '', ind.date];
        })
      ]
    };
    return { filename: `${fileStem}-${isIpoScope ? 'ipo-' : ''}strategies.xlsx`, workbook: buildWorkbookXlsx([stratSheet]), freshness };
  }

  const allGraded = gradeHistorySubset('all', 5_000);
  const workbook = buildWorkbookXlsx([
    cashSheet,
    fnoSheet,
    { name: 'HitRate', rows: buildHitRateSheetRows({ summaries: allGraded.summaries, rows: allGraded.rows.slice(0, 500) }) }
  ]);
  return { filename: `${fileStem}.xlsx`, workbook, freshness };
}

function requiredFnoUnderlying(symbol) {
  const normalizedSymbol = String(symbol ?? '').trim().toUpperCase();
  if (!normalizedSymbol) throw Object.assign(new Error('symbol is required.'), { statusCode: 400, code: 'LOCAL400' });
  const instrument = store.findMappedBySymbol('FNO', normalizedSymbol);
  if (!instrument) throw Object.assign(new Error('symbol is not a mapped F&O underlying.'), { statusCode: 404, code: 'LOCAL404' });
  return instrument;
}

function allowedMarketInstrument(symbol) {
  const index = pinnedIndexForSymbol(symbol);
  if (index) return index;
  const stock = requiredFnoUnderlying(symbol);
  return { symbol: stock.symbol, displayName: stock.display_name, instrumentKey: stock.instrument_key, exchange: stock.exchange, segment: stock.upstox_segment, sortOrder: null };
}

let intradayScanInFlight = null;

function readIntradayMeta() {
  const raw = store.setting('cash_intraday_meta')?.value;
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function parseCleanlinessParam(raw) {
  if (raw == null || raw === '' || String(raw).toLowerCase() === 'auto') return 'auto';
  const num = Number(raw);
  return Number.isFinite(num) ? Math.min(Math.max(num, 30), 90) : 'auto';
}

async function buildDailyStrategyScan({
  includeLiveQuotes = false,
  minTurnoverCr = 10,
  perStrategyLimit = 18,
  minCleanliness = 'auto',
  minQuantScore = 65,
  strictEligibility = false
} = {}) {
  const candlesByKey = store.listDailyCandleSeriesSince('1900-01-01');
  const instruments = store.listMappedUniverse();
  let liveBlendedCount = 0;

  if (includeLiveQuotes && upstox.analyticsToken) {
    const benchmarkKey = 'NSE_INDEX|Nifty 50';
    const quotePayload = await upstox.getFullQuotes([benchmarkKey, ...instruments.map((row) => row.instrument_key)]);
    for (const [responseKey, quote] of Object.entries(quotePayload ?? {})) {
      const key = quote?.instrument_token ?? String(responseKey).replace(':', '|');
      if (!key) continue;
      const series = candlesByKey.get(key) ?? [];
      if (blendQuoteIntoDailyCandles(series, quote)) {
        candlesByKey.set(key, series);
        liveBlendedCount += 1;
      }
    }
  }

  const benchmarkCandles = candlesByKey.get('NSE_INDEX|Nifty 50') ?? store.dailyCandles('NSE_INDEX|Nifty 50', 260);
  const historyStartDate = store.setting('cash_history_start')?.value ?? null;
  const report = scanDailyStrategiesUniverse({
    instruments,
    candlesByKey,
    benchmarkCandles,
    historyStartDate,
    perStrategyLimit,
    topAllLimit: 24,
    minCleanliness,
    minQuantScore,
    strictEligibility,
    minTurnoverRupees: Math.max(Number(minTurnoverCr) || 10, 10) * 10_000_000
  });
  return { ...report, liveBlendedCount };
}

let exchangeTokenSyncInFlight = null;
async function ensureExchangeTokens() {
  if (exchangeTokenSyncInFlight) return exchangeTokenSyncInFlight;
  exchangeTokenSyncInFlight = (async () => {
    const entries = await upstox.getAllNseExchangeTokens();
    if (entries.length) {
      store.saveExchangeTokens(entries);
      historyCache.invalidateMatching('daily-strategies:');
    }
    return entries.length;
  })().finally(() => {
    exchangeTokenSyncInFlight = null;
  });
  return exchangeTokenSyncInFlight;
}

async function runCashIntradayScan() {
  if (intradayScanInFlight) return intradayScanInFlight;
  intradayScanInFlight = (async () => {
    const universe = store.cashUniverse(2_000).filter((row) => row.instrument_key);
    const levelsByKey = new Map();
    for (const [key, cached] of store.listMappedMomentumCache()) {
      if (cached?.level) levelsByKey.set(key, cached.level);
    }
    const prevQuotesByKey = store.latestQuotesMap();
    const newsByKey = store.recentNewsHeadlinesMap();
    const high252ByKey = store.high252Map();
    const benchmarkKey = 'NSE_INDEX|Nifty 50';
    const [quotePayload, benchLtpPayload, bench5mPayload] = await Promise.all([
      upstox.getFullQuotes(universe.map((row) => row.instrument_key)),
      upstox.getLtp([benchmarkKey]).catch(() => ({})),
      upstox.getIntradayCandles({ instrumentKey: benchmarkKey, unit: 'minutes', interval: '5' }).catch(() => ({}))
    ]);
    const receivedAt = Date.now();
    const quotesByKey = new Map();
    for (const [responseKey, quote] of Object.entries(quotePayload ?? {})) {
      const key = quote?.instrument_token ?? String(responseKey).replace(':', '|');
      if (!key) continue;
      quotesByKey.set(key, quote);
      if (Number(quote?.last_price) > 0) {
        store.ingestQuote({
          instrumentKey: key,
          lastPrice: quote.last_price,
          closePrice: quote.prev_close_price ?? quote.cp ?? null,
          lastTradedQuantity: quote.ltq ?? null,
          cumulativeVolume: quote.volume ?? null,
          receivedAt
        });
      }
    }
    const benchQuote = Object.values(benchLtpPayload ?? {})[0];
    const benchStored = prevQuotesByKey.get(benchmarkKey);
    const todayIst = istYmdFormatter.format(new Date(receivedAt));
    const benchPriorCandle = store.dailyCandles(benchmarkKey, 5).filter((c) => String(c.timestamp).slice(0, 10) < todayIst).at(-1);
    const benchLast = Number(benchQuote?.last_price ?? benchStored?.lastPrice);
    const benchPrev = Number(benchQuote?.cp ?? benchStored?.closePrice ?? benchPriorCandle?.close);
    const benchmarkChange = Number.isFinite(benchLast) && Number.isFinite(benchPrev) && benchPrev > 0 && benchLast > 0
      ? ((benchLast - benchPrev) / benchPrev) * 100
      : null;
    const bench5mBars = normalizeHistoricalCandles(bench5mPayload?.candles ?? []);
    const benchVwap = bench5mBars.length
      ? bench5mBars.reduce((sum, b) => sum + ((b.high + b.low + b.close) / 3), 0) / bench5mBars.length
      : (bench5mBars[0]?.open ?? benchStored?.open ?? null);
    const marketAboveVwap = Number.isFinite(benchLast) && Number.isFinite(benchVwap)
      ? benchLast >= benchVwap
      : (benchmarkChange ?? 0) >= 0;

    const summary = scanCashIntradayUniverse({
      universe,
      quotesByKey,
      prevQuotesByKey,
      levelsByKey,
      newsByKey,
      high252ByKey,
      benchmarkChange,
      marketAboveVwap,
      sessionFraction: istSessionFraction(),
      limit: 35,
      scannedAt: receivedAt
    });
    // Stage 2: Verify 15m ORB breakout (09:30–10:45 window, >=2x 5m vol, >VWAP, SL <= 1.5%) and update 5-pt score.
    const enriched = new Array(summary.rows.length);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(16, summary.rows.length) }, async () => {
      while (cursor < summary.rows.length) {
        const idx = cursor++;
        const candidate = summary.rows[idx];
        try {
          const payload = await upstox.getIntradayCandles({ instrumentKey: candidate.instrumentKey, unit: 'minutes', interval: '5' });
          const candles5m = normalizeHistoricalCandles(payload?.candles ?? []);
          enriched[idx] = candles5m.length ? enrichCandidateWithFiveMinute(candidate, candles5m) : candidate;
        } catch {
          enriched[idx] = candidate;
        }
      }
    }));
    const finalRows = enriched
      .filter((r) => r?.eligible)
      .sort((a, b) => Number(b.tier === 'TRADE_READY') - Number(a.tier === 'TRADE_READY')
        || (b.score ?? 0) - (a.score ?? 0)
        || (b.rankScore ?? 0) - (a.rankScore ?? 0)
        || (b.metrics?.tradedValueCrores ?? 0) - (a.metrics?.tradedValueCrores ?? 0))
      .slice(0, 25);
    const strategyCounts = {
      ORB_15M: finalRows.length,
      TRADE_READY: finalRows.filter((r) => r.tier === 'TRADE_READY' || (r.score ?? 0) >= 4).length
    };
    store.saveCashIntraday(finalRows);
    const meta = {
      scannedAt: summary.scannedAt,
      evaluated: summary.evaluated,
      advancing: summary.advancing,
      declining: summary.declining,
      benchmarkChange: summary.benchmarkChange,
      marketAboveVwap,
      niftyVwap: Number.isFinite(benchVwap) ? Number(benchVwap.toFixed(2)) : null,
      strongSectors: summary.strongSectors,
      sessionFraction: summary.sessionFraction,
      totalEligibleLongs: summary.totalEligibleLongs,
      totalEligibleShorts: 0,
      longCount: finalRows.length,
      shortCount: 0,
      tradeReadyCount: strategyCounts.TRADE_READY,
      strategyCounts,
      timeframe: '15m ORB · 5m'
    };
    store.saveSetting('cash_intraday_meta', JSON.stringify(meta));
    invalidateSectionCaches('intraday');
    return { rows: store.latestCashIntraday(25), meta };
  })().finally(() => {
    intradayScanInFlight = null;
  });
  return intradayScanInFlight;
}

const server = createServer(async (request, response) => {
  try {
    if (request.method === 'OPTIONS') return json(response, 204, null);
    if (!isAuthorizedRequest(request.headers, authConfig)) return sendAuthChallenge(response);
    const url = new URL(request.url, `http://${request.headers.host || '127.0.0.1'}`);
    if (request.method === 'GET' && url.pathname === '/api/health') {
      const tokenMeta = decodeTokenMeta(upstox.analyticsToken);
      return json(response, 200, {
        status: 'success',
        data: {
          configured: tokenMeta.configured,
          tokenExpiresAt: tokenMeta.expiresAt,
          tokenDaysLeft: tokenMeta.daysLeft,
          tokenExpired: tokenMeta.expired,
          counts: store.counts(),
          liveFeed: liveFnoFeed.status(),
          exportStatus: store.signalFreshness(),
          autoScan: autoScheduler.status(),
          alertCount: liveAlerts.length,
          latestAlertAt: liveAlerts[0]?.createdAt ?? null
        }
      });
    }
    if (request.method === 'GET' && url.pathname === '/api/alerts') {
      const since = Number(url.searchParams.get('since') ?? 0);
      const alerts = Number.isFinite(since) && since > 0 ? liveAlerts.filter((item) => item.createdAt > since) : liveAlerts;
      return json(response, 200, { status: 'success', data: { alerts, latestAlertAt: liveAlerts[0]?.createdAt ?? null } });
    }
    if (request.method === 'POST' && url.pathname === '/api/system/shutdown') {
      const accepted = requestShutdown();
      return json(response, accepted ? 202 : 409, {
        status: accepted ? 'success' : 'error',
        ...(accepted
          ? { data: { stopping: true } }
          : { errors: [{ error_code: 'LOCAL409', message: 'MarketScope is already stopping.', property_path: null, invalid_value: null }] })
      });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/feed-status') return json(response, 200, { status: 'success', data: liveFnoFeed.status() });
    if (request.method === 'GET' && url.pathname === '/api/cash/summary') {
      const data = await sectionCache.get('cash-summary', 30_000, () => {
        const counts = store.counts();
        const cash = counts.find((row) => row.segment === 'CASH') ?? { total: 0, mapped: 0 };
        const fno = counts.find((row) => row.segment === 'FNO') ?? { total: 0, mapped: 0 };
        return { total: cash.total + fno.total, mapped: cash.mapped + fno.mapped, cashTotal: cash.total, fnoTotal: fno.total, themes: store.cashThemes(12) };
      });
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/cash/search') {
      const query = url.searchParams.get('q') ?? '';
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 30), 1), 60);
      const data = await sectionCache.get(`cash-search:${query}:${limit}`, 60_000, () => ({ query, results: store.searchCash(query, limit) }));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/cash/symbols') {
      const query = url.searchParams.get('q') ?? '';
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 10), 1), 15);
      const data = await sectionCache.get(`cash-symbols:${query}:${limit}`, 60_000, () => store.searchCashSymbols(query, limit));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/cash/history') {
      const symbol = String(url.searchParams.get('symbol') ?? '').trim().toUpperCase();
      if (!symbol) throw Object.assign(new Error('symbol is required.'), { statusCode: 400, code: 'LOCAL400' });
      const instrument = store.findCashUniverseSymbol(symbol);
      if (!instrument?.instrument_key) throw Object.assign(new Error('No mapped Cash history is available for this symbol.'), { statusCode: 404, code: 'LOCAL404' });
      let refreshError = null;
      try { await cashSignalScanner.ensureInstrumentHistory(instrument); } catch (error) { refreshError = error?.message ?? 'Unable to update this local history.'; }
      return json(response, 200, { status: 'success', data: {
        symbol: instrument.symbol,
        displayName: instrument.display_name,
        startDate: cashHistorySettings().startDate,
        coverage: store.dailyHistoryCoverage(instrument.instrument_key),
        refreshError,
        // Only missing dates are requested before displaying the complete local archive.
        candles: store.dailyCandles(instrument.instrument_key, 2_000)
      } });
    }
    if (request.method === 'GET' && url.pathname === '/api/cash/btst') {
      const symbolParam = String(url.searchParams.get('symbol') ?? '').trim().toUpperCase();
      const data = await sectionCache.get(`cash-btst:${symbolParam}`, 15_000, () => cashBtstSnapshot(symbolParam));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/cash/intraday') {
      const data = await sectionCache.get('cash-intraday', 5_000, () => ({
        rows: store.latestCashIntraday(25),
        meta: readIntradayMeta(),
        scanning: Boolean(intradayScanInFlight)
      }));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'POST' && url.pathname === '/api/cash/intraday/scan') {
      const result = await runCashIntradayScan();
      return json(response, 200, { status: 'success', data: { ...result, scanning: false } });
    }
    if (request.method === 'GET' && url.pathname === '/api/cash/strategies') {
      const minTurnoverCr = Math.min(Math.max(Number(url.searchParams.get('minTurnoverCr') ?? 10), 10), 50);
      const minCleanliness = parseCleanlinessParam(url.searchParams.get('minCleanliness') ?? 'auto');
      const minQuantScore = Math.min(Math.max(Number(url.searchParams.get('minQuantScore') ?? 65), 0), 95);
      const strictEligibility = url.searchParams.get('strictEligibility') === '1' || url.searchParams.get('strictEligibility') === 'true';
      const cacheKey = `daily-strategies:${minTurnoverCr}:${minCleanliness}:${minQuantScore}:${strictEligibility ? 1 : 0}`;
      const data = await historyCache.get(
        cacheKey,
        600_000,
        () => buildDailyStrategyScan({ includeLiveQuotes: false, minTurnoverCr, minCleanliness, minQuantScore, strictEligibility })
      );
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'POST' && url.pathname === '/api/cash/strategies/scan') {
      const body = await readJson(request);
      const minTurnoverCr = Math.min(Math.max(Number(body?.minTurnoverCr ?? url.searchParams.get('minTurnoverCr') ?? 10), 10), 50);
      const minCleanliness = parseCleanlinessParam(body?.minCleanliness ?? url.searchParams.get('minCleanliness') ?? 'auto');
      const minQuantScore = Math.min(Math.max(Number(body?.minQuantScore ?? url.searchParams.get('minQuantScore') ?? 65), 0), 95);
      const strictEligibility = body?.strictEligibility === true || body?.strictEligibility === 1
        || url.searchParams.get('strictEligibility') === '1' || url.searchParams.get('strictEligibility') === 'true';
      const cacheKey = `daily-strategies:${minTurnoverCr}:${minCleanliness}:${minQuantScore}:${strictEligibility ? 1 : 0}`;
      historyCache.invalidateMatching('daily-strategies:');
      const data = await buildDailyStrategyScan({ includeLiveQuotes: true, minTurnoverCr, minCleanliness, minQuantScore, strictEligibility });
      await historyCache.get(cacheKey, 600_000, () => data);
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/chart') {
      const symbol = String(url.searchParams.get('symbol') ?? '').trim().toUpperCase();
      if (!symbol) throw Object.assign(new Error('symbol is required.'), { statusCode: 400, code: 'LOCAL400' });
      let record = store.exchangeTokenForSymbol(symbol);
      let exchangeToken = record?.exchange_token ? String(record.exchange_token) : null;
      if (!exchangeToken) {
        try {
          await ensureExchangeTokens();
          record = store.exchangeTokenForSymbol(symbol);
          exchangeToken = record?.exchange_token ? String(record.exchange_token) : null;
        } catch { /* fallback below */ }
      }
      const chartKey = exchangeToken ? `NSE_EQ|${exchangeToken}` : (record?.instrument_key ?? null);
      if (!chartKey) throw Object.assign(new Error(`Upstox chart mapping unavailable for ${symbol}.`), { statusCode: 404, code: 'LOCAL404' });
      response.writeHead(302, { Location: `https://tv.upstox.com/trading-terminal/charts/${encodeURIComponent(chartKey)}?isFromPW3=true`, 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/fundamentals') {
      return json(response, 200, { status: 'success', data: await fundamentalsSnapshot(url.searchParams.get('symbol'), url.searchParams.get('type'), url.searchParams.get('period')) });
    }
    if (request.method === 'GET' && url.pathname === '/api/analysis') {
      const sym = String(url.searchParams.get('symbol') ?? '').trim().toUpperCase();
      const expiry = url.searchParams.get('expiry') ?? 'current_month';
      const type = url.searchParams.get('type') ?? 'consolidated';
      const period = url.searchParams.get('period') ?? 'yearly';
      const data = await sectionCache.get(
        `analysis:${sym}:${expiry}:${type}:${period}`,
        15_000,
        () => stockAnalysisSnapshot(sym, expiry, type, period)
      );
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/news') {
      const query = url.searchParams.get('q') ?? '';
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100), 1), 250);
      const data = await sectionCache.get(`news:${query}:${limit}`, 15_000, () => store.latestNews(query, limit));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/news/status') return json(response, 200, { status: 'success', data: newsScanner.status() });
    if (request.method === 'POST' && url.pathname === '/api/news/scan') {
      invalidateSectionCaches('news');
      return json(response, 202, { status: 'success', data: newsScanner.start() });
    }
    if (request.method === 'GET' && url.pathname === '/api/data/fii-dii') {
      const from = url.searchParams.get('from') || currentFiscalStart();
      const data = await sectionCache.get(`fii-dii:${from}`, 30_000, () => ({ from, series: store.fiiDiiActivity(from) }));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/data/breadth') {
      const from = currentFiscalStart();
      const data = await sectionCache.get('market-breadth', 30_000, () => computeMarketBreadth({
        stocks: store.listBreadthUniverse(),
        fiiDii: store.fiiDiiActivity(from)
      }));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/data/fii-dii/status') return json(response, 200, { status: 'success', data: fiiDiiScanner.status() });
    if (request.method === 'POST' && url.pathname === '/api/data/fii-dii/sync') {
      invalidateSectionCaches('fii-dii');
      return json(response, 202, { status: 'success', data: fiiDiiScanner.start() });
    }
    if (request.method === 'GET' && url.pathname === '/api/signals/history') {
      const strategy = url.searchParams.get('strategy') ?? 'all';
      const perDay = Math.min(Math.max(Number(url.searchParams.get('perDay') ?? 20), 5), 250);
      const maxDays = Math.min(Math.max(Number(url.searchParams.get('maxDays') ?? 365), 5), 1_000);
      const expandParam = url.searchParams.get('expandDates') ?? '';
      const expandDates = expandParam.split(',').map((item) => item.trim()).filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item));
      const cacheKey = `signal-history:${strategy}:${perDay}:${maxDays}:${expandDates.sort().join('|')}`;
      const data = await historyCache.get(cacheKey, 15_000, () => buildGroupedSignalHistory({ strategy, perDay, expandDates, maxDays }));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'POST' && url.pathname === '/api/signals/history/snapshot') {
      const result = store.snapshotCurrentSignals('all');
      historyCache.invalidateMatching('signal-history:');
      return json(response, 200, { status: 'success', data: result });
    }
    if (request.method === 'DELETE' && url.pathname === '/api/signals/history') {
      const result = store.clearSignalHistory();
      historyCache.invalidateMatching('signal-history:');
      historyCache.invalidateMatching('backtest:');
      return json(response, 200, { status: 'success', data: result });
    }
    if (request.method === 'POST' && url.pathname === '/api/signals/backtest') {
      const body = await readJson(request).catch(() => ({}));
      const mode = body?.mode === 'fno' ? 'fno' : 'cash';
      const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.fromDate ?? '')) ? String(body.fromDate) : '2026-12-01';
      const fromMs = Date.parse(`${fromDate}T00:00:00Z`);
      if (!Number.isFinite(fromMs)) throw Object.assign(new Error('Valid YYYY-MM-DD fromDate required.'), { statusCode: 400, code: 'LOCAL400' });
      const cutoff = new Date(fromMs - 340 * 86_400_000).toISOString().slice(0, 10);
      const candlesByKey = store.listDailyCandleSeriesSince(cutoff);
      const benchmarkCandles = candlesByKey.get('NSE_INDEX|Nifty 50') ?? store.dailyCandles('NSE_INDEX|Nifty 50', 280);

      if (mode === 'fno') {
        const instruments = scannerUniverse();
        const fnoBenchCount = benchmarkCandles.filter((c) => String(c.timestamp).slice(0, 10) >= fromDate).length;
        const report = runFnoStrategyBacktest({ instruments, candlesByKey, benchmarkCandles, lookbackSessions: Math.max(fnoBenchCount, 20), maxTrades: 500 });
        const keyBySym = new Map(instruments.map((inst) => [inst.symbol, inst.instrument_key ?? inst.instrumentKey]));
        const records = report.recentTrades
          .filter((t) => t.sessionDate >= fromDate)
          .map((t) => ({
            strategy: 'FNO_COMBINED',
            sessionDate: t.sessionDate,
            symbol: t.symbol,
            displayName: t.displayName ?? t.symbol,
            instrumentKey: keyBySym.get(t.symbol) ?? null,
            signal: t.signal,
            direction: t.direction,
            confidence: Math.abs(t.score ?? 0) >= 3 ? 'Higher' : 'Moderate',
            score: t.score,
            rankScore: t.rankScore,
            entryPrice: t.entryPrice,
            dayClose: t.entryPrice,
            snapshotAt: Date.parse(`${t.sessionDate}T15:30:00+05:30`) || Date.now()
          }));
        const saved = store.saveSignalHistory(records);
        historyCache.invalidateMatching('signal-history:');
        historyCache.invalidateMatching('backtest:');
        return json(response, 200, { status: 'success', data: { mode: 'fno', fromDate, sessionsTested: report.testedSessionCount, saved } });
      }

      const instruments = store.listMappedUniverse();
      const result = backtestCashSignalsToLog({ instruments, candlesByKey, benchmarkCandles, fromDate });
      const saved = store.saveSignalHistory(result.records);
      historyCache.invalidateMatching('signal-history:');
      historyCache.invalidateMatching('backtest:');
      return json(response, 200, {
        status: 'success',
        data: {
          mode: 'cash',
          fromDate,
          latestDate: result.latestDate,
          sessionsTested: result.sessionsTested,
          saved,
          byStrategyCounts: result.byStrategyCounts
        }
      });
    }
    if (request.method === 'GET' && url.pathname === '/api/signals/backtest') {
      const mode = url.searchParams.get('mode') === 'fno' ? 'fno' : 'cash';
      const lookbackSessions = Math.min(Math.max(Number(url.searchParams.get('lookback') ?? 35), 10), 90);
      const data = await historyCache.get(`backtest:${mode}:${lookbackSessions}`, 600_000, () => {
        const cutoff = new Date(Date.now() - 230 * 86_400_000).toISOString().slice(0, 10);
        const candlesByKey = store.listDailyCandleSeriesSince(cutoff);
        const benchmarkCandles = candlesByKey.get('NSE_INDEX|Nifty 50') ?? store.dailyCandles('NSE_INDEX|Nifty 50', 220);
        if (mode === 'fno') {
          const instruments = scannerUniverse();
          return runFnoStrategyBacktest({ instruments, candlesByKey, benchmarkCandles, lookbackSessions, maxTrades: 120 });
        }
        const instruments = store.listMappedUniverse();
        return runCashStrategyBacktest({ instruments, candlesByKey, benchmarkCandles, lookbackSessions, maxTrades: 120 });
      });
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/settings/auto-scan') {
      return json(response, 200, { status: 'success', data: autoScheduler.status() });
    }
    if (request.method === 'PUT' && url.pathname === '/api/settings/auto-scan') {
      const body = await readJson(request);
      return json(response, 200, { status: 'success', data: autoScheduler.updateConfig(body ?? {}) });
    }
    if (request.method === 'GET' && url.pathname === '/api/cash/signals') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 40), 1), 100);
      const data = await sectionCache.get(`cash-signals:${limit}`, 5_000, () => store.latestCashSignals(limit));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/settings/cash-history') return json(response, 200, { status: 'success', data: cashHistorySettings() });
    if (request.method === 'PUT' && url.pathname === '/api/settings/cash-history') {
      const { startDate } = await readJson(request);
      store.saveSetting('cash_history_start', validateCashHistoryStartDate(startDate));
      return json(response, 200, { status: 'success', data: cashHistorySettings() });
    }
    if (request.method === 'GET' && url.pathname === '/api/settings/stock-fields') {
      const data = await sectionCache.get('stock-fields', 120_000, () => store.uniqueClassificationFields());
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'POST' && url.pathname === '/api/settings/stocks') {
      const body = await readJson(request);
      let stock = store.addStock(body);
      let mappingError = null;
      if (process.env.UPSTOX_ANALYTICS_TOKEN && !stock.instrument_key) {
        try {
          const instrument = await upstox.searchNseEquity(stock.symbol);
          if (instrument) {
            store.saveMapping({
              symbol: stock.symbol,
              instrumentKey: instrument.instrument_key,
              upstoxSegment: instrument.segment,
              exchange: instrument.exchange,
              instrumentType: instrument.instrument_type,
              verifiedAt: Date.now()
            });
            stock = store.findCashUniverseSymbol(stock.symbol);
          }
        } catch (error) {
          mappingError = error.message;
        }
      }
      invalidateSectionCaches('universe');
      return json(response, 201, {
        status: 'success',
        data: {
          stock: mappedInstrumentPayload(stock),
          allowlistSegment: stock.segment,
          mapped: Boolean(stock.instrument_key),
          mappingError,
          fields: store.uniqueClassificationFields(),
          counts: store.counts()
        }
      });
    }
    if (request.method === 'DELETE' && url.pathname === '/api/settings/stocks') {
      const result = store.deleteStock(url.searchParams.get('symbol'));
      if (result.instrumentKey) {
        optionCache.invalidateMatching(result.instrumentKey);
        historyCache.invalidateMatching(result.instrumentKey);
        const isin = result.instrumentKey.split('|').at(-1);
        if (isin) fundamentalsCache.invalidateMatching(isin);
      }
      invalidateSectionCaches('universe');
      return json(response, 200, {
        status: 'success',
        data: { ...result, fields: store.uniqueClassificationFields(), counts: store.counts() }
      });
    }
    if (request.method === 'POST' && url.pathname === '/api/cash/history/backfill') return json(response, 202, { status: 'success', data: cashSignalScanner.start('history') });
    if (request.method === 'GET' && url.pathname === '/api/cash/signals/status') return json(response, 200, { status: 'success', data: cashSignalScanner.status() });
    if (request.method === 'POST' && url.pathname === '/api/cash/signals/scan') {
      invalidateSectionCaches('cash');
      return json(response, 202, { status: 'success', data: cashSignalScanner.start() });
    }
    if (request.method === 'GET' && url.pathname === '/api/signals') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 24), 1), 220);
      const data = await sectionCache.get(`fno-signals:${limit}`, 5_000, () => store.latestSignals(limit));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/signals/export') {
      const rawScope = String(url.searchParams.get('scope') ?? 'all').toLowerCase();
      const scope = ['hitrate', 'cash', 'fno', 'strategies', 'all'].includes(rawScope) ? rawScope : 'all';
      let strategyReport = null;
      const strategyKey = String(url.searchParams.get('strategyKey') ?? 'ALL').toUpperCase();
      if (scope === 'strategies') {
        const minTurnoverCr = Math.min(Math.max(Number(url.searchParams.get('minTurnoverCr') ?? 10), 10), 50);
        const minCleanliness = parseCleanlinessParam(url.searchParams.get('minCleanliness') ?? 'auto');
        const minQuantScore = Math.min(Math.max(Number(url.searchParams.get('minQuantScore') ?? 65), 0), 95);
        const strictEligibility = url.searchParams.get('strictEligibility') === '1' || url.searchParams.get('strictEligibility') === 'true';
        const cacheKey = `daily-strategies:${minTurnoverCr}:${minCleanliness}:${minQuantScore}:${strictEligibility ? 1 : 0}`;
        strategyReport = await historyCache.get(cacheKey, 300_000, () => buildDailyStrategyScan({ includeLiveQuotes: false, minTurnoverCr, minCleanliness, minQuantScore, strictEligibility }));
      }
      const { filename, workbook, freshness } = exportWorkbook({ scope, strategyReport, strategyKey });
      response.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-Export-Data-Date': String(freshness.dataDate ?? ''),
        'X-Export-Cash-Stale': String(freshness.cashStale),
        'X-Export-Fno-Stale': String(freshness.fnoStale),
        'Cache-Control': 'no-store',
        ...(dashboardOrigin ? { 'Access-Control-Allow-Origin': dashboardOrigin, Vary: 'Origin' } : {})
      });
      return response.end(workbook);
    }
    if (request.method === 'GET' && url.pathname === '/api/btst') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 24), 1), 40);
      const data = await sectionCache.get(`fno-btst:${limit}`, 5_000, () => store.latestBtst(limit));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/signals/status') return json(response, 200, { status: 'success', data: signalScanner.status() });
    if (request.method === 'POST' && url.pathname === '/api/signals/scan') {
      invalidateSectionCaches('fno');
      return json(response, 202, { status: 'success', data: signalScanner.start() });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/instruments') {
      return json(response, 200, { status: 'success', data: store.listMapped('FNO', 500) });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/quotes') {
      return json(response, 200, { status: 'success', data: store.latestQuotes('FNO', 500) });
    }
    if (request.method === 'GET' && url.pathname === '/api/watchlist') {
      const data = await sectionCache.get('watchlist:2000', 8_000, () => store.watchlist(2_000));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'POST' && url.pathname === '/api/watchlist/refresh') return json(response, 200, { status: 'success', data: await refreshMarketData() });
    if (request.method === 'GET' && url.pathname === '/api/watchlist/pins') {
      const items = store.listPinnedWatchlist();
      return json(response, 200, { status: 'success', data: { pins: items.map((item) => item.symbol), items } });
    }
    if (request.method === 'POST' && url.pathname === '/api/watchlist/pins') {
      const { symbol, note } = await readJson(request);
      const data = store.pinSymbol(symbol, note);
      invalidateSectionCaches('pins');
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'DELETE' && url.pathname === '/api/watchlist/pins') {
      const data = store.unpinSymbol(url.searchParams.get('symbol'));
      invalidateSectionCaches('pins');
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/indexes') {
      const quotes = store.latestQuotesByInstrumentKeys(PINNED_INDEXES.map(({ instrumentKey }) => instrumentKey));
      const data = PINNED_INDEXES.map((index, position) => ({ ...index, ...quotes[position], isIndex: true }));
      return json(response, 200, { status: 'success', data });
    }
    if (request.method === 'GET' && url.pathname === '/api/overview/indexes') {
      const interval = url.searchParams.get('interval') ?? '5';
      const expiry = url.searchParams.get('expiry') ?? 'auto';
      return json(response, 200, { status: 'success', data: await indexOverviewSnapshot(interval, expiry) });
    }
    if (request.method === 'GET' && url.pathname === '/api/market/history') {
      const instrument = allowedMarketInstrument(url.searchParams.get('symbol'));
      const history = validateHistoryRequest({ unit: url.searchParams.get('unit') ?? 'minutes', interval: url.searchParams.get('interval') ?? '15', from: url.searchParams.get('from') ?? undefined, to: url.searchParams.get('to') ?? undefined });
      const key = `${instrument.instrumentKey}:${history.unit}:${history.interval}:${history.to}:${history.from}`;
      const payload = await historyCache.get(key, 60_000, () => upstox.getHistoricalCandles({ instrumentKey: instrument.instrumentKey, ...history }));
      return json(response, 200, { status: 'success', data: { instrument, ...history, fetchedAt: Date.now(), candles: normalizeHistoricalCandles(payload.candles) } });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/candles') {
      const underlying = requiredFnoUnderlying(url.searchParams.get('symbol'));
      const minutes = Math.min(Math.max(Number(url.searchParams.get('minutes') ?? 90), 1), 1_440);
      return json(response, 200, { status: 'success', data: store.candlesForSymbol('FNO', underlying.symbol, Date.now() - minutes * 60_000) });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/options/contracts') {
      const underlying = requiredFnoUnderlying(url.searchParams.get('symbol'));
      const expiry = validateExpiry(url.searchParams.get('expiry'));
      const cacheKey = `contracts:${underlying.instrument_key}:${expiry ?? 'all'}`;
      const data = await optionCache.get(cacheKey, 10 * 60_000, () => upstox.getOptionContracts(underlying.instrument_key, expiry));
      return json(response, 200, { status: 'success', data: { underlying, expiry, fetchedAt: Date.now(), contracts: data } });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/options/chain') {
      const underlying = requiredFnoUnderlying(url.searchParams.get('symbol'));
      const expiry = validateExpiry(url.searchParams.get('expiry'), { required: true });
      // Chain data changes frequently, so cache only briefly. It is not persisted as raw ticks.
      const data = await optionChainSnapshot(underlying, expiry);
      return json(response, 200, { status: 'success', data: { underlying, expiry, fetchedAt: Date.now(), chain: data } });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/options/analysis') {
      const underlying = requiredFnoUnderlying(url.searchParams.get('symbol'));
      const expiry = validateExpiry(url.searchParams.get('expiry'), { required: true });
      const chain = await optionChainSnapshot(underlying, expiry);
      return json(response, 200, { status: 'success', data: { underlying, expiry, fetchedAt: Date.now(), chain, analysis: analyzeOptionChain(chain) } });
    }
    if (request.method === 'GET' && url.pathname === '/api/fno/options/signal') {
      const underlying = requiredFnoUnderlying(url.searchParams.get('symbol'));
      const expiry = validateExpiry(url.searchParams.get('expiry'), { required: true });
      const [chain, history] = await Promise.all([optionChainSnapshot(underlying, expiry), dailyHistorySnapshot({ instrumentKey: underlying.instrument_key })]);
      const optionAnalysis = analyzeOptionChain(chain);
      const chartAnalysis = analyzePriceHistory(history.candles);
      return json(response, 200, { status: 'success', data: { underlying, expiry, fetchedAt: Date.now(), chain, optionAnalysis, chartAnalysis, signal: buildCombinedSignal(optionAnalysis, chartAnalysis), btst: buildBtstSignal(optionAnalysis), history: { from: history.from, to: history.to, candles: history.candles.length } } });
    }
    if (request.method === 'POST' && url.pathname === '/api/fno/resolve') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 20), 1), 30);
      return json(response, 200, { status: 'success', data: await resolveFno(limit) });
    }
    if (request.method === 'POST' && url.pathname === '/api/fno/refresh') {
      return json(response, 200, { status: 'success', data: await refreshFnoQuotes() });
    }
    if (request.method === 'POST' && url.pathname === '/api/market/refresh') {
      return json(response, 200, { status: 'success', data: await refreshMarketData() });
    }
    if (request.method === 'POST' && url.pathname === '/api/fno/prune') {
      return json(response, 200, { status: 'success', data: { deletedCandles: store.prune(30) } });
    }
    if (await serveFrontend(request, response, url.pathname)) return;
    return json(response, 404, { status: 'error', errors: [{ error_code: 'LOCAL404', message: 'Route not found.', property_path: null, invalid_value: null }] });
  } catch (error) {
    const isUnconfigured = error.message.includes('not configured');
    const status = error instanceof UpstoxApiError ? error.status : error.statusCode ?? (isUnconfigured ? 503 : 500);
    const localCode = error.code ?? (isUnconfigured ? 'LOCAL503' : 'LOCAL500');
    return json(response, status, { status: 'error', errors: error instanceof UpstoxApiError ? error.errors : [{ error_code: localCode, message: error.message, property_path: null, invalid_value: null }] });
  }
});

server.listen(Number(process.env.PORT ?? 8787), listenHost, () => {
  console.log(`MarketScope F&O API listening on http://${listenHost}:${process.env.PORT ?? 8787}`);
  if (process.env.UPSTOX_LIVE_FEED_ENABLED === 'true') liveFnoFeed.start();
  else console.log('Upstox F&O LTPC stream is disabled. Set UPSTOX_LIVE_FEED_ENABLED=true to start it.');
  void refreshMarketData().catch((error) => console.warn(`Initial market refresh failed: ${error.message}`));
  autoScheduler.start();
  if (store.countMissingExchangeTokens() > 0) {
    void ensureExchangeTokens().catch((error) => console.warn(`Exchange token sync skipped: ${error.message}`));
  }
  if (process.env.UPSTOX_ANALYTICS_TOKEN) {
    setTimeout(() => {
      if (!['running', 'queued'].includes(cashSignalScanner.status().history?.status)) {
        cashSignalScanner.start('history');
      }
    }, 2_000).unref();
  }
});

function requestShutdown() {
  if (shuttingDown) return false;
  shuttingDown = true;
  autoScheduler.stop();
  liveFnoFeed.stop();
  cashSignalScanner.stop();
  const finish = () => {
    if (shutdownFinished) return;
    shutdownFinished = true;
    store.close();
    process.exit(0);
  };
  // The scheduler keeps a timer alive, so finish the process after closing
  // the listener rather than leaving a stale local server on the same port.
  setTimeout(() => server.close(finish), 25).unref();
  setTimeout(finish, 1_000).unref();
  return true;
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { requestShutdown(); });
