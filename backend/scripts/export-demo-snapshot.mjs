import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/storage.mjs';
import { computeMarketBreadth } from '../src/market-breadth.mjs';
import { scanDailyStrategiesUniverse } from '../src/daily-strategies.mjs';
import { analyzeIndexIntraday, computeNiftyVixRange } from '../src/index-overview.mjs';
import { analyzeStock } from '../src/stock-analysis.mjs';
import { gradeSignalHistoryRows, runFnoStrategyBacktest } from '../src/signal-backtest.mjs';
import { analyzeOptionChain } from '../src/option-analysis.mjs';
import { INDIA_VIX_INDEX, PINNED_INDEXES } from '../src/market-instruments.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const dbPath = process.env.MARKETSCOPE_DB_PATH || resolve(repoRoot, 'data/marketscope.sqlite');
const outDir = resolve(repoRoot, 'dist/demo');

function writeJson(name, payload) {
  const target = resolve(outDir, name);
  const raw = JSON.stringify(payload);
  writeFileSync(target, raw, 'utf8');
  return { name, bytes: Buffer.byteLength(raw) };
}

function buildDemoIntradayBars({ dateStr, open, high, low, close, count = 75 }) {
  const o = Number(open ?? close ?? 0);
  const c = Number(close ?? o);
  const h = Math.max(Number(high ?? Math.max(o, c)), o, c);
  const l = Math.min(Number(low ?? Math.min(o, c)), o, c);
  if (!(c > 0)) return [];
  const startMs = Date.parse(`${dateStr}T09:15:00+05:30`);
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const wave = Math.sin(t * Math.PI * 3.5) * 0.35 + Math.sin(t * Math.PI * 9) * 0.15;
    const base = o + (c - o) * t;
    const span = Math.max(h - l, c * 0.002);
    const mid = Math.min(h, Math.max(l, base + wave * span * 0.35));
    const prev = i === 0 ? o : bars[i - 1].close;
    const barClose = i === count - 1 ? c : Number(mid.toFixed(2));
    const barHigh = Number(Math.min(h, Math.max(prev, barClose) + span * 0.04).toFixed(2));
    const barLow = Number(Math.max(l, Math.min(prev, barClose) - span * 0.04).toFixed(2));
    bars.push({
      timestamp: new Date(startMs + i * 5 * 60_000).toISOString(),
      open: Number(prev.toFixed(2)),
      high: barHigh,
      low: barLow,
      close: barClose,
      volume: Math.round(120_000 + Math.abs(Math.cos(i * 0.7)) * 280_000)
    });
  }
  return bars;
}

function buildDemoOptionChain({ spot, expiry, step = 100, supportStrike = null, resistanceStrike = null }) {
  const s = Number(spot);
  if (!(s > 0)) return [];
  const atm = Math.round(s / step) * step;
  const sup = supportStrike ?? atm - 2 * step;
  const res = resistanceStrike ?? atm + 2 * step;
  const rows = [];
  for (let k = -6; k <= 6; k += 1) {
    const strike = atm + k * step;
    const dist = Math.abs(k);
    const callDistFromSpot = Math.max(0, strike - s);
    const putDistFromSpot = Math.max(0, s - strike);
    const timeVal = Math.max(12, Math.round((s * 0.0055) / (1 + dist * 0.35)));
    const callLtp = Number((Math.max(0, s - strike) + timeVal).toFixed(2));
    const putLtp = Number((Math.max(0, strike - s) + timeVal * 1.04).toFixed(2));
    const baseOi = Math.max(450_000, Math.round(2_400_000 / (1 + dist * 0.35)));
    const callOi = strike === res ? baseOi * 4 : strike > atm ? Math.round(baseOi * 1.4) : Math.round(baseOi * 0.55);
    const putOi = strike === sup ? baseOi * 4.2 : strike < atm ? Math.round(baseOi * 1.45) : Math.round(baseOi * 0.5);
    const callDelta = Number((1 / (1 + Math.exp((strike - s) / (step * 1.8)))).toFixed(2));
    const putDelta = Number((callDelta - 1).toFixed(2));
    const callIv = Number((12.4 + dist * 0.45 - Math.max(0, s - strike) / (s * 0.015)).toFixed(2));
    const putIv = Number((callIv + (strike <= s ? 1.35 : 0.4)).toFixed(2));
    const _callD = callDistFromSpot + putDistFromSpot;
    rows.push({
      expiry,
      strike_price: strike,
      underlying_spot_price: s,
      call_options: {
        market_data: { ltp: callLtp, oi: callOi, prev_oi: Math.round(callOi * 0.91), volume: Math.round(callOi * 1.6) },
        option_greeks: { iv: Math.max(8, callIv), delta: callDelta }
      },
      put_options: {
        market_data: { ltp: putLtp, oi: putOi, prev_oi: Math.round(putOi * 0.87), volume: Math.round(putOi * 1.7) },
        option_greeks: { iv: Math.max(9, putIv), delta: putDelta }
      }
    });
  }
  return rows;
}

