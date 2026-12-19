import {
  atrSeries,
  clamp,
  clip01,
  computeCompositeCleanliness,
  emaSeries,
  finite,
  mean,
  median,
  round,
  rsiSeries
} from './strategy-indicators.mjs';
import { evaluateCommonPenalties } from './strategy-scoring.mjs';

export const CASH_STRATEGY_CAPS = {
  SWING: Infinity,
  BTST: Infinity,
  TREND: Infinity
};
export const CASH_MAX_TOTAL_SIGNALS = Infinity;
export const MIN_CASH_SCORE = Number(process.env.CASH_SIGNAL_MIN_SCORE ?? 50);
export const MAX_STOCKS_PER_SECTOR = Infinity;

export const CASH_WEIGHTS = {
  SWING: { rs: 20, vol: 20, candle: 10, clean: 10, setup: 15, sector: 10, entry: 10, market: 5 },
  BTST: { rs: 20, vol: 25, candle: 20, clean: 5, setup: 10, sector: 5, entry: 10, market: 5 },
  TREND: { rs: 15, vol: 15, candle: 10, clean: 25, setup: 10, sector: 5, entry: 15, market: 5 }
};

export const CASH_SIGNAL_LABELS = {
  SWING: 'Swing — Base Breakout',
  BTST: 'BTST — Strong Close',
  TREND: 'Pullback Buy — EMA Dip & Retest'
};

export const CASH_STRATEGY_PRIORITY = {
  SWING: 3,
  BTST: 2,
  TREND: 1
};

const MIN_STOCK_PRICE = Number(process.env.CASH_SIGNAL_MIN_PRICE ?? 50);
const MIN_AVG_TURNOVER = Number(process.env.CASH_SIGNAL_MIN_AVG_TURNOVER ?? 100_000_000); // ₹10 Cr
const MIN_RS63_OUTPERFORMANCE = 10.0;
const MIN_PULLBACK_CLEANLINESS = 50;
const MAX_EMA20_EXT_RATIO = 1.10;
const MAX_DAILY_GAIN_PCT = 8.0;
const MAX_STOP_RISK_PCT = 7.0;

function percentChange(value, base) {
  return finite(value) != null && finite(base) != null && base > 0 ? ((value - base) / base) * 100 : null;
}

function cleanCandles(candles) {
  return (candles ?? [])
    .filter((candle) => [candle?.high, candle?.low, candle?.close, candle?.volume].every((v) => finite(v) != null))
    .map((c) => ({
      timestamp: c.timestamp,
      open: finite(c.open) ?? finite(c.close),
      high: finite(c.high),
      low: finite(c.low),
      close: finite(c.close),
      volume: finite(c.volume)
    }))
    .slice(-252);
}

export function classifyCashScore(score) {
  if (score >= 90) return 'ELITE';
  if (score >= 80) return 'HIGH_CONVICTION';
  if (score >= 75) return 'TRADE_READY';
  if (score >= 65) return 'WATCHLIST';
  if (score >= 55) return 'RADAR';
  return 'REJECTED';
}

/**
 * Precomputes compact daily baselines stored in cash_momentum_level so live bulk scans
 * can evaluate all 4 Cash strategies rapidly without re-reading daily_candle rows.
 */
