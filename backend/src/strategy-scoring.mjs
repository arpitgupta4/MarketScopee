import {
  atrSeries,
  clamp,
  clip01,
  emaSeries,
  finite,
  mean,
  median,
  returnN,
  round,
  stddev
} from './strategy-indicators.mjs';

/**
 * Assigns cross-sectional percentile rank (0..100) for a Map<symbol, numericValue>.
 */
export function percentileRankMap(valuesByKey) {
  const entries = [...valuesByKey.entries()].filter(([, v]) => Number.isFinite(v));
  const result = new Map();
  if (!entries.length) return result;
  if (entries.length === 1) {
    result.set(entries[0][0], 50);
    return result;
  }
  entries.sort((a, b) => a[1] - b[1]);
  const denom = entries.length - 1;
  for (let i = 0; i < entries.length; i += 1) {
    result.set(entries[i][0], round((i / denom) * 100, 1));
  }
  return result;
}

/**
 * Universal eligibility filter (Section 2). Configurable strict vs flexible mode
 * for smaller caps or newer listings while preserving strict default institutional guardrails.
 */
export function checkUniversalEligibility(candles, {
  minTurnoverRupees = 20_000_000,
  minPrice = 20,
  strictEligibility = false
} = {}) {
  const minSessions = strictEligibility ? 252 : 65;
  const minAvgVol20 = strictEligibility ? 100_000 : Math.max(15_000, Math.round(minTurnoverRupees / 1_000));
  const atrMin = strictEligibility ? 1 : 0.7;
  const atrMax = strictEligibility ? 8 : 11;

  if (!candles || candles.length < minSessions) return { ok: false, reason: `Needs >=${minSessions} sessions` };
  const last = candles.at(-1);
  const prev = candles.at(-2);
  if (!last || !prev || last.close < minPrice) return { ok: false, reason: `Price < ₹${minPrice}` };

  const prevDailyPct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
  if (prevDailyPct > 12) return { ok: false, reason: 'Signal-day gain > 12%' };

  const prev20 = candles.slice(-21, -1);
  const zeroVolCount = prev20.filter((c) => (finite(c.volume) ?? 0) <= 0).length;
  if (zeroVolCount > 0) return { ok: false, reason: 'Zero-volume session in 20D' };

  const medTurnover = median(prev20.map((c) => c.close * (finite(c.volume) ?? 0)));
  if (medTurnover == null || medTurnover < minTurnoverRupees) return { ok: false, reason: 'Turnover below floor' };

  const avgVol20 = mean(prev20.map((c) => finite(c.volume) ?? 0));
  if (avgVol20 == null || avgVol20 < minAvgVol20) return { ok: false, reason: 'Volume below floor' };

  // Consecutive upper-circuit lock detection (2+ consecutive flat O=H=L=C surges >= 4.5%)
  const tail4 = candles.slice(-4);
  let lockedStreak = 0;
  let maxLockedStreak = 0;
  for (let i = 1; i < tail4.length; i += 1) {
    const c = tail4[i];
    const p = tail4[i - 1];
    const flatLock = c.high === c.low && c.open === c.close && c.close > p.close * 1.045;
    lockedStreak = flatLock ? lockedStreak + 1 : 0;
    if (lockedStreak > maxLockedStreak) maxLockedStreak = lockedStreak;
  }
  if (maxLockedStreak >= 2) return { ok: false, reason: 'Consecutive upper circuits' };

  const atr14 = atrSeries(candles, 14).at(-1);
  const atrPct = atr14 != null && last.close > 0 ? (atr14 / last.close) * 100 : null;
  if (atrPct == null || atrPct < atrMin || atrPct > atrMax) return { ok: false, reason: `ATR% outside ${atrMin}-${atrMax}%` };

  return { ok: true, medTurnover, avgVol20, atr14, atrPct };
}

function dailyPctReturns(closes) {
  const out = [];
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i - 1] > 0) out.push(((closes[i] - closes[i - 1]) / closes[i - 1]) * 100);
  }
  return out;
}