function buildGroupedHistoryPayload(rows, candlesByKey, latestQuoteByKey, todayOpenByKey, perDay = 20) {
  if (!rows.length) {
    return { rows: [], dayGroups: [], summaries: [], totalLogged: 0, perDay };
  }
  const graded = gradeSignalHistoryRows({ rows, candlesByKey, latestQuoteByKey, todayOpenByKey });
  const grouped = new Map();
  for (const row of graded.rows) {
    const bucket = grouped.get(row.sessionDate) ?? [];
    bucket.push(row);
    grouped.set(row.sessionDate, bucket);
  }
  const avg = (vals) => {
    const clean = vals.filter(Number.isFinite);
    return clean.length ? Number((clean.reduce((a, b) => a + b, 0) / clean.length).toFixed(2)) : null;
  };
  const winPct = (vals) => {
    const clean = vals.filter(Number.isFinite);
    return clean.length ? Number(((clean.filter((v) => v > 0).length / clean.length) * 100).toFixed(1)) : null;
  };
  const dayGroups = [];
  for (const [sessionDate, list] of grouped.entries()) {
    dayGroups.push({
      sessionDate,
      totalSignals: list.length,
      shownCount: Math.min(perDay, list.length),
      expanded: list.length <= perDay,
      hasMore: list.length > perDay,
      nextDayDate: list.find((item) => item.nextDayDate)?.nextDayDate ?? null,
      latestDate: list.find((item) => item.latestDate)?.latestDate ?? null,
      avgOpenToLatest: avg(list.slice(0, perDay).map((item) => item.retOpenToLatest)),
      winRateOpenToLatest: winPct(list.slice(0, perDay).map((item) => item.retOpenToLatest)),
      avgCloseToLatest: avg(list.slice(0, perDay).map((item) => item.retLatest)),
      winRateCloseToLatest: winPct(list.slice(0, perDay).map((item) => item.retLatest)),
      rows
    });
    dayGroups.at(-1).rows = list;
  }
  const closeEvaluated = graded.rows.filter((r) => Number.isFinite(r.retLatest));
  const closeWins = closeEvaluated.filter((r) => r.retLatest > 0).length;
  const latestDateOverall = graded.rows.map((r) => r.latestDate).filter(Boolean).sort().at(-1) ?? null;
  const bestTrade = closeEvaluated.length ? closeEvaluated.reduce((best, r) => (r.retLatest > best.retLatest ? r : best), closeEvaluated[0]) : null;
  const worstTrade = closeEvaluated.length ? closeEvaluated.reduce((worst, r) => (r.retLatest < worst.retLatest ? r : worst), closeEvaluated[0]) : null;
  const ruleEvaluated = graded.rows.filter((r) => Number.isFinite(r.rule10_7Return));
  return {
    rows: [],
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
        targets: graded.rows.filter((r) => r.rule10_7Outcome === 'TARGET_10').length,
        stops: graded.rows.filter((r) => r.rule10_7Outcome === 'STOP_7').length,
        open: graded.rows.filter((r) => r.rule10_7Outcome === 'OPEN').length,
        skippedGap: graded.rows.filter((r) => r.rule10_7Outcome === 'SKIP_GAP').length,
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

function buildSampleFundamentals(inst, spot) {
  const s = Number(spot) || 1000;
  return {
    symbol: inst.symbol,
    isin: String(inst.instrument_key ?? inst.instrumentKey ?? '').split('|').at(-1) || 'INE000A01018',
    statementType: 'consolidated',
    timePeriod: 'yearly',
    instrument: {
      symbol: inst.symbol,
      displayName: inst.display_name ?? inst.displayName ?? inst.symbol,
      sector: inst.sector ?? 'NSE Equity'
    },
    profile: {
      data: {
        company_profile: `${inst.display_name ?? inst.symbol} operates in ${inst.sector ?? 'Indian Equities'} (${inst.industry ?? inst.business_theme ?? 'Cash segment'}), captured from MarketScope's offline research archive.`,
        sector: inst.sector ?? 'NSE Equity',
        sector_market_cap_inr: { formatted: 'Demo Archive' }
      }
    },
    ratios: {
      data: [
        { name: 'Snapshot LTP', company_value: `₹${s.toFixed(2)}`, sector_value: 'NSE Spot' },
        { name: 'Segment', company_value: inst.segment ?? 'CASH', sector_value: 'Equities' },
        { name: 'Theme', company_value: inst.business_theme ?? inst.sector ?? '—', sector_value: inst.industry ?? '—' }
      ]
    },
    income: { units_in: 'crore', data: { income_statement: [] } },
    balanceSheet: { units_in: 'crore', data: { history: [] } },
    cashFlow: { units_in: 'crore', data: { cash_flow: [] } },
    shareholdings: { data: [] },
    corporateActions: { data: [] },
    competitors: { data: [] },
    demoFallback: true
  };
}

mkdirSync(outDir, { recursive: true });
const store = openStore(dbPath);
const nowMs = Date.now();
const counts = store.counts();
const watchlist = store.watchlist(2_000);
const pinnedItems = store.listPinnedWatchlist();
const fnoQuotes = store.latestQuotes('FNO', 500);
const fnoSignals = store.latestSignals(220);
const fnoBtst = store.latestBtst(40);
const cashSignals = store.latestCashSignals(100);
const cashIntradayRows = store.latestCashIntraday(25);
let intradayMeta = {};
try { intradayMeta = JSON.parse(store.setting('cash_intraday_meta')?.value ?? '{}'); } catch {}
const fiiDiiSeries = store.fiiDiiActivity('2026-04-01');
const latestFiiDate = fiiDiiSeries.at(-1)?.tradingDate ?? '2026-12-18';
const newsArticles = store.latestNews('', 150);
const breadth = computeMarketBreadth({
  stocks: store.listBreadthUniverse(),
  fiiDii: fiiDiiSeries
});
const candlesByKey = store.listDailyCandleSeriesSince('1900-01-01');
const instruments = store.listMappedUniverse();
const benchmarkKey = 'NSE_INDEX|Nifty 50';
const benchmarkCandles = candlesByKey.get(benchmarkKey) ?? store.dailyCandles(benchmarkKey, 260);
const historyStartDate = store.setting('cash_history_start')?.value ?? '2025-01-01';
const strategies = scanDailyStrategiesUniverse({
  instruments,
  candlesByKey,
  benchmarkCandles,
  historyStartDate,
  perStrategyLimit: 24,
  topAllLimit: 40,
  minCleanliness: 'auto',
  minQuantScore: 55,
  strictEligibility: false,
  minTurnoverRupees: 10 * 10_000_000
});

const indexQuotesRaw = store.latestQuotesByInstrumentKeys(PINNED_INDEXES.map(({ instrumentKey }) => instrumentKey));
const indexesPayload = PINNED_INDEXES.map((index, pos) => ({ ...index, ...indexQuotesRaw[pos], isIndex: true }));
const vixStored = store.latestQuotesByInstrumentKeys([INDIA_VIX_INDEX.instrumentKey])[0];
const vixDaily = store.dailyCandles(INDIA_VIX_INDEX.instrumentKey, 2).at(-1);
const vixValue = vixStored?.lastPrice ?? vixDaily?.close ?? 13.85;
const vixPrevClose = vixStored?.closePrice ?? 14.05;

const overviewItems = PINNED_INDEXES
  .filter((item) => item.symbol === 'NIFTY50' || item.symbol === 'BANKNIFTY')
  .map((inst, idxPos) => {
    const quote = indexQuotesRaw[idxPos] ?? null;
    const daily = store.dailyCandles(inst.instrumentKey, 5).at(-1);
    const sigRow = fnoSignals.find((s) => s.symbol === inst.symbol);
    const spot = quote?.lastPrice ?? daily?.close ?? sigRow?.spot ?? (inst.symbol === 'NIFTY50' ? 25728.55 : 63909.6);
    const prevClose = quote?.closePrice ?? spot * 0.997;
    const dateStr = daily?.timestamp?.slice(0, 10) || latestFiiDate;
    const candles = buildDemoIntradayBars({
      dateStr,
      open: daily?.open ?? prevClose,
      high: daily?.high ?? Math.max(spot, prevClose) * 1.004,
      low: daily?.low ?? Math.min(spot, prevClose) * 0.996,
      close: spot
    });
    const expiry = sigRow?.expiry ?? '2026-12-29';
    const step = inst.symbol === 'NIFTY50' ? 100 : 200;
    const chain = buildDemoOptionChain({
      spot,
      expiry,
      step,
      supportStrike: sigRow?.supportStrike ?? null,
      resistanceStrike: sigRow?.resistanceStrike ?? null
    });
    return {
      ...analyzeIndexIntraday({ instrument: inst, candles, quote: { lastPrice: spot, closePrice: prevClose, receivedAt: nowMs }, chain, expiry }),
      interval: '5',
      sessionMode: 'demo'
    };
  });

const niftyOverview = overviewItems.find((item) => item.instrument.symbol === 'NIFTY50');
const indiaVix = computeNiftyVixRange({
  niftyPrice: niftyOverview?.quote?.lastPrice,
  vixValue,
  vixPrevClose,
  vixReceivedAt: nowMs,
  optionMetrics: niftyOverview?.optionMetrics ?? null,
  expiry: niftyOverview?.expiry ?? null,
  nowMs: Date.parse(`${latestFiiDate}T15:30:00+05:30`) || nowMs
});

const latestQuoteByKey = store.latestQuotesMap();
const todayOpenByKey = store.latestIntradayOpensMap();
const cashHistoryRows = store.signalHistoryRanked({ strategy: 'cash', maxDays: 365 });
const historyCash = buildGroupedHistoryPayload(cashHistoryRows, candlesByKey, latestQuoteByKey, todayOpenByKey, 20);

const fnoInst = PINNED_INDEXES.map((idx) => ({ ...idx, isIndex: true }))
  .concat(store.listMapped('FNO', 500).map((s) => ({
    symbol: s.symbol,
    displayName: s.display_name,
    instrumentKey: s.instrument_key,
    exchange: s.exchange,
    segment: s.upstox_segment,
    isIndex: false
  })));
const fnoReport = runFnoStrategyBacktest({
  instruments: fnoInst,
  candlesByKey,
  benchmarkCandles,
  lookbackSessions: 45,
  maxTrades: 300
});
const keyBySym = new Map(fnoInst.map((i) => [i.symbol, i.instrumentKey]));
const fnoHistoryRows = fnoReport.recentTrades.map((t, idx) => ({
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
  dayRank: idx + 1,
  snapshotAt: Date.parse(`${t.sessionDate}T15:30:00+05:30`) || nowMs
}));
const historyFno = buildGroupedHistoryPayload(fnoHistoryRows, candlesByKey, latestQuoteByKey, todayOpenByKey, 20);

// Featured stocks for precomputed deep analysis + chart pack
const featuredSymbols = new Set([
  'RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'SBIN',
  ...cashSignals.map((r) => r.symbol),
  ...cashIntradayRows.map((r) => r.symbol),
  ...(strategies.topAll ?? []).slice(0, 20).map((r) => r.symbol),
  ...(strategies.ipo?.topAll ?? []).slice(0, 35).map((r) => r.symbol),
  ...fnoSignals.slice(0, 18).map((r) => r.symbol)
]);

const benchmarkQuote = latestQuoteByKey.get(benchmarkKey) ?? { lastPrice: niftyOverview?.quote?.lastPrice, closePrice: niftyOverview?.quote?.closePrice };
const analysisPack = {};
const optionsPack = {};
const fundamentalsPack = {};
const instBySym = new Map(store.cashUniverse(2_000).map((row) => [row.symbol, row]));

for (const sym of featuredSymbols) {
  const inst = instBySym.get(sym);
  if (!inst?.instrument_key) continue;
  const candles = (candlesByKey.get(inst.instrument_key) ?? []).slice(-260);
  const quote = latestQuoteByKey.get(inst.instrument_key) ?? (candles.length ? {
    lastPrice: candles.at(-1).close,
    closePrice: candles.length > 1 ? candles.at(-2).close : candles.at(-1).close,
    receivedAt: nowMs
  } : null);
  const isFno = inst.segment === 'FNO';
  const spot = Number(quote?.lastPrice ?? candles.at(-1)?.close ?? 0);
  const sigRow = isFno ? fnoSignals.find((s) => s.symbol === sym) : null;
  const step = Math.max(5, Math.round((spot * 0.01) / 5) * 5 || 10);
  const chain = isFno && spot > 0 ? buildDemoOptionChain({
    spot,
    expiry: sigRow?.expiry ?? '2026-12-29',
    step,
    supportStrike: sigRow?.supportStrike ?? null,
    resistanceStrike: sigRow?.resistanceStrike ?? null
  }) : null;
  const analysis = analyzeStock({
    instrument: inst,
    quote,
    candles,
    benchmarkQuote,
    benchmarkCandles,
    chain,
    sessionFraction: 1
  });
  const fund = buildSampleFundamentals(inst, spot);
  fundamentalsPack[sym] = fund;
  const optionAnalysis = chain ? analyzeOptionChain(chain) : null;
  const opts = isFno ? {
    expiry: sigRow?.expiry ?? '2026-12-29',
    error: null,
    chain: chain ?? [],
    analysis: optionAnalysis,
    combinedSignal: analysis.combinedSignal,
    btst: analysis.btstSignal
  } : null;
  if (isFno && chain) {
    optionsPack[sym] = {
      underlying: { symbol: inst.symbol, display_name: inst.display_name, instrument_key: inst.instrument_key },
      expiry: opts.expiry,
      fetchedAt: nowMs,
      chain,
      optionAnalysis,
      chartAnalysis: analysis.chartAnalysis ?? {},
      signal: analysis.combinedSignal,
      btst: analysis.btstSignal,
      history: { from: candles[0]?.timestamp ?? null, to: candles.at(-1)?.timestamp ?? null, candles: candles.length }
    };
  }
  analysisPack[sym] = {
    instrument: {
      symbol: inst.symbol,
      displayName: inst.display_name,
      sector: inst.sector,
      industry: inst.industry,
      basicIndustry: inst.basic_industry,
      businessTheme: inst.business_theme,
      businessSpecialization: inst.business_specialization,
      ownership: inst.ownership,
      instrumentKey: inst.instrument_key,
      exchange: inst.exchange,
      segment: inst.upstox_segment
    },
    allowlistSegment: inst.segment,
    isFno,
    expiry: opts?.expiry ?? null,
    fetchedAt: nowMs,
    quoteError: null,
    historyError: null,
    history: {
      from: candles[0]?.timestamp ?? null,
      to: candles.at(-1)?.timestamp ?? null,
      candleCount: candles.length,
      candles: candles.slice(-90)
    },
    analysis,
    fundamentals: fund,
    options: opts
  };
}

for (const idx of overviewItems) {
  const sym = idx.instrument.symbol;
  const chain = buildDemoOptionChain({
    spot: idx.quote.lastPrice,
    expiry: idx.expiry,
    step: sym === 'NIFTY50' ? 100 : 200,
    supportStrike: idx.supports?.[0]?.strike ?? null,
    resistanceStrike: idx.resistances?.[0]?.strike ?? null
  });
  const optAnalysis = analyzeOptionChain(chain);
  optionsPack[sym] = {
    underlying: { symbol: sym, display_name: idx.instrument.displayName, instrument_key: idx.instrument.instrumentKey },
    expiry: idx.expiry,
    fetchedAt: nowMs,
    chain,
    optionAnalysis: optAnalysis,
    chartAnalysis: {},
    signal: { available: Boolean(idx.intradaySignal), headline: idx.intradaySignal?.signalLabel ?? 'Neutral', confidence: idx.intradaySignal?.confidence ?? 'Moderate', explanation: idx.intradaySignal?.summary ?? '', confirmation: 'Demo snapshot data', factors: idx.intradaySignal?.factors ?? [] },
    btst: { available: false, headline: 'Index BTST demo preview', confidence: 'Low', checks: 0, reasons: [] },
    history: { from: latestFiiDate, to: latestFiiDate, candles: idx.candles.length }
  };
}

const universe = store.cashUniverse(2_000).map((r) => ({
  symbol: r.symbol,
  display_name: r.display_name,
  sector: r.sector,
  industry: r.industry,
  basic_industry: r.basic_industry,
  business_theme: r.business_theme,
  business_specialization: r.business_specialization,
  ownership: r.ownership,
  segment: r.segment,
  instrument_key: r.instrument_key,
  exchange_token: r.exchange_token ?? null,
  lastPrice: latestQuoteByKey.get(r.instrument_key)?.lastPrice ?? null
}));

const cash = counts.find((row) => row.segment === 'CASH') ?? { total: 0, mapped: 0 };
const fno = counts.find((row) => row.segment === 'FNO') ?? { total: 0, mapped: 0 };

const summaryFiles = [
  writeJson('health.json', {
    status: 'ok',
    demoMode: true,
    snapshotDate: latestFiiDate,
    tokenConfigured: false,
    tokenExpiresAt: null,
    tokenDaysLeft: null,
    tokenExpired: false,
    counts,
    liveFeed: { state: 'connected', mode: 'demo snapshot', subscribedInstrumentCount: fnoQuotes.length, lastError: null },
    exportStatus: { cashStale: false, fnoStale: false, dataDate: latestFiiDate },
    autoScan: { enabled: true, cashIntervalMinutes: 15, fnoIntervalMinutes: 30, syncFiiDiiAfterClose: true, browserAlerts: false, lastAction: `Demo snapshot (${latestFiiDate})` },
    alerts: [],
    latestAlertAt: null
  }),
  writeJson('overview.json', { interval: '5', expiry: 'auto', fetchedAt: nowMs, indexes: overviewItems, indiaVix }),
  writeJson('indexes.json', indexesPayload),
  writeJson('quotes.json', fnoQuotes),
  writeJson('watchlist.json', watchlist),
  writeJson('pins.json', { pins: pinnedItems.map((i) => i.symbol), items: pinnedItems }),
  writeJson('cash-signals.json', {
    signals: cashSignals,
    status: {
      scan: { status: 'complete', phase: 'Demo snapshot ready', mapped: cash.mapped + fno.mapped, total: cash.total + fno.total, succeeded: cashSignals.length, completedAt: nowMs, quotesReceived: cash.mapped + fno.mapped, quotesRequested: cash.mapped + fno.mapped, historyReady: cash.mapped + fno.mapped },
      history: { status: 'complete', cached: cash.mapped + fno.mapped, mapped: cash.mapped + fno.mapped, total: cash.total + fno.total }
    }
  }),
  writeJson('intraday.json', { rows: cashIntradayRows, meta: { ...intradayMeta, timeFrame: intradayMeta.timeframe ?? '15m ORB · 5m' }, scanning: false }),
  writeJson('strategies.json', strategies),
  writeJson('fno-signals.json', {
    signals: fnoSignals,
    btst: fnoBtst,
    status: { status: 'complete', completed: fnoQuotes.length, total: fnoQuotes.length, completedAt: nowMs }
  }),
  writeJson('history-cash.json', historyCash),
  writeJson('history-fno.json', historyFno),
  writeJson('breadth.json', breadth),
  writeJson('fii-dii.json', {
    from: '2026-04-01',
    series: fiiDiiSeries,
    status: { status: 'complete', syncedAt: nowMs }
  }),
  writeJson('cash-summary.json', {
    total: cash.total + fno.total,
    mapped: cash.mapped + fno.mapped,
    cashTotal: cash.total,
    fnoTotal: fno.total,
    themes: store.cashThemes(12)
  }),
  writeJson('stock-fields.json', store.uniqueClassificationFields()),
  writeJson('universe.json', universe),
  writeJson('news.json', {
    articles: newsArticles,
    status: { status: 'complete', articles: newsArticles.length, completedInstruments: cash.mapped, totalInstruments: cash.mapped, completedAt: nowMs }
  }),
  writeJson('analysis-pack.json', analysisPack),
  writeJson('options-pack.json', optionsPack)
];

const totalKb = (summaryFiles.reduce((s, f) => s + f.bytes, 0) / 1024).toFixed(1);
console.log(`Exported ${summaryFiles.length} demo snapshots into dist/demo/ (${totalKb} KB total):`);
for (const f of summaryFiles) console.log(`  - ${f.name}: ${(f.bytes / 1024).toFixed(1)} KB`);