export function buildCashMomentumLevels(candles, minimumCandles = 60) {
  const clean = cleanCandles(candles);
  if (clean.length < minimumCandles) {
    return { available: false, reason: `A minimum of ${minimumCandles} complete daily candles is required.` };
  }

  const n = clean.length;
  const previous = clean[n - 1];
  const closes = clean.map((c) => c.close);
  const ema10Arr = emaSeries(closes, 10);
  const ema20Arr = emaSeries(closes, 20);
  const ema50Arr = emaSeries(closes, Math.min(50, n));
  const ema200Arr = n >= 200 ? emaSeries(closes, 200) : [];
  const atr5Arr = atrSeries(clean, 5);
  const atr14Arr = atrSeries(clean, 14);
  const atr20Arr = atrSeries(clean, 20);
  const atr5 = atr5Arr.at(-1);
  const atr20 = atr20Arr.at(-1);

  const priorFour = clean.slice(-4);
  const priorFive = clean.slice(-5);
  const priorNine = clean.slice(-9);
  const priorTen = clean.slice(-10);
  const priorFifteen = clean.slice(-15);
  const priorTwenty = clean.slice(-20);
  const prevFiveHigh = Math.max(...priorFive.map((c) => c.high));
  const prevFiveLow = Math.min(...priorFive.map((c) => c.low));
  const prevFiveAvgVol = mean(priorFive.map((c) => c.volume));
  const avgVol20 = mean(priorTwenty.map((c) => c.volume));
  const priorFifteenHigh = Math.max(...priorFifteen.map((c) => c.high));
  const priorFifteenLow = Math.min(...priorFifteen.map((c) => c.low));
  const baseRange15Pct = priorFifteenLow > 0 ? round(((priorFifteenHigh - priorFifteenLow) / priorFifteenLow) * 100, 2) : null;
  const avgTurnover20 = mean(priorTwenty.map((c) => c.close * c.volume));
  const high252 = round(Math.max(...clean.map((c) => c.high)));
  const avgDailyRangePct = round(mean(priorTwenty.map((c) => (c.low > 0 ? ((c.high - c.low) / c.low) * 100 : 0))), 2);

  // Store last 42 sessions so 40D Cleanliness + 10D Retest + EMA pullback operate cleanly.
  const recentBars = clean.slice(-42).map((c) => ({
    d: String(c.timestamp ?? '').slice(0, 10),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    // compact aliases kept in sync for backward compatibility
    o: c.open,
    h: c.high,
    l: c.low,
    c: c.close,
    v: c.volume
  }));

  return {
    available: true,
    historyDate: String(previous.timestamp ?? '').slice(0, 10),
    previousClose: previous.close,
    previousHigh: previous.high,
    fiveSessionBase: n >= 5 ? clean[n - 5].close : null,
    tenSessionBase: n >= 10 ? clean[n - 10].close : null,
    twentySessionBase: n >= 20 ? clean[n - 20].close : null,
    sixtySessionBase: n >= 60 ? clean[n - 60].close : null,
    sixtyThreeSessionBase: n >= 63 ? clean[n - 63].close : null,
    ema10: round(ema10Arr.at(-1)),
    ema20: round(ema20Arr.at(-1)),
    ema20_10dAgo: ema20Arr.length >= 11 ? round(ema20Arr[ema20Arr.length - 11]) : null,
    ema50: round(ema50Arr.at(-1)),
    ema50_20dAgo: ema50Arr.length >= 21 ? round(ema50Arr[ema50Arr.length - 21]) : null,
    ema200: ema200Arr.length ? round(ema200Arr.at(-1)) : null,
    atr14: round(atr14Arr.at(-1)),
    prevAtr5Over20: atr5 != null && atr20 > 0 ? round(atr5 / atr20, 3) : 1,
    recentCloses: closes.slice(-45),
    priorNineHigh: Math.max(...priorNine.map((c) => c.high)),
    priorTenHigh: Math.max(...priorTen.map((c) => c.high)),
    priorFifteenHigh,
    priorFifteenLow,
    baseRange15Pct,
    priorTwentyHigh: Math.max(...priorTwenty.map((c) => c.high)),
    high252,
    avgDailyRangePct,
    prevFourLow: Math.min(...priorFour.map((c) => c.low)),
    prevFourVolSum: priorFour.reduce((acc, c) => acc + c.volume, 0),
    prevFiveHigh,
    prevFiveLow,
    prevFiveRangePct: prevFiveHigh > 0 ? round(((prevFiveHigh - prevFiveLow) / prevFiveHigh) * 100) : null,
    prevFiveAvgVol: round(prevFiveAvgVol, 0),
    avgVol20: round(avgVol20, 0),
    avgTurnover20: round(avgTurnover20, 0),
    medianVolume: median(priorTwenty.map((c) => c.volume)),
    medianTurnover: median(priorTwenty.map((c) => c.close * c.volume)),
    recentBars
  };
}

function liveCandle(level, quote) {
  const close = finite(quote?.last_price ?? quote?.lastPrice);
  if (close == null) return null;
  const open = finite(quote?.ohlc?.open) ?? level.previousClose;
  const high = Math.max(finite(quote?.ohlc?.high) ?? close, open, close);
  const low = Math.min(finite(quote?.ohlc?.low) ?? close, open, close);
  const volume = finite(quote?.volume ?? quote?.ohlc?.volume) ?? 0;
  const explicitVwap = finite(quote?.average_price ?? quote?.vwap);
  const vwap = explicitVwap ?? (high + low + close) / 3;
  return {
    open,
    high,
    low,
    close,
    volume,
    vwap,
    vwapSource: explicitVwap != null ? 'exchange_vwap' : 'hlc3_proxy',
    last30MinRvol: finite(quote?.last30MinRvol),
    last30MinReturn: finite(quote?.last30MinReturn)
  };
}

export function cashMomentumReturns(level, quote) {
  const close = finite(quote?.last_price ?? quote?.lastPrice);
  if (!level?.available || close == null) return null;
  return {
    daily: percentChange(close, level.previousClose),
    five: percentChange(close, level.fiveSessionBase),
    ten: percentChange(close, level.tenSessionBase),
    twenty: percentChange(close, level.twentySessionBase),
    sixty: percentChange(close, level.sixtySessionBase),
    sixtyThree: percentChange(close, level.sixtyThreeSessionBase),
    aboveEma50: level.ema50 != null ? close > level.ema50 : true
  };
}