/**
 * Computes broad-market regime, sector rotation rankings, and cross-sectional momentum percentiles.
 */
export function computeUniverseContext({ instruments = [], candlesByKey = new Map(), benchmarkCandles = [] }) {
  const benchCloses = benchmarkCandles.map((c) => c.close).filter(Number.isFinite);
  const bClose = benchCloses.at(-1) ?? null;
  const bEma20 = emaSeries(benchCloses, 20).at(-1);
  const bEma50 = emaSeries(benchCloses, 50).at(-1);
  const bEma200 = emaSeries(benchCloses, 200).at(-1);

  const benchReturns = {
    r5: returnN(benchCloses, 5),
    r20: returnN(benchCloses, 20),
    r40: returnN(benchCloses, 40),
    r60: returnN(benchCloses, 60),
    r120: returnN(benchCloses, 120)
  };

  let eligibleCount = 0;
  let aboveEma50Count = 0;
  const rs20Map = new Map();
  const rs60Map = new Map();
  const m6Raw = new Map();
  const m12Raw = new Map();
  const sectorBuckets = new Map();
  const stockIndicatorsByKey = new Map();

  for (const inst of instruments) {
    const key = inst.instrument_key ?? inst.instrumentKey;
    const series = candlesByKey.get(key);
    if (!key || !series || series.length < 65) continue;
    const closes = series.map((c) => c.close);
    const close = closes.at(-1);
    const e50Arr = emaSeries(closes, 50);
    const e50 = e50Arr.at(-1);
    const e50Prev10 = e50Arr.length >= 11 ? e50Arr.at(-11) : null;
    const closePrev10 = closes.length >= 11 ? closes.at(-11) : null;

    eligibleCount += 1;
    const isAbove50 = e50 != null && close > e50;
    const wasAbove50 = e50Prev10 != null && closePrev10 != null && closePrev10 > e50Prev10;
    if (isAbove50) aboveEma50Count += 1;

    const r5 = returnN(closes, 5);
    const r20 = returnN(closes, 20);
    const r60 = returnN(closes, 60);
    const r126 = closes.length > 126 ? returnN(closes, 126) : returnN(closes, Math.min(60, closes.length - 1));
    const r252 = closes.length > 252 ? returnN(closes, 252) : r126;

    const rs20 = r20 != null && benchReturns.r20 != null ? r20 - benchReturns.r20 : r20;
    const rs60 = r60 != null && benchReturns.r60 != null ? r60 - benchReturns.r60 : r60;
    if (rs20 != null) rs20Map.set(inst.symbol, rs20);
    if (rs60 != null) rs60Map.set(inst.symbol, rs60);

    const rets6 = dailyPctReturns(closes.slice(-Math.min(127, closes.length)));
    const rets12 = dailyPctReturns(closes.slice(-Math.min(253, closes.length)));
    const sig6 = stddev(rets6);
    const sig12 = stddev(rets12);
    if (r126 != null && sig6 && sig6 > 0) m6Raw.set(inst.symbol, r126 / (sig6 * Math.sqrt(252)));
    if (r252 != null && sig12 && sig12 > 0) m12Raw.set(inst.symbol, r252 / (sig12 * Math.sqrt(252)));

    const sector = String(inst.sector || inst.business_theme || inst.businessTheme || 'General').trim();
    if (!sectorBuckets.has(sector)) {
      sectorBuckets.set(sector, { r5: [], r20: [], r60: [], total: 0, above50: 0, above50_10d: 0 });
    }
    const sb = sectorBuckets.get(sector);
    sb.total += 1;
    if (isAbove50) sb.above50 += 1;
    if (wasAbove50) sb.above50_10d += 1;
    if (r5 != null) sb.r5.push(r5);
    if (r20 != null) sb.r20.push(r20);
    if (r60 != null) sb.r60.push(r60);

    stockIndicatorsByKey.set(key, { r5, r20, r60, rs20, rs60, sector });
  }

  // Compute volatility-adjusted momentum Z-scores across universe
  const m6Mean = mean([...m6Raw.values()]) ?? 0;
  const m6Sd = stddev([...m6Raw.values()]) || 1;
  const m12Mean = mean([...m12Raw.values()]) ?? 0;
  const m12Sd = stddev([...m12Raw.values()]) || 1;
  const momComposite = new Map();
  for (const inst of instruments) {
    const z6 = m6Raw.has(inst.symbol) ? (m6Raw.get(inst.symbol) - m6Mean) / m6Sd : 0;
    const z12 = m12Raw.has(inst.symbol) ? (m12Raw.get(inst.symbol) - m12Mean) / m12Sd : z6;
    if (m6Raw.has(inst.symbol) || m12Raw.has(inst.symbol)) momComposite.set(inst.symbol, 0.5 * z6 + 0.5 * z12);
  }

  const rs20Pct = percentileRankMap(rs20Map);
  const rs60Pct = percentileRankMap(rs60Map);
  const momPct = percentileRankMap(momComposite);

  // Compute Sector scores & percentiles
  const sectorRawScore = new Map();
  const sectorStats = new Map();
  for (const [sector, b] of sectorBuckets.entries()) {
    const ret5 = mean(b.r5) ?? 0;
    const ret20 = mean(b.r20) ?? 0;
    const ret60 = mean(b.r60) ?? 0;
    const sRs5 = benchReturns.r5 != null ? ret5 - benchReturns.r5 : ret5;
    const sRs20 = benchReturns.r20 != null ? ret20 - benchReturns.r20 : ret20;
    const sRs60 = benchReturns.r60 != null ? ret60 - benchReturns.r60 : ret60;
    const score = 0.20 * sRs5 + 0.35 * sRs20 + 0.45 * sRs60;
    const breadth50 = b.total > 0 ? (b.above50 / b.total) * 100 : 0;
    const breadth50_10d = b.total > 0 ? (b.above50_10d / b.total) * 100 : 0;
    sectorRawScore.set(sector, score);
    sectorStats.set(sector, {
      sector,
      stockCount: b.total,
      rs5: round(sRs5),
      rs20: round(sRs20),
      rs60: round(sRs60),
      score: round(score),
      breadth50: round(breadth50, 1),
      breadth50_10d: round(breadth50_10d, 1),
      ret20: round(ret20)
    });
  }
  const sectorRankPct = percentileRankMap(sectorRawScore);
  for (const [sector, info] of sectorStats.entries()) {
    info.percentile = sectorRankPct.get(sector) ?? 50;
  }

  const marketBreadth50 = eligibleCount > 0 ? round((aboveEma50Count / eligibleCount) * 100, 1) : 50;
  const marketChecks = {
    aboveEma20: bClose != null && bEma20 != null && bClose > bEma20,
    aboveEma50: bClose != null && bEma50 != null && bClose > bEma50,
    aboveEma200: bClose != null && bEma200 != null && bClose > bEma200,
    ema20Above50: bEma20 != null && bEma50 != null && bEma20 > bEma50,
    breadthOk: marketBreadth50 >= 55
  };
  const marketScore = (marketChecks.aboveEma20 ? 2 : 0)
    + (marketChecks.aboveEma50 ? 2 : 0)
    + (marketChecks.aboveEma200 ? 2 : 0)
    + (marketChecks.ema20Above50 ? 2 : 0)
    + (marketChecks.breadthOk ? 2 : 0);

  return {
    benchmarkCloses: benchCloses,
    benchReturns,
    marketBreadth50,
    marketChecks,
    marketScore,
    rs20Pct,
    rs60Pct,
    momPct,
    sectorStats,
    stockIndicatorsByKey
  };
}

