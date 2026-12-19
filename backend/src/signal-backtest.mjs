import { analyzeCashMomentumSnapshot, buildCashMomentumLevels, cashMomentumReturns, selectCashSignalPortfolio } from './cash-btst.mjs';
import { analyzePriceHistory } from './market-signal.mjs';
import { percentileRankMap } from './strategy-scoring.mjs';

export const CASH_HISTORY_STRATEGY_KEYS = {
  SWING: 'CASH_SWING_CONSOLIDATION',
  BTST: 'CASH_BTST_BREAKOUT',
  TREND: 'CASH_EMA_PULLBACK'
};

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value, digits = 2) {
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function directionalReturn(entryPrice, exitPrice, direction) {
  if (!entryPrice || entryPrice <= 0 || !exitPrice || exitPrice <= 0) return null;
  const raw = ((exitPrice - entryPrice) / entryPrice) * 100;
  return round(direction === 'BEAR' ? -raw : raw, 2);
}

function summarizeGradedHorizon(values) {
  const clean = values.filter((value) => Number.isFinite(value));
  if (!clean.length) return { evaluated: 0, wins: 0, winRate: null, avgReturn: null, medianReturn: null };
  const wins = clean.filter((value) => value > 0).length;
  const avgReturn = round(clean.reduce((sum, value) => sum + value, 0) / clean.length, 2);
  return {
    evaluated: clean.length,
    wins,
    winRate: round((wins / clean.length) * 100, 1),
    avgReturn,
    medianReturn: round(median(clean), 2)
  };
}

function positivePrice(value) {
  const num = finite(value);
  return num != null && num > 0 ? num : null;
}

const quoteIstFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function istQuoteSessionDate(ms) {
  if (!Number.isFinite(Number(ms))) return null;
  const parts = quoteIstFormatter.formatToParts(new Date(Number(ms)));
  const part = (type) => parts.find((item) => item.type === type)?.value ?? '';
  const istDate = `${part('year')}-${part('month')}-${part('day')}`;
  const weekday = part('weekday');
  const minutesOfDay = Number(part('hour')) * 60 + Number(part('minute'));
  if (weekday === 'Sat') return new Date(Date.parse(`${istDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (weekday === 'Sun') return new Date(Date.parse(`${istDate}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
  if (minutesOfDay < 9 * 60 + 15) {
    const backDays = weekday === 'Mon' ? 3 : 1;
    return new Date(Date.parse(`${istDate}T00:00:00Z`) - backDays * 86_400_000).toISOString().slice(0, 10);
  }
  return istDate;
}

/**
 * Grades stored signal_history snapshots against subsequent daily candles and latest spot quotes.
 * Tracks both Signal-Day Close and Next-Day Open -> Latest Close, plus day-by-day return progression.
 */
export function gradeSignalHistoryRows({ rows = [], candlesByKey = new Map(), latestQuoteByKey = new Map(), todayOpenByKey = new Map() }) {
  const gradedRows = rows.map((row) => {
    const series = row.instrumentKey ? (candlesByKey.get(row.instrumentKey) ?? []) : [];
    const sameDayCandle = series.find((candle) => String(candle.timestamp).slice(0, 10) === row.sessionDate);
    const dayClose = positivePrice(sameDayCandle?.close) ?? positivePrice(row.dayClose) ?? positivePrice(row.entryPrice);
    const baseForward = series.filter((candle) => String(candle.timestamp).slice(0, 10) > row.sessionDate);

    const quote = row.instrumentKey ? latestQuoteByKey.get(row.instrumentKey) : null;
    const todayOpen = row.instrumentKey ? todayOpenByKey?.get(row.instrumentKey) : null;
    const liveLast = positivePrice(quote?.lastPrice);
    const lastHistDate = baseForward.length
      ? String(baseForward.at(-1).timestamp).slice(0, 10)
      : String(series.at(-1)?.timestamp ?? '').slice(0, 10);

    const forward = baseForward.slice();
    if (todayOpen?.open != null && liveLast != null && todayOpen.tradingDate > row.sessionDate && todayOpen.tradingDate > lastHistDate) {
      forward.push({
        timestamp: todayOpen.tradingDate,
        open: todayOpen.open,
        high: liveLast,
        low: liveLast,
        close: liveLast,
        isLive: true
      });
    }

    const nextDayOpen = positivePrice(forward[0]?.open);
    const nextDayDate = forward[0]?.timestamp ? String(forward[0].timestamp).slice(0, 10) : null;
    const quoteDate = istQuoteSessionDate(quote?.receivedAt);
    const latestCandleClose = positivePrice(forward.at(-1)?.close) ?? positivePrice(series.at(-1)?.close);
    const useQuoteLatest = liveLast != null && (!quoteDate || !lastHistDate || quoteDate >= lastHistDate);
    const latestClose = (useQuoteLatest ? liveLast : null) ?? latestCandleClose ?? dayClose;
    const latestDate = useQuoteLatest && quoteDate && quoteDate >= lastHistDate
      ? quoteDate
      : (forward.at(-1)?.timestamp ? String(forward.at(-1).timestamp).slice(0, 10) : lastHistDate || row.sessionDate);

    const c1 = forward[0]?.close ?? null;
    const c3 = forward[2]?.close ?? null;
    const c5 = forward[4]?.close ?? null;

    const refEntry = dayClose ?? row.entryPrice;
    const hasForwardSession = forward.length > 0
      || Boolean(quoteDate && quoteDate > row.sessionDate)
      || Boolean(liveLast != null && latestDate > row.sessionDate && liveLast !== refEntry);
    const ret1d = directionalReturn(refEntry, c1, row.direction);
    const ret3d = directionalReturn(refEntry, c3, row.direction);
    const ret5d = directionalReturn(refEntry, c5, row.direction);
    const retLatest = hasForwardSession ? directionalReturn(refEntry, latestClose, row.direction) : null;
    const retOpenToLatest = directionalReturn(nextDayOpen, latestClose, row.direction);
    const ret1dFromOpen = directionalReturn(nextDayOpen, c1, row.direction);

    const nextGapPct = nextDayOpen != null ? directionalReturn(refEntry, nextDayOpen, row.direction) : null;
    let rule10_7Outcome = 'PENDING';
    let rule10_7Return = null;
    if (hasForwardSession && refEntry != null && refEntry > 0) {
      if (nextGapPct != null && nextGapPct > 3.0) {
        rule10_7Outcome = 'SKIP_GAP';
      } else if (forward.length) {
        const sim = simulateTargetStop(refEntry, forward, row.direction, { targetPct: 10, stopPct: 7, maxHoldSessions: forward.length });
        if (sim.outcome === 'TARGET') {
          rule10_7Outcome = 'TARGET_10';
          rule10_7Return = sim.ruleReturn;
        } else if (sim.outcome === 'STOP') {
          rule10_7Outcome = 'STOP_7';
          rule10_7Return = sim.ruleReturn;
        } else {
          rule10_7Outcome = 'OPEN';
          rule10_7Return = retLatest;
        }
      } else if (retLatest != null) {
        rule10_7Outcome = 'OPEN';
        rule10_7Return = retLatest;
      }
    }

    const dailyReturns = forward.slice(0, 10).map((bar, idx) => ({
      date: String(bar.timestamp).slice(0, 10),
      dayNum: idx + 1,
      close: round(positivePrice(bar.close), 2),
      openToClosePct: directionalReturn(nextDayOpen, bar.close, row.direction),
      closeToClosePct: directionalReturn(refEntry, bar.close, row.direction),
      live: Boolean(bar.isLive)
    }));

    return {
      ...row,
      dayClose: round(dayClose, 2),
      nextDayOpen: round(nextDayOpen, 2),
      nextDayDate,
      latestClose: round(latestClose, 2),
      latestPrice: round(latestClose, 2),
      latestDate,
      forwardSessions: forward.length,
      ret1d,
      ret3d,
      ret5d,
      retLatest,
      retOpenToLatest,
      ret1dFromOpen,
      rule10_7Outcome,
      rule10_7Return,
      dailyReturns,
      hit1d: ret1d == null ? null : ret1d > 0,
      hit3d: ret3d == null ? null : ret3d > 0,
      hit5d: ret5d == null ? null : ret5d > 0,
      hitLatest: retLatest == null ? null : retLatest > 0,
      hitOpenToLatest: retOpenToLatest == null ? null : retOpenToLatest > 0
    };
  });

  const byStrategy = new Map();
  for (const item of gradedRows) {
    const bucket = byStrategy.get(item.strategy) ?? [];
    bucket.push(item);
    byStrategy.set(item.strategy, bucket);
  }

  const summarizeRule10_7 = (list) => {
    const targets = list.filter((i) => i.rule10_7Outcome === 'TARGET_10').length;
    const stops = list.filter((i) => i.rule10_7Outcome === 'STOP_7').length;
    const open = list.filter((i) => i.rule10_7Outcome === 'OPEN').length;
    const skippedGap = list.filter((i) => i.rule10_7Outcome === 'SKIP_GAP').length;
    const base = summarizeGradedHorizon(list.map((i) => i.rule10_7Return));
    return { ...base, targets, stops, open, skippedGap };
  };

  const summaries = [...byStrategy.entries()].map(([strategy, list]) => ({
    strategy,
    totalSignals: list.length,
    oneDay: summarizeGradedHorizon(list.map((item) => item.ret1d)),
    threeDay: summarizeGradedHorizon(list.map((item) => item.ret3d)),
    fiveDay: summarizeGradedHorizon(list.map((item) => item.ret5d)),
    latest: summarizeGradedHorizon(list.map((item) => item.retLatest)),
    openToLatest: summarizeGradedHorizon(list.map((item) => item.retOpenToLatest)),
    rule10_7: summarizeRule10_7(list)
  }));

  return { rows: gradedRows, summaries };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Simulates an executable Target vs Stop-Loss exit rule across daily OHLC bars.
 * Conservative rule: if both stop and target breach inside the same bar (without gap-open target), stop executes first.
 */
export function simulateTargetStop(entryPrice, forwardBars = [], direction = 'BULL', { targetPct = 1.75, stopPct = 1.25, maxHoldSessions = 2 } = {}) {
  if (!entryPrice || entryPrice <= 0 || !forwardBars.length) {
    return { ruleReturn: null, outcome: 'PENDING', targetPct, stopPct, holdDays: 0 };
  }
  const horizon = forwardBars.slice(0, maxHoldSessions);
  for (let i = 0; i < horizon.length; i += 1) {
    const bar = horizon[i];
    const open = finite(bar?.open) ?? finite(bar?.close);
    const high = finite(bar?.high) ?? open;
    const low = finite(bar?.low) ?? open;
    const close = finite(bar?.close);
    if (close == null) continue;

    if (direction === 'BEAR') {
      const targetPrice = entryPrice * (1 - targetPct / 100);
      const stopPrice = entryPrice * (1 + stopPct / 100);
      if (open != null && open >= stopPrice) return { ruleReturn: round(((entryPrice - open) / entryPrice) * 100, 2), outcome: 'STOP', targetPct, stopPct, holdDays: i + 1 };
      if (open != null && open <= targetPrice) return { ruleReturn: round(((entryPrice - open) / entryPrice) * 100, 2), outcome: 'TARGET', targetPct, stopPct, holdDays: i + 1 };
      if (high != null && high >= stopPrice) return { ruleReturn: round(-stopPct, 2), outcome: 'STOP', targetPct, stopPct, holdDays: i + 1 };
      if (low != null && low <= targetPrice) return { ruleReturn: round(targetPct, 2), outcome: 'TARGET', targetPct, stopPct, holdDays: i + 1 };
    } else {
      const targetPrice = entryPrice * (1 + targetPct / 100);
      const stopPrice = entryPrice * (1 - stopPct / 100);
      if (open != null && open <= stopPrice) return { ruleReturn: round(((open - entryPrice) / entryPrice) * 100, 2), outcome: 'STOP', targetPct, stopPct, holdDays: i + 1 };
      if (open != null && open >= targetPrice) return { ruleReturn: round(((open - entryPrice) / entryPrice) * 100, 2), outcome: 'TARGET', targetPct, stopPct, holdDays: i + 1 };
      if (low != null && low <= stopPrice) return { ruleReturn: round(-stopPct, 2), outcome: 'STOP', targetPct, stopPct, holdDays: i + 1 };
      if (high != null && high >= targetPrice) return { ruleReturn: round(targetPct, 2), outcome: 'TARGET', targetPct, stopPct, holdDays: i + 1 };
    }
  }
  const lastClose = finite(horizon.at(-1)?.close);
  return {
    ruleReturn: lastClose == null ? null : directionalReturn(entryPrice, lastClose, direction),
    outcome: 'TIME',
    targetPct,
    stopPct,
    holdDays: horizon.length
  };
}

function summarizeTradeSet(name, trades, primaryHorizon = 'fiveDay', ruleSpec = null) {
  const oneDay = trades.map((item) => item.ret1d);
  const oneDayHigh = trades.map((item) => item.high1d);
  const threeDay = trades.map((item) => item.ret3d);
  const fiveDay = trades.map((item) => item.ret5d);
  const ruleReturns = trades.map((item) => item.ruleReturn);
  const primary = primaryHorizon === 'oneDay' ? oneDay : fiveDay;
  const validPrimary = primary.filter(Number.isFinite);
  const grossWins = validPrimary.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const grossLosses = Math.abs(validPrimary.filter((value) => value < 0).reduce((sum, value) => sum + value, 0));
  const profitFactor = grossLosses > 0 ? round(grossWins / grossLosses, 2) : grossWins > 0 ? 99 : null;

  const validRules = ruleReturns.filter(Number.isFinite);
  const ruleWins = validRules.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const ruleLosses = Math.abs(validRules.filter((value) => value < 0).reduce((sum, value) => sum + value, 0));
  const ruleStats = summarizeGradedHorizon(ruleReturns);

  return {
    strategy: name,
    totalTrades: trades.length,
    oneDay: summarizeGradedHorizon(oneDay),
    oneDayFollowThrough: summarizeGradedHorizon(oneDayHigh),
    threeDay: summarizeGradedHorizon(threeDay),
    fiveDay: summarizeGradedHorizon(fiveDay),
    executedRule: {
      ...ruleStats,
      targetPct: ruleSpec?.targetPct ?? null,
      stopPct: ruleSpec?.stopPct ?? null,
      maxHoldSessions: ruleSpec?.maxHoldSessions ?? null,
      targetHits: trades.filter((t) => t.ruleOutcome === 'TARGET').length,
      stopHits: trades.filter((t) => t.ruleOutcome === 'STOP').length,
      timeExits: trades.filter((t) => t.ruleOutcome === 'TIME').length,
      profitFactor: ruleLosses > 0 ? round(ruleWins / ruleLosses, 2) : ruleWins > 0 ? 99 : null
    },
    profitFactor,
    bestTrade: trades.length ? trades.reduce((best, item) => ((item.primaryReturn ?? -99) > (best.primaryReturn ?? -99) ? item : best), trades[0]) : null,
    worstTrade: trades.length ? trades.reduce((worst, item) => ((item.primaryReturn ?? 99) < (worst.primaryReturn ?? 99) ? item : worst), trades[0]) : null
  };
}

function fastWindowMedian(arr, fromIdx, toIdx, scratch) {
  let len = 0;
  for (let k = fromIdx; k < toIdx; k += 1) {
    const v = arr[k];
    if (v != null && Number.isFinite(v)) scratch[len++] = v;
  }
  if (!len) return null;
  // Insertion sort on small fixed windows (n <= 20) avoids heap allocations.
  for (let i = 1; i < len; i += 1) {
    const key = scratch[i];
    let j = i - 1;
    while (j >= 0 && scratch[j] > key) {
      scratch[j + 1] = scratch[j];
      j -= 1;
    }
    scratch[j + 1] = key;
  }
  const mid = len >> 1;
  return len & 1 ? scratch[mid] : (scratch[mid - 1] + scratch[mid]) / 2;
}

function fastSliceEma(closes, fromIdx, toIdx, period) {
  const count = toIdx - fromIdx;
  if (count <= 0) return null;
  const span = Math.max(period * 2, period);
  const start = Math.max(fromIdx, toIdx - span);
  const mult = 2 / (period + 1);
  let val = closes[start];
  for (let k = start + 1; k < toIdx; k += 1) {
    val = closes[k] * mult + val * (1 - mult);
  }
  return val;
}

/**
 * Replays the upgraded Cash BTST & Swing strategy across stored daily candles without API calls.
 * Optimized with flat numeric arrays and reusable scratch buffers for sub-second scans.
 */
export function runCashStrategyBacktest({ instruments = [], candlesByKey = new Map(), benchmarkCandles = [], lookbackSessions = 35, maxTrades = 120 }) {
  const benchmarkByDate = new Map();
  let bEma50 = benchmarkCandles.length ? finite(benchmarkCandles[0]?.close) : null;
  for (let index = 0; index < benchmarkCandles.length; index += 1) {
    const close = finite(benchmarkCandles[index]?.close);
    if (close != null && bEma50 != null) {
      bEma50 = index === 0 ? close : close * (2 / 51) + bEma50 * (49 / 51);
    }
    if (index < 10) continue;
    const prev1 = finite(benchmarkCandles[index - 1]?.close);
    const prev5 = finite(benchmarkCandles[index - 5]?.close);
    const prev10 = finite(benchmarkCandles[index - 10]?.close);
    const prev20 = index >= 20 ? finite(benchmarkCandles[index - 20]?.close) : null;
    const prev60 = index >= 60 ? finite(benchmarkCandles[index - 60]?.close) : null;
    const prev63 = index >= 63 ? finite(benchmarkCandles[index - 63]?.close) : null;
    const date = String(benchmarkCandles[index]?.timestamp ?? '').slice(0, 10);
    if (!date || !close || !prev1) continue;
    benchmarkByDate.set(date, {
      daily: ((close - prev1) / prev1) * 100,
      five: prev5 ? ((close - prev5) / prev5) * 100 : null,
      ten: prev10 ? ((close - prev10) / prev10) * 100 : null,
      twenty: prev20 ? ((close - prev20) / prev20) * 100 : null,
      sixty: prev60 ? ((close - prev60) / prev60) * 100 : null,
      sixtyThree: prev63 ? ((close - prev63) / prev63) * 100 : null,
      aboveEma50: bEma50 != null ? close > bEma50 : true
    });
  }

  const testedSessions = new Set();
  const minTurnover = Number(process.env.CASH_SIGNAL_MIN_MEDIAN_TURNOVER ?? 100_000_000);
  const candidatesByDate = new Map();
  const tradeMeta = new Map();

  for (const instrument of instruments) {
    const key = instrument.instrument_key ?? instrument.instrumentKey;
    if (!key) continue;
    const rawCandles = candlesByKey.get(key);
    if (!rawCandles || rawCandles.length < 65) continue;

    const n = rawCandles.length;
    const clean = [];
    for (let i = 0; i < n; i += 1) {
      const c = rawCandles[i];
      if (finite(c?.high) != null && finite(c?.low) != null && finite(c?.close) != null && finite(c?.volume) != null) {
        clean.push(c);
      }
    }
    const cleanCount = clean.length;
    if (cleanCount < 65) continue;

    const startIdx = Math.max(60, cleanCount - lookbackSessions - 1);
    const endIdx = cleanCount - 2;
    for (let idx = startIdx; idx <= endIdx; idx += 1) {
      const bar = clean[idx];
      const next1 = clean[idx + 1];
      const entryPrice = finite(bar.close);
      if (!entryPrice || entryPrice < 50 || !finite(next1?.close)) continue;

      const prevClose = finite(clean[idx - 1].close);
      const dailyPct = prevClose ? ((entryPrice - prevClose) / prevClose) * 100 : null;
      const date = String(bar.timestamp).slice(0, 10);
      testedSessions.add(date);
      if (dailyPct == null || dailyPct >= 8) continue;

      const histStart = Math.max(0, idx - 252);
      const level = buildCashMomentumLevels(clean.slice(histStart, idx), 60);
      if (!level.available || (level.avgTurnover20 ?? level.medianTurnover ?? 0) < minTurnover) continue;

      const result = analyzeCashMomentumSnapshot({
        symbol: instrument.symbol,
        displayName: instrument.display_name ?? instrument.displayName,
        businessTheme: instrument.business_theme ?? instrument.businessTheme ?? '',
        businessSpecialization: instrument.business_specialization ?? instrument.businessSpecialization ?? '',
        instrumentKey: key,
        level,
        quote: {
          last_price: entryPrice,
          volume: finite(bar.volume),
          ohlc: { open: finite(bar.open) ?? prevClose, high: finite(bar.high), low: finite(bar.low), close: prevClose }
        },
        benchmarkReturns: benchmarkByDate.get(date) ?? null,
        sessionFraction: 1
      });
      if (!result.eligible) continue;

      const dayList = candidatesByDate.get(date) ?? [];
      dayList.push(result);
      candidatesByDate.set(date, dayList);
      tradeMeta.set(`${date}:${instrument.symbol}`, { clean, idx, entryPrice, next1 });
    }
  }

  const tradesNow = [];
  const tradesBuilding = [];
  for (const [date, dayAnalyses] of candidatesByDate.entries()) {
    const selected = selectCashSignalPortfolio(dayAnalyses);
    for (const pick of selected) {
      const ctx = tradeMeta.get(`${date}:${pick.symbol}`);
      if (!ctx) continue;
      const { clean, idx, entryPrice, next1 } = ctx;
      const cleanCount = clean.length;
      const ret1d = round(((next1.close - entryPrice) / entryPrice) * 100, 2);
      const high1d = round(((next1.high - entryPrice) / entryPrice) * 100, 2);
      const next3 = clean[idx + 3];
      const next5 = clean[idx + 5];
      const ret3d = next3?.close ? round(((next3.close - entryPrice) / entryPrice) * 100, 2) : null;
      const ret5d = next5?.close ? round(((next5.close - entryPrice) / entryPrice) * 100, 2) : null;
      const ruleSpec = pick.strategyKey === 'BTST'
        ? { targetPct: 2.0, stopPct: 1.5, maxHoldSessions: 2 }
        : { targetPct: 4.5, stopPct: 2.25, maxHoldSessions: 10 };
      const forwardSlice = clean.slice(idx + 1, Math.min(cleanCount, idx + 1 + ruleSpec.maxHoldSessions));
      const sim = simulateTargetStop(entryPrice, forwardSlice, 'BULL', ruleSpec);

      const trade = {
        sessionDate: date,
        symbol: pick.symbol,
        displayName: pick.displayName,
        businessTheme: pick.businessTheme ?? '',
        signal: pick.signal,
        strategyKey: pick.strategyKey,
        score: pick.score,
        rankScore: pick.rankScore,
        entryPrice: round(entryPrice, 2),
        ret1d,
        high1d,
        ret3d,
        ret5d,
        ruleReturn: sim.ruleReturn,
        ruleOutcome: sim.outcome,
        primaryReturn: pick.strategyKey === 'BTST' ? (sim.ruleReturn ?? ret1d) : (ret5d ?? ret3d ?? ret1d)
      };
      if (pick.strategyKey === 'BTST') tradesNow.push(trade);
      else tradesBuilding.push(trade);
    }
  }

  const combinedRecent = [...tradesNow, ...tradesBuilding]
    .sort((left, right) => right.sessionDate.localeCompare(left.sessionDate) || (right.rankScore ?? 0) - (left.rankScore ?? 0))
    .slice(0, maxTrades);

  return {
    mode: 'cash',
    generatedAt: Date.now(),
    lookbackSessions,
    testedSessionCount: testedSessions.size,
    momentumNow: summarizeTradeSet('BTST — Strong Close', tradesNow, 'oneDay', { targetPct: 2.0, stopPct: 1.5, maxHoldSessions: 2 }),
    momentumBuilding: summarizeTradeSet('Swing & Pullback Buy', tradesBuilding, 'fiveDay', { targetPct: 4.5, stopPct: 2.25, maxHoldSessions: 10 }),
    recentTrades: combinedRecent
  };
}

/**
 * Replays the live 3 Cash Signal strategies day-by-day from `fromDate` (e.g. '2026-12-01') using
 * historical daily closes + cross-sectional SectorPercentile & MarketScore, producing signal_history
 * log records ready to be saved and tracked from signal dayClose to today's close.
 */
export function backtestCashSignalsToLog({
  instruments = [],
  candlesByKey = new Map(),
  benchmarkCandles = [],
  fromDate = '2026-12-01',
  toDate = null,
  cooldownDays = 14
} = {}) {
  const minTurnover = Number(process.env.CASH_SIGNAL_MIN_MEDIAN_TURNOVER ?? 100_000_000);
  const benchClean = (benchmarkCandles ?? [])
    .filter((c) => finite(c?.close) != null && c?.timestamp)
    .map((c) => ({ ...c, date: String(c.timestamp).slice(0, 10) }));

  const benchCtxByDate = new Map();
  for (let i = 50; i < benchClean.length; i += 1) {
    const bar = benchClean[i];
    if (bar.date < fromDate || (toDate && bar.date > toDate)) continue;
    const bLvl = buildCashMomentumLevels(benchClean.slice(Math.max(0, i - 240), i), 50);
    if (!bLvl.available) continue;
    const bQuote = { last_price: bar.close, ohlc: { open: bar.open ?? bar.close, high: bar.high ?? bar.close, low: bar.low ?? bar.close, close: bar.close } };
    const returns = cashMomentumReturns(bLvl, bQuote);
    benchCtxByDate.set(bar.date, { bar, level: bLvl, returns });
  }

  // Clean stock series once and index trading dates >= fromDate
  const stockEntries = [];
  const allDatesSet = new Set(benchCtxByDate.keys());
  for (const inst of instruments) {
    const key = inst.instrument_key ?? inst.instrumentKey;
    if (!key) continue;
    const raw = candlesByKey.get(key);
    if (!raw || raw.length < 62) continue;
    const clean = [];
    const dateIdx = new Map();
    for (const c of raw) {
      if (finite(c?.high) != null && finite(c?.low) != null && finite(c?.close) != null && finite(c?.volume) != null && c?.timestamp) {
        const d = String(c.timestamp).slice(0, 10);
        dateIdx.set(d, clean.length);
        clean.push({ ...c, date: d });
        if (!benchCtxByDate.size && d >= fromDate && (!toDate || d <= toDate)) allDatesSet.add(d);
      }
    }
    if (clean.length >= 62) stockEntries.push({ inst, key, clean, dateIdx });
  }

  const dates = [...allDatesSet].filter((d) => d >= fromDate && (!toDate || d <= toDate)).sort();
  const records = [];
  const byStrategyCounts = {
    CASH_SWING_CONSOLIDATION: 0,
    CASH_BTST_BREAKOUT: 0,
    CASH_EMA_PULLBACK: 0
  };
  const dateCounts = {};
  const lastLoggedDateBySymbol = new Map();

  for (const date of dates) {
    const benchCtx = benchCtxByDate.get(date) ?? null;
    const bRet = benchCtx?.returns ?? null;
    const prepared = [];
    const sectorScoresRaw = new Map();
    let breadthEligible = 0;
    let breadthAbove50 = 0;

    for (const entry of stockEntries) {
      const idx = entry.dateIdx.get(date);
      if (idx == null || idx < 60) continue;
      const bar = entry.clean[idx];
      if (bar.close < 50) continue;
      const level = buildCashMomentumLevels(entry.clean.slice(Math.max(0, idx - 252), idx), 60);
      if (!level.available || (level.avgTurnover20 ?? level.medianTurnover ?? 0) < minTurnover) continue;

      if (level.ema50 != null) {
        breadthEligible += 1;
        if (bar.close > level.ema50) breadthAbove50 += 1;
      }
      const rs20 = level.twentySessionBase > 0
        ? ((bar.close - level.twentySessionBase) / level.twentySessionBase) * 100 - (bRet?.twenty ?? 0)
        : 0;
      const rs5 = level.fiveSessionBase > 0
        ? ((bar.close - level.fiveSessionBase) / level.fiveSessionBase) * 100 - (bRet?.five ?? 0)
        : 0;
      const sKey = String(entry.inst.sector || entry.inst.business_theme || entry.inst.businessTheme || 'General').trim();
      const agg = sectorScoresRaw.get(sKey) ?? { sum: 0, count: 0 };
      agg.sum += 0.35 * rs5 + 0.65 * rs20;
      agg.count += 1;
      sectorScoresRaw.set(sKey, agg);

      prepared.push({ entry, bar, level, sKey });
    }

    if (!prepared.length) continue;

    const sectorAvgMap = new Map([...sectorScoresRaw.entries()].map(([k, v]) => [k, v.count > 0 ? v.sum / v.count : 0]));
    const sectorPercentileMap = percentileRankMap(sectorAvgMap);
    const breadth50Pct = breadthEligible > 0 ? (breadthAbove50 / breadthEligible) * 100 : 50;
    const marketScore = benchCtx
      ? (benchCtx.bar.close > (benchCtx.level.ema20 ?? Infinity) ? 2 : 0)
        + (benchCtx.bar.close > (benchCtx.level.ema50 ?? Infinity) ? 2 : 0)
        + (benchCtx.bar.close > (benchCtx.level.ema200 ?? Infinity) ? 2 : 0)
        + ((benchCtx.level.ema20 ?? 0) > (benchCtx.level.ema50 ?? Infinity) ? 2 : 0)
        + (breadth50Pct >= 55 ? 2 : 0)
      : 6;

    const dayAnalyses = [];
    for (const { entry, bar, level, sKey } of prepared) {
      const analysis = analyzeCashMomentumSnapshot({
        symbol: entry.inst.symbol,
        displayName: entry.inst.display_name ?? entry.inst.displayName ?? entry.inst.symbol,
        sector: entry.inst.sector,
        businessTheme: entry.inst.business_theme ?? entry.inst.businessTheme ?? '',
        businessSpecialization: entry.inst.business_specialization ?? entry.inst.businessSpecialization ?? '',
        instrumentKey: entry.key,
        level,
        quote: {
          last_price: bar.close,
          volume: bar.volume,
          ohlc: {
            open: finite(bar.open) ?? level.previousClose,
            high: finite(bar.high),
            low: finite(bar.low),
            close: level.previousClose
          }
        },
        benchmarkReturns: bRet,
        sectorPercentile: sectorPercentileMap.get(sKey) ?? 50,
        marketScore,
        sessionFraction: 1
      });
      if (analysis.eligible) dayAnalyses.push(analysis);
    }

    const selected = selectCashSignalPortfolio(dayAnalyses);
    const snapshotAt = Date.parse(`${date}T15:30:00+05:30`);
    let loggedToday = 0;
    for (const pick of selected) {
      // Cooldown scoped per (symbol, strategyKey) so an earlier Pullback/BTST never blocks a fresh Swing breakout.
      const cooldownKey = `${pick.symbol}:${pick.strategyKey}`;
      if (cooldownDays > 0) {
        const prevDate = lastLoggedDateBySymbol.get(cooldownKey);
        if (prevDate) {
          const daysApart = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${prevDate}T00:00:00Z`)) / 86_400_000;
          if (Number.isFinite(daysApart) && daysApart <= cooldownDays) continue;
        }
      }
      lastLoggedDateBySymbol.set(cooldownKey, date);
      loggedToday += 1;
      const mappedStrategy = CASH_HISTORY_STRATEGY_KEYS[pick.strategyKey] ?? 'CASH_BTST_BREAKOUT';
      byStrategyCounts[mappedStrategy] = (byStrategyCounts[mappedStrategy] ?? 0) + 1;
      records.push({
        strategy: mappedStrategy,
        sessionDate: date,
        symbol: pick.symbol,
        displayName: pick.displayName ?? pick.symbol,
        instrumentKey: pick.instrumentKey,
        signal: pick.signal,
        direction: 'BULL',
        confidence: pick.confidence,
        score: pick.score,
        rankScore: pick.rankScore,
        entryPrice: pick.metrics.close,
        dayClose: pick.metrics.close,
        snapshotAt: Number.isFinite(snapshotAt) ? snapshotAt : Date.now()
      });
    }
    dateCounts[date] = loggedToday;
  }

  return {
    fromDate,
    latestDate: dates.at(-1) ?? null,
    sessionsTested: dates.length,
    totalRecords: records.length,
    byStrategyCounts,
    dateCounts,
    records
  };
}

/**
 * Replays directional Bullish & Bearish FnO chart trend setups across stored FnO daily candles.
 * Applies 50D EMA + benchmark regime gates on Bearish setups and evaluates a +3.5%/-2.0% risk rule.
 */
export function runFnoStrategyBacktest({ instruments = [], candlesByKey = new Map(), benchmarkCandles = [], lookbackSessions = 35, maxTrades = 120 }) {
  const bullishTrades = [];
  const bearishTrades = [];
  const testedSessions = new Set();
  const benchmarkByDate = new Map();
  for (let index = 20; index < benchmarkCandles.length; index += 1) {
    const date = String(benchmarkCandles[index]?.timestamp ?? '').slice(0, 10);
    if (!date) continue;
    const benchChart = analyzePriceHistory(benchmarkCandles.slice(Math.max(0, index - 55), index + 1));
    if (benchChart.available) benchmarkByDate.set(date, benchChart);
  }

  for (const instrument of instruments) {
    const key = instrument.instrument_key ?? instrument.instrumentKey;
    if (!key) continue;
    const candles = candlesByKey.get(key);
    if (!candles || candles.length < 30) continue;

    const startIdx = Math.max(25, candles.length - lookbackSessions - 1);
    const endIdx = candles.length - 2;
    for (let idx = startIdx; idx <= endIdx; idx += 1) {
      const bar = candles[idx];
      const next1 = candles[idx + 1];
      if (!bar?.close || !next1?.close) continue;

      const historySlice = candles.slice(Math.max(0, idx - 65), idx + 1);
      const chart = analyzePriceHistory(historySlice);
      if (!chart.available) continue;

      const date = String(bar.timestamp).slice(0, 10);
      const benchChart = benchmarkByDate.get(date);
      const benchStrongBull = Boolean(benchChart?.available && benchChart.score >= 2 && (benchChart.fiveDayReturn ?? 0) > 1.0);
      const below50 = chart.ema50 == null || bar.close < chart.ema50;

      let direction = null;
      let signal = null;
      if (chart.score >= 2 && (chart.rsi14 == null || chart.rsi14 <= 78) && (chart.fiveDayReturn ?? 0) <= 14) {
        direction = 'BULL';
        signal = 'Bullish setup';
      } else if (chart.score <= -2 && below50 && !benchStrongBull && (chart.emaSlopePct ?? 0) <= 0 && (chart.rsi14 == null || chart.rsi14 >= 22) && (chart.fiveDayReturn ?? 0) >= -14) {
        direction = 'BEAR';
        signal = 'Bearish setup';
      }
      if (!direction) continue;

      testedSessions.add(date);
      const entryPrice = bar.close;
      const ret1d = directionalReturn(entryPrice, next1.close, direction);
      const high1d = directionalReturn(entryPrice, direction === 'BULL' ? next1.high : next1.low, direction);
      const next3 = candles[idx + 3];
      const next5 = candles[idx + 5];
      const ret3d = next3?.close ? directionalReturn(entryPrice, next3.close, direction) : null;
      const ret5d = next5?.close ? directionalReturn(entryPrice, next5.close, direction) : null;
      const ruleSpec = {
        targetPct: round(clamp((chart.atrPct ?? 2) * 1.6, 2.5, 6.0), 2),
        stopPct: round(clamp((chart.atrPct ?? 2) * 1.0, 1.5, 3.5), 2),
        maxHoldSessions: 5
      };
      const sim = simulateTargetStop(entryPrice, candles.slice(idx + 1, idx + 6), direction, ruleSpec);
      const rankScore = round(Math.abs(chart.score) * 10 + Math.min(Math.abs(chart.trendZ ?? 0) * 3, 9) + Math.min(Math.abs(chart.fiveDayReturn ?? 0), 10), 2);

      const trade = {
        sessionDate: date,
        symbol: instrument.symbol,
        displayName: instrument.display_name ?? instrument.displayName,
        signal,
        direction,
        score: chart.score,
        rankScore,
        entryPrice: round(entryPrice, 2),
        ret1d,
        high1d,
        ret3d,
        ret5d,
        ruleReturn: sim.ruleReturn,
        ruleOutcome: sim.outcome,
        primaryReturn: sim.ruleReturn ?? ret5d ?? ret3d ?? ret1d
      };
      if (direction === 'BULL') bullishTrades.push(trade);
      else bearishTrades.push(trade);
    }
  }

  const combinedRecent = [...bullishTrades, ...bearishTrades]
    .sort((left, right) => right.sessionDate.localeCompare(left.sessionDate) || (right.rankScore ?? 0) - (left.rankScore ?? 0))
    .slice(0, maxTrades);

  return {
    mode: 'fno',
    generatedAt: Date.now(),
    lookbackSessions,
    testedSessionCount: testedSessions.size,
    bullish: summarizeTradeSet('Bullish setup', bullishTrades, 'fiveDay', { targetPct: 3.5, stopPct: 2.0, maxHoldSessions: 5 }),
    bearish: summarizeTradeSet('Bearish setup', bearishTrades, 'fiveDay', { targetPct: 3.5, stopPct: 2.0, maxHoldSessions: 5 }),
    recentTrades: combinedRecent
  };
}