function updateEma(prevEma, close, period) {
  if (prevEma == null) return close;
  const k = 2 / (period + 1);
  return close * k + prevEma * (1 - k);
}

/**
 * Pullback Buy (3): EMA20 trend dip & retest.
 * - EMA20 > EMA50, EMA20 > EMA20_10dAgo, and 20D return >= 5%
 * - Lowest low of last 5 sessions (including today) is 3%–8% below 10D high and <= 1.015 * EMA20
 * - 5-day pullback average volume < 20D average volume
 * - Trigger today: Close > Yesterday High AND Close > Open
 * - Stop: pullback low (rejected if > 7% below entry); Half-target at +1.5R, rest trailed < EMA20.
 */
function detectPullbackBuy({ latest, projectedVolume, level, ema20, ema50, twentyDayReturn }) {
  if (!(ema20 != null && ema50 != null && ema20 > ema50)) return null;
  if (!(level.ema20_10dAgo != null && ema20 > level.ema20_10dAgo)) return null;
  if (twentyDayReturn == null || twentyDayReturn < 5.0) return null;

  const avgVol20 = level.avgVol20;
  if (!avgVol20 || level.prevFourLow == null || level.prevFourVolSum == null) return null;

  const hh10 = Math.max(level.priorNineHigh ?? level.priorTenHigh ?? 0, latest.high);
  const ll5 = Math.min(level.prevFourLow, latest.low);
  if (!(hh10 > 0 && ll5 > 0)) return null;

  const pullbackPct = ((hh10 - ll5) / hh10) * 100;
  if (pullbackPct < 3.0 || pullbackPct > 8.0) return null;
  if (!(ll5 <= 1.015 * ema20)) return null;

  const pullbackAvgVol = (level.prevFourVolSum + projectedVolume) / 5;
  if (!(pullbackAvgVol < avgVol20)) return null;

  if (!(latest.close > level.previousHigh && latest.close > latest.open)) return null;

  const riskPct = latest.close > ll5 ? ((latest.close - ll5) / latest.close) * 100 : 99;
  if (riskPct <= 0 || riskPct > MAX_STOP_RISK_PCT) return null;

  return {
    pullbackLow: round(ll5),
    hh10: round(hh10),
    pullbackPct: round(pullbackPct, 2),
    riskPct: round(riskPct, 2),
    volDryRatio: pullbackAvgVol / avgVol20,
    triggerLabel: `Pullback -${round(pullbackPct, 1)}% off 10D high to EMA20 & reclaimed ${round(level.previousHigh)}`
  };
}

/**
 * Computes Section 1 (8-component Cash Signals 100-pt score) + Section 2 penalties & rejections.
 */
function buildStrategyCandidate({
  strategyKey,
  holdingPeriod,
  rsScore,
  volQuality,
  candleQuality,
  chartQuality,
  setupQuality,
  sectorQuality,
  marketQuality,
  structuralSl,
  structuralTarget,
  pivot,
  close,
  atr14,
  rsi14,
  extEma20,
  extraPenalty = 0,
  checks,
  reason,
  metricsExtra = {}
}) {
  const risk = structuralSl != null && close > structuralSl ? (close - structuralSl) : Math.max(atr14 ?? close * 0.02, close * 0.01);
  const riskPct = (risk / close) * 100;
  const sTarget = structuralTarget && structuralTarget > close ? structuralTarget : close + 2 * risk;
  const structuralRR = (sTarget - close) / Math.max(risk, 0.01);
  const chaseDistanceAtr = atr14 && atr14 > 0 ? Math.max(0, close - (pivot ?? close)) / atr14 : 0;

  const entryQuality = 0.60 * clip01((structuralRR - 1) / 2) + 0.40 * clip01(1 - chaseDistanceAtr / 1.5);

  const pen = evaluateCommonPenalties({
    // No fixed RSI ceiling or RSI penalty: Close <= 1.10 * EMA20 governs extension cleanly.
    rsi14: null,
    ext: extEma20,
    riskPct: riskPct > MAX_STOP_RISK_PCT ? riskPct : 0,
    rr: structuralRR
  });
  if (pen.rejected) return null;

  const w = CASH_WEIGHTS[strategyKey];
  const rawScore =
    w.rs * clip01(rsScore)
    + w.vol * clip01(volQuality)
    + w.candle * clip01(candleQuality)
    + w.clean * clip01(chartQuality)
    + w.setup * clip01(setupQuality)
    + w.sector * clip01(sectorQuality)
    + w.entry * clip01(entryQuality)
    + w.market * clip01(marketQuality);

  const totalPenalties = (pen.penalties ?? 0) + extraPenalty;
  const rankScore = round(clamp(rawScore - totalPenalties, 0, 100), 2);
  const classification = classifyCashScore(rankScore);

  return {
    strategyKey,
    signal: CASH_SIGNAL_LABELS[strategyKey],
    holdingPeriod,
    classification,
    confidence: rankScore >= 90 ? 'Elite' : rankScore >= 80 ? 'Higher' : 'Moderate',
    score: checks.length,
    rankScore,
    entryPrice: round(close),
    atr14: round(atr14),
    reason,
    checks,
    breakdown: {
      rs: round(w.rs * clip01(rsScore), 1),
      vol: round(w.vol * clip01(volQuality), 1),
      candle: round(w.candle * clip01(candleQuality), 1),
      clean: round(w.clean * clip01(chartQuality), 1),
      setup: round(w.setup * clip01(setupQuality), 1),
      sector: round(w.sector * clip01(sectorQuality), 1),
      entry: round(w.entry * clip01(entryQuality), 1),
      market: round(w.market * clip01(marketQuality), 1),
      penalties: pen.penalties
    },
    metricsExtra
  };
}