export function classifyScore(score) {
  if (score >= 90) return 'ELITE';
  if (score >= 80) return 'HIGH_CONVICTION';
  if (score >= 75) return 'TRADE_READY';
  if (score >= 65) return 'WATCHLIST';
  if (score >= 55) return 'RADAR';
  return 'REJECTED';
}

const PATTERN_SMOOTHNESS_CATEGORIES = new Set([
  'Pre-breakout',
  'Volatility expansion',
  'Reversal',
  'Breakout'
]);

/**
 * Shared penalty & hard-reject check (Section 2 Additional penalties for both sections).
 */
export function evaluateCommonPenalties({ rsi14, ext, riskPct, rr, upcomingEarnings = false, isStale = false }) {
  if (upcomingEarnings) return { rejected: true, reason: 'Upcoming earnings during holding period', penalties: 0 };
  if (isStale) return { rejected: true, reason: 'Stale signal', penalties: 0 };
  if (rr != null && round(rr, 3) < 1.5) return { rejected: true, reason: 'Structural R:R < 1.5', penalties: 0 };

  let penalties = 0;
  // Single non-duplicate RSI penalty (-10 if >85, else -5 if >80)
  if (rsi14 != null && rsi14 > 85) penalties += 10;
  else if (rsi14 != null && rsi14 > 80) penalties += 5;
  if (ext != null && ext > 2.8) penalties += 5;
  if (riskPct != null && riskPct > 5) penalties += 5;

  return { rejected: false, reason: null, penalties };
}