function analyzeFromLevels({
  symbol,
  displayName,
  sector = null,
  businessTheme,
  businessSpecialization,
  instrumentKey,
  level,
  quote,
  benchmarkReturns = null,
  sectorPercentile = 50,
  marketScore = 6,
  sessionFraction = 1,
  earningsExclusionSymbols = null,
  isStale = false
}) {
  const sectorKey = String(sector || businessTheme || 'General').trim();
  const unavailableBase = {
    available: false,
    eligible: false,
    symbol,
    displayName,
    instrumentKey,
    sector: sectorKey,
    businessTheme,
    businessSpecialization,
    confidence: 'Unavailable',
    score: 0,
    rankScore: 0,
    candidates: [],
    metrics: {}
  };

  if (isStale) {
    return { ...unavailableBase, signal: 'Stale signal', reason: 'Stale market quote rejected.' };
  }
  if (!level?.available) {
    return { ...unavailableBase, signal: 'History building', reason: 'A minimum of 60 complete daily candles is required.' };
  }
  const latest = liveCandle(level, quote);
  if (!latest) {
    return { ...unavailableBase, signal: 'Quote unavailable', reason: 'Current market quote unavailable.' };
  }

  const effectiveFraction = Number.isFinite(sessionFraction) && sessionFraction > 0 && sessionFraction < 1
    ? Math.max(sessionFraction, 0.15)
    : 1;
  const projectedVolume = latest.volume / effectiveFraction;
  const closePosition = latest.high > latest.low ? ((latest.close - latest.low) / (latest.high - latest.low)) * 100 : 0;
  const dailyGain = percentChange(latest.close, level.previousClose);
  const fiveDayReturn = percentChange(latest.close, level.fiveSessionBase);
  const tenDayReturn = percentChange(latest.close, level.tenSessionBase);
  const twentyDayReturn = percentChange(latest.close, level.twentySessionBase);
  const sixtyDayReturn = percentChange(latest.close, level.sixtySessionBase);
  const sixtyThreeDayReturn = percentChange(latest.close, level.sixtyThreeSessionBase);

  const avgVol20 = level.avgVol20 ?? level.medianVolume;
  const avgTurnover20 = level.avgTurnover20 ?? level.medianTurnover;
  const relativeVolume = avgVol20 > 0 ? projectedVolume / avgVol20 : null;
  const ema10 = updateEma(level.ema10, latest.close, 10);
  const ema20 = updateEma(level.ema20, latest.close, 20);
  const ema50 = updateEma(level.ema50, latest.close, 50);

  const trToday = Math.max(
    latest.high - latest.low,
    Math.abs(latest.high - level.previousClose),
    Math.abs(latest.low - level.previousClose)
  );
  const atr14 = level.atr14 != null ? (level.atr14 * 13 + trToday) / 14 : trToday;
  const atrPct = latest.close > 0 && atr14 != null ? (atr14 / latest.close) * 100 : null;
  const extEma20 = atr14 > 0 ? (latest.close - ema20) / atr14 : 0;

  const liveCloses = Array.isArray(level.recentCloses) ? [...level.recentCloses, latest.close] : [];
  const rsi14 = liveCloses.length > 15 ? rsiSeries(liveCloses, 14).at(-1) : null;

  const relativeFive = benchmarkReturns?.five == null || fiveDayReturn == null ? fiveDayReturn : fiveDayReturn - benchmarkReturns.five;
  const relativeTwenty = benchmarkReturns?.twenty == null || twentyDayReturn == null ? twentyDayReturn : twentyDayReturn - benchmarkReturns.twenty;
  const relativeSixty = benchmarkReturns?.sixty == null || sixtyDayReturn == null ? sixtyDayReturn : sixtyDayReturn - benchmarkReturns.sixty;
  const relativeSixtyThree = benchmarkReturns?.sixtyThree != null && sixtyThreeDayReturn != null
    ? sixtyThreeDayReturn - benchmarkReturns.sixtyThree
    : null;

  // Compute multi-horizon Cleanliness (pre-breakout on recentBars + live including today's candle)
  const barsForClean = (level.recentBars ?? []).map((b) => ({
    open: b.open ?? b.o,
    high: b.high ?? b.h,
    low: b.low ?? b.l,
    close: b.close ?? b.c,
    volume: b.volume ?? b.v
  }));
  const preCleanObj = computeCompositeCleanliness(barsForClean);
  const liveCleanObj = computeCompositeCleanliness([...barsForClean, { open: latest.open, high: latest.high, low: latest.low, close: latest.close, volume: latest.volume }]);

  const sectorQuality = clamp((sectorPercentile ?? 50) / 100, 0, 1);
  const marketQuality = clamp((marketScore ?? 6) / 10, 0, 1);
  const candleQuality = clip01((closePosition - 50) / 40);

  // Common filters across all 3 strategies
  const priceOk = latest.close >= MIN_STOCK_PRICE;
  const turnoverOk = avgTurnover20 != null && avgTurnover20 >= MIN_AVG_TURNOVER;
  const stage2Ok = level.ema200 != null
    ? (latest.close > ema50 && ema50 > level.ema200)
    : (level.ema50_20dAgo != null ? (latest.close > ema50 && ema50 >= level.ema50_20dAgo) : latest.close > ema50);
  const rs63Ok = relativeSixtyThree != null
    ? relativeSixtyThree >= MIN_RS63_OUTPERFORMANCE
    : (relativeSixty != null ? relativeSixty >= MIN_RS63_OUTPERFORMANCE : ((relativeTwenty ?? 0) >= 5));
  const regimeOk = benchmarkReturns?.aboveEma50 !== false;
  const notExtendedOk = ema20 > 0 && latest.close <= MAX_EMA20_EXT_RATIO * ema20
    && dailyGain != null && dailyGain < MAX_DAILY_GAIN_PCT;
  const notBlockedByResults = !earningsExclusionSymbols?.has?.(symbol);
  const commonOk = priceOk && turnoverOk && stage2Ok && rs63Ok && regimeOk && notExtendedOk && notBlockedByResults;

  const riskFlags = [
    ...(priceOk ? [] : [`Price below ₹${MIN_STOCK_PRICE}`]),
    ...(turnoverOk ? [] : ['20D avg turnover below ₹10 Cr']),
    ...(stage2Ok ? [] : ['Not aligned Close > EMA50 > EMA200']),
    ...(rs63Ok ? [] : [`63D RS below +${MIN_RS63_OUTPERFORMANCE}% vs Nifty`]),
    ...(regimeOk ? [] : ['Nifty below 50DMA — risk-off regime']),
    ...(notExtendedOk ? [] : ['Overextended (>1.10× EMA20 or >=8% day gain)']),
    ...(notBlockedByResults ? [] : ['Upcoming results inside holding period'])
  ];

  const rsLeader = relativeSixtyThree != null
    ? clip01(relativeSixtyThree / 20)
    : (relativeSixty != null ? clip01(relativeSixty / 20) : clip01((relativeTwenty ?? 0) / 10));

  const candidates = [];

  if (commonOk) {
    // 1. Swing: 15-session base breakout (<= 14% base width; stop: LL5 / signal low, max 7% stop distance)
    const swingBaseOk = level.baseRange15Pct != null && level.baseRange15Pct <= 14
      && level.prevFiveAvgVol != null && avgVol20 != null && level.prevFiveAvgVol < avgVol20
      && level.priorFifteenHigh != null && latest.close > level.priorFifteenHigh
      && relativeVolume != null && relativeVolume >= 1.5;

    if (swingBaseOk) {
      const ll5 = level.prevFourLow != null ? Math.min(level.prevFourLow, latest.low) : latest.low;
      const swingStop = Math.min(ll5, latest.low);
      const swingRiskPct = latest.close > swingStop ? ((latest.close - swingStop) / latest.close) * 100 : 99;
      if (swingRiskPct > 0 && swingRiskPct <= MAX_STOP_RISK_PCT) {
        const risk = latest.close - swingStop;
        const coilTightness = clip01(1 - level.baseRange15Pct / 14);
        const swingVolDry = avgVol20 > 0 ? level.prevFiveAvgVol / avgVol20 : 0.85;
        const swingSetup = 0.55 * coilTightness + 0.45 * clip01((1.0 - swingVolDry) / 0.45);
        const swingChartQual = 0.65 * coilTightness + 0.35 * (preCleanObj.score / 100);
        const cand = buildStrategyCandidate({
          strategyKey: 'SWING',
          holdingPeriod: 'Half +2R · Trail EMA10 (10D check / 40D cap)',
          rsScore: 0.65 * rsLeader + 0.35 * clip01((relativeTwenty ?? 0) / 12),
          volQuality: clip01((relativeVolume - 1.2) / 1.3),
          candleQuality,
          chartQuality: swingChartQual,
          setupQuality: swingSetup,
          sectorQuality,
          marketQuality,
          structuralSl: swingStop,
          structuralTarget: latest.close + 2 * risk,
          pivot: level.priorFifteenHigh,
          close: latest.close,
          atr14,
          rsi14,
          extEma20,
          checks: ['15D Base <= 14%', 'Prev 5D Vol < Avg20', 'Close > HH15 & RVOL >= 1.5x', 'Stop <= 7% (LL5/Low)', 'RS63 >= +10% & Close > EMA50 > EMA200'],
          reason: `${round(level.baseRange15Pct, 1)}% 15D base break > ${round(level.priorFifteenHigh)} on ${round(relativeVolume)}x vol`,
          metricsExtra: { breakoutLevel: round(level.priorFifteenHigh), baseRange15Pct: level.baseRange15Pct, stopLoss: round(swingStop), riskPct: round(swingRiskPct, 2) }
        });
        if (cand) candidates.push(cand);
      }
    }

    // 2. BTST: strong thrust close (day gain >= 3%, RVOL >= 1.5x, Close in top 25% of range; HH10 break boosts setup quality)
    const btstOk = dailyGain >= 3.0
      && relativeVolume != null && relativeVolume >= 1.5
      && closePosition >= 75;

    if (btstOk) {
      const btstStop = latest.low;
      const btstRisk = Math.max(latest.close - latest.low, latest.close * 0.015);
      const vwapEdgePct = latest.vwap > 0 ? ((latest.close - latest.vwap) / latest.vwap) * 100 : 0;
      const hh10Break = level.priorTenHigh != null && latest.close > level.priorTenHigh ? 0.15 : 0;
      const btstSetup = latest.last30MinRvol != null && latest.last30MinReturn != null
        ? Math.min(1, 0.45 * clip01((latest.last30MinRvol - 1) / 1.5) + 0.45 * clip01(latest.last30MinReturn / 1.5) + hh10Break)
        : Math.min(1, 0.45 * clip01((relativeVolume - 1.2) / 1.5) + 0.45 * clip01(vwapEdgePct / 1.5) + hh10Break);
      const cand = buildStrategyCandidate({
        strategyKey: 'BTST',
        holdingPeriod: 'Next open OR Swing hold (+10% target / -7% SL)',
        rsScore: 0.60 * rsLeader + 0.40 * clip01((relativeFive ?? 0) / 6),
        volQuality: clip01((relativeVolume - 1.2) / 1.3),
        candleQuality: clip01((closePosition - 60) / 35),
        chartQuality: preCleanObj.score / 100,
        setupQuality: btstSetup,
        sectorQuality,
        marketQuality,
        structuralSl: latest.close - btstRisk,
        structuralTarget: Math.max(latest.close * 1.10, latest.close + 2.5 * btstRisk),
        pivot: level.priorTenHigh ?? latest.open,
        close: latest.close,
        atr14,
        rsi14,
        extEma20,
        checks: ['Gain >= 3% (Strong Thrust)', 'RVOL >= 1.5x', 'Top 25% Close (CLV >= 75%)', 'RS63 >= +10% & Close <= 1.10x EMA20'],
        reason: `Strong close (${Math.round(closePosition)}% range, ${round(relativeVolume)}x vol, +${round(dailyGain, 2)}%)`,
        metricsExtra: { breakoutLevel: round(level.priorTenHigh), vwap: round(latest.vwap), vwapSource: latest.vwapSource, stopLoss: round(btstStop) }
      });
      if (cand) candidates.push(cand);
    }

    // 3. Pullback buy: smooth leader trend dip + retest (3–8% off HH10 to <=1.015*EMA20, light vol, Cleanliness >= 50, reclaim > prevHigh & open)
    const pullSetup = liveCleanObj.score >= MIN_PULLBACK_CLEANLINESS
      ? detectPullbackBuy({ latest, projectedVolume, level, ema20, ema50, twentyDayReturn })
      : null;
    if (pullSetup) {
      const risk = latest.close - pullSetup.pullbackLow;
      const proxScore = ema20 > 0 ? clip01(1 - Math.abs(pullSetup.pullbackLow - ema20) / (0.04 * ema20)) : 0.7;
      const depthScore = clip01(1 - Math.abs(pullSetup.pullbackPct - 5.0) / 4.0);
      const cand = buildStrategyCandidate({
        strategyKey: 'TREND',
        holdingPeriod: 'Half +1.5R · Trail EMA20 (15D time / 30D cap)',
        rsScore: 0.60 * rsLeader + 0.40 * clip01((relativeTwenty ?? 0) / 12),
        volQuality: clip01((1.05 - pullSetup.volDryRatio) / 0.45),
        candleQuality,
        chartQuality: liveCleanObj.score / 100,
        setupQuality: 0.50 * proxScore + 0.50 * depthScore,
        sectorQuality,
        marketQuality,
        structuralSl: pullSetup.pullbackLow,
        structuralTarget: Math.max(pullSetup.hh10, latest.close + 2.2 * risk),
        pivot: level.previousHigh,
        close: latest.close,
        atr14,
        rsi14,
        extEma20,
        checks: ['EMA20 > EMA50 & Rising 10D & Clean >= 50', '5D Low 3–8% off HH10 & <= 1.015× EMA20', 'Pullback Vol < Avg20 & Stop <= 7%', 'Close > PrevHigh & Open & RS63 >= +10%'],
        reason: pullSetup.triggerLabel,
        metricsExtra: { pullbackPct: pullSetup.pullbackPct, breakoutLevel: pullSetup.hh10, stopLoss: pullSetup.pullbackLow, riskPct: pullSetup.riskPct }
      });
      if (cand) candidates.push(cand);
    }
  }

  // Resolve same-stock strategy overlap strictly as: Swing > BTST > Pullback.
  candidates.sort((a, b) => (CASH_STRATEGY_PRIORITY[b.strategyKey] ?? 0) - (CASH_STRATEGY_PRIORITY[a.strategyKey] ?? 0)
    || (b.rankScore ?? 0) - (a.rankScore ?? 0));
  const best = candidates[0] ?? null;

  const baseMetrics = {
    close: round(latest.close),
    dailyChange: round(dailyGain),
    fiveDayReturn: round(fiveDayReturn),
    tenDayReturn: round(tenDayReturn),
    twentyDayReturn: round(twentyDayReturn),
    closePosition: round(closePosition),
    breakoutLevel: best?.metricsExtra?.breakoutLevel ?? round(level.priorTenHigh),
    volumeRatio: round(relativeVolume),
    medianTurnover: round(level.avgTurnover20 ?? level.medianTurnover, 0),
    relativeOutperformance: round(benchmarkReturns?.daily != null && dailyGain != null ? dailyGain - benchmarkReturns.daily : null),
    relativeFive: round(relativeFive),
    relativeTwenty: round(relativeTwenty),
    relativeSixty: round(relativeSixtyThree ?? relativeSixty),
    compression: level.baseRange15Pct ?? level.prevFiveRangePct,
    ema10: round(ema10),
    ema20: round(ema20),
    ema50: round(ema50),
    ema200: level.ema200,
    rsi14: round(rsi14),
    atr14: round(atr14),
    atrPct: round(atrPct, 2),
    stage2: stage2Ok,
    niftyAboveEma50: benchmarkReturns?.aboveEma50 ?? null,
    cleanliness: best?.strategyKey === 'BTST' || best?.strategyKey === 'SWING' ? preCleanObj.score : liveCleanObj.score,
    vwap: round(latest.vwap),
    vwapSource: latest.vwapSource,
    strategyKey: best?.strategyKey ?? null,
    holdingPeriod: best?.holdingPeriod ?? null,
    classification: best?.classification ?? null,
    scoreBreakdown: best?.breakdown ?? null,
    sectorPercentile: round(sectorPercentile, 1),
    resultsCheckRequired: true,
    maxHoldingCalendarDays: 14
  };

  if (!best) {
    return {
      available: true,
      eligible: false,
      symbol,
      displayName,
      instrumentKey,
      sector: sectorKey,
      businessTheme,
      businessSpecialization,
      signal: riskFlags.length ? 'Risk-filtered' : 'No setup',
      confidence: riskFlags.length ? 'Filtered' : 'Wait',
      score: 0,
      rankScore: 0,
      candidates: [],
      reason: riskFlags.length ? riskFlags.join(' · ') : 'No Cash strategy setup complete.',
      riskFlags,
      metrics: baseMetrics
    };
  }

  return {
    available: true,
    eligible: true,
    symbol,
    displayName,
    instrumentKey,
    sector: sectorKey,
    businessTheme,
    businessSpecialization,
    strategyKey: best.strategyKey,
    signal: best.signal,
    classification: best.classification,
    confidence: best.confidence,
    score: best.score,
    rankScore: best.rankScore,
    reason: best.reason,
    reasons: best.checks,
    riskFlags: [],
    candidates: candidates.map((c) => ({ ...c, symbol, displayName, instrumentKey, sector: sectorKey, businessTheme, businessSpecialization, baseMetrics })),
    metrics: baseMetrics
  };
}

/**
 * Selects all non-duplicate stocks scoring >= MIN_CASH_SCORE (65) across the 4 Cash strategies
 * without per-sector or fixed-total portfolio caps (ALLOW_EMPTY_RESULTS = true).
 */
export function selectCashSignalPortfolio(analyses, {
  caps = CASH_STRATEGY_CAPS,
  maxTotal = CASH_MAX_TOTAL_SIGNALS,
  minScore = MIN_CASH_SCORE,
  maxPerSector = MAX_STOCKS_PER_SECTOR,
  themeStats = new Map()
} = {}) {
  const pool = [];
  for (const a of analyses ?? []) {
    if (!a?.eligible || !a?.candidates?.length) continue;
    // Resolve per-symbol overlap upfront: Swing > BTST > Pullback, taking the highest-priority qualifying setup.
    const sortedCands = a.candidates
      .filter((c) => (c.rankScore ?? 0) >= minScore)
      .sort((x, y) => (CASH_STRATEGY_PRIORITY[y.strategyKey] ?? 0) - (CASH_STRATEGY_PRIORITY[x.strategyKey] ?? 0)
        || (y.rankScore ?? 0) - (x.rankScore ?? 0));
    if (sortedCands.length) pool.push({ analysis: a, candidate: sortedCands[0] });
  }
  pool.sort((a, b) => (b.candidate.rankScore ?? 0) - (a.candidate.rankScore ?? 0)
    || (b.analysis.metrics?.medianTurnover ?? 0) - (a.analysis.metrics?.medianTurnover ?? 0));

  const counts = { SWING: 0, BTST: 0, TREND: 0 };
  const sectorCounts = new Map();
  const usedSymbols = new Set();
  const selected = [];

  for (const { analysis, candidate } of pool) {
    if (Number.isFinite(maxTotal) && selected.length >= maxTotal) break;
    if (usedSymbols.has(analysis.symbol)) continue;
    const cap = caps?.[candidate.strategyKey] ?? Infinity;
    if (Number.isFinite(cap) && (counts[candidate.strategyKey] ?? 0) >= cap) continue;

    const sectorKey = String(analysis.sector || analysis.businessTheme || 'General').trim();
    if (Number.isFinite(maxPerSector) && (sectorCounts.get(sectorKey) ?? 0) >= maxPerSector) continue;

    usedSymbols.add(analysis.symbol);
    counts[candidate.strategyKey] = (counts[candidate.strategyKey] ?? 0) + 1;
    sectorCounts.set(sectorKey, (sectorCounts.get(sectorKey) ?? 0) + 1);

    const themeName = String(analysis.businessTheme ?? '').trim() || 'Unclassified';
    const group = themeStats.get(themeName);
    const breadth = group?.total >= 3 ? Number(((group.positive / group.total) * 100).toFixed(1)) : null;

    selected.push({
      ...analysis,
      strategyKey: candidate.strategyKey,
      signal: candidate.signal,
      classification: candidate.classification,
      confidence: candidate.confidence,
      score: candidate.score,
      rankScore: candidate.rankScore,
      reason: `${candidate.reason}${breadth == null ? '' : ` · Theme breadth ${breadth}%`}`,
      metrics: {
        ...analysis.metrics,
        themeBreadth: breadth,
        strategyKey: candidate.strategyKey,
        holdingPeriod: candidate.holdingPeriod,
        classification: candidate.classification,
        scoreBreakdown: candidate.breakdown,
        breakoutLevel: candidate.metricsExtra?.breakoutLevel ?? analysis.metrics?.breakoutLevel
      }
    });
  }

  return selected;
}

export function analyzeCashMomentumSnapshot(input) {
  return analyzeFromLevels(input);
}

export function analyzeCashBtst({ candles, benchmarkReturn = null, benchmarkReturns = null, ...identity }) {
  const clean = cleanCandles(candles);
  if (clean.length < 60) return analyzeFromLevels({ ...identity, level: { available: false }, quote: null, benchmarkReturns });
  const latest = clean.at(-1);
  const level = buildCashMomentumLevels(clean.slice(0, -1), 59);
  const reference = benchmarkReturns ?? (benchmarkReturn == null ? null : { daily: benchmarkReturn });
  return analyzeFromLevels({
    ...identity,
    level,
    quote: { last_price: latest.close, volume: latest.volume, ohlc: { open: latest.open, high: latest.high, low: latest.low } },
    benchmarkReturns: reference
  });
}