/**
 * Computes Section 2 (Revised Strategies 100-pt Score: 15+15+20+10+10+10+5+15 = 100),
 * Section 5 (Risk & Targets), and Section 3 Tiers + Stage.
 */
export function scoreAndClassifyCandidate({ match, snap, ctx }) {
  const { symbol, sectorKey } = snap;
  const pRs20 = ctx.rs20Pct.get(symbol) ?? 50;
  const pRs60 = ctx.rs60Pct.get(symbol) ?? 50;
  const pMom = ctx.momPct.get(symbol) ?? 50;

  // A. Relative strength — 15 points
  const scoreRS = 0.0375 * pRs20 + 0.0525 * pRs60 + 0.06 * pMom;

  // B. Volume quality — 15 points
  const isPreBreakout = match.volumeMode === 'pre_breakout' || match.stage === 'FORMING' || match.stage === 'DEVELOPING' || match.stage === 'BREAKOUT_READY';
  const rvol = snap.rvol ?? 1;
  const clv = snap.clv ?? 50;
  const vdu = snap.vdu ?? 1;
  const atrRatio = snap.atr5Over20 ?? 1;
  const scoreV = isPreBreakout
    ? 10 * clip01((1 - vdu) / 0.5) + 5 * clip01((1 - atrRatio) / 0.4)
    : 10 * clip01((rvol - 1) / 1.5) + 5 * clip01((clv - 50) / 40);

  // C. Pattern quality — 20 points
  const patternNorm = Number.isFinite(match.patternQuality) ? clamp(match.patternQuality, 0, 1) : clamp((match.checksPassRatio ?? 0.8), 0, 1);
  const scoreP = 20 * patternNorm;

  // D. Trend strength — 10 points (2 pts per condition for continuation, recovery-scaled for reversals)
  const isReversal = match.category === 'Reversal' || match.category === 'Bottoms & Reversals';
  const scoreT = isReversal
    ? (snap.close > (snap.ema20 ?? Infinity) ? 3 : 0)
      + (snap.clv >= 65 ? 3 : 1)
      + ((snap.ema20 ?? 0) >= (snap.ema50 ?? Infinity) * 0.985 ? 2 : 0)
      + (snap.close >= (snap.ema200 ?? 0) * 0.95 ? 2 : 0)
    : (snap.close > (snap.ema20 ?? Infinity) ? 2 : 0)
      + ((snap.ema20 ?? 0) > (snap.ema50 ?? Infinity) ? 2 : 0)
      + ((snap.ema50 ?? 0) > (snap.ema200 ?? Infinity) ? 2 : 0)
      + ((snap.ema20 ?? 0) > (snap.ema20_10d ?? Infinity) ? 2 : 0)
      + ((snap.ema200 ?? 0) > (snap.ema200_20d ?? Infinity) ? 2 : 0);

  // E. Chart cleanliness — 10 points (pattern-specific smoothness for consolidations & reversals)
  const usesPatternSmoothness = PATTERN_SMOOTHNESS_CATEGORIES.has(match.category);
  const rawClean = clamp((match.cleanliness ?? snap.cleanliness ?? 50) / 100, 0, 1);
  const scoreClean = usesPatternSmoothness ? 10 * (0.6 * patternNorm + 0.4 * rawClean) : 10 * rawClean;

  // F. Sector strength — 10 points
  const sInfo = ctx.sectorStats.get(sectorKey);
  const sectorPct = sInfo?.percentile ?? 50;
  const sectorBreadth = sInfo?.breadth50 ?? 50;
  const scoreS = 0.06 * sectorPct + 0.04 * sectorBreadth;

  // G. Market regime — 5 points
  const scoreM = 0.5 * (ctx.marketScore ?? 0);

  // Section 5 Risk geometry
  const entry = snap.close;
  const rawSl = match.stopLoss;
  const stopLoss = rawSl != null && rawSl < entry ? rawSl : entry - Math.max(snap.atr14 ?? entry * 0.025, entry * 0.015);
  const risk = Math.max(entry - stopLoss, entry * 0.005);
  const riskPct = (risk / entry) * 100;
  const riskInAtr = snap.atr14 && snap.atr14 > 0 ? risk / snap.atr14 : 1;

  const target1 = entry + 1.5 * risk;
  const target2 = entry + 2.5 * risk;
  const target3 = entry + 4.0 * risk;
  const structuralTarget = match.structuralTarget && match.structuralTarget > entry ? match.structuralTarget : target2;
  const rr = (structuralTarget - entry) / risk;

  const pivot = match.pivot ?? entry;
  const chaseDistance = snap.atr14 && snap.atr14 > 0 ? Math.max(0, entry - pivot) / snap.atr14 : 0;

  // H. Entry quality — 15 points
  const scoreE = 9 * clip01((rr - 1) / 2) + 6 * clip01(1 - chaseDistance / 1.5);

  const penCheck = evaluateCommonPenalties({
    rsi14: snap.rsi14,
    ext: snap.ext,
    riskPct,
    rr,
    upcomingEarnings: Boolean(match.upcomingEarnings),
    isStale: Boolean(match.isStale)
  });
  const totalScore = penCheck.rejected
    ? 0
    : Math.round(clamp(scoreRS + scoreV + scoreP + scoreT + scoreClean + scoreS + scoreM + scoreE - penCheck.penalties, 0, 100));
  const classification = penCheck.rejected ? 'REJECTED' : classifyScore(totalScore);

  return {
    totalScore,
    classification,
    rejectReason: penCheck.reason,
    stage: match.stage ?? 'BREAKOUT_CONFIRMED',
    scoreBreakdown: {
      rs: round(scoreRS, 1),
      volume: round(scoreV, 1),
      pattern: round(scoreP, 1),
      trend: round(scoreT, 1),
      cleanliness: round(scoreClean, 1),
      sector: round(scoreS, 1),
      market: round(scoreM, 1),
      entry: round(scoreE, 1),
      penalties: penCheck.penalties
    },
    levels: {
      entry: round(entry),
      stopLoss: round(stopLoss),
      target1: round(target1),
      target2: round(target2),
      target3: round(target3),
      structuralTarget: round(structuralTarget),
      chandelierStop: round(snap.chandelierStop),
      riskPct: round(riskPct),
      riskInAtr: round(riskInAtr),
      rr: round(rr)
    },
    sectorContext: sInfo ?? null,
    percentiles: {
      rs20: pRs20,
      rs60: pRs60,
      momentum: pMom,
      sector: sectorPct
    }
  };
}
