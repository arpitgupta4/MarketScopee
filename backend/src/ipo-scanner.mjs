/**
 * Recent & Future IPO Scanner (2025, 2026, 2027+ dynamically detected).
 * Designed specifically for newly listed & maturing equities (from 12 sessions upward)
 * without requiring 65-252 day moving averages before detecting institutional IPO setups.
 */
import {
  atrSeries,
  clamp,
  clip01,
  computeChartCleanliness,
  computeCompositeCleanliness,
  emaSeries,
  finite,
  mean,
  median,
  priorWindowExtremes,
  returnN,
  round
} from './strategy-indicators.mjs';
import { classifyScore, evaluateCommonPenalties, percentileRankMap } from './strategy-scoring.mjs';

export const IPO_STRATEGY_CATALOG = [
  { key: 'IPO_DAY1_RANGE', label: 'Near Day-1 High (±20%)', category: 'IPO Day-1 Range', tier: 'IPO' },
  { key: 'IPO_ATH_BREAKOUT', label: 'IPO High Breakout', category: 'IPO Breakout', tier: 'IPO' },
  { key: 'IPO_BASE_BREAKOUT', label: 'IPO Base Breakout', category: 'IPO Breakout', tier: 'IPO' },
  { key: 'IPO_TIGHT_COIL', label: 'IPO Tight Coil', category: 'IPO Pre-breakout', tier: 'IPO' },
  { key: 'IPO_PULLBACK', label: 'Post-IPO Pullback', category: 'IPO Continuation', tier: 'IPO' }
];

const IPO_MIN_SESSIONS = 5;
const IPO_ANCHOR_BUFFER_DAYS = 7;

function addIsoDays(isoDate, days) {
  const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Resolves the historical archive baseline date so established pre-backfill equities
 * are cleanly separated from genuine post-anchor listings (2025, 2026, 2027+).
 */
export function resolveArchiveAnchorDate(candlesByKey = new Map(), explicitStartDate = null) {
  const explicit = String(explicitStartDate ?? '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicit)) return explicit;

  const firstDates = [];
  for (const [key, series] of candlesByKey.entries()) {
    if (!String(key).startsWith('NSE_EQ|') || !Array.isArray(series) || !series.length) continue;
    const d = String(series[0]?.timestamp ?? '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) firstDates.push(d);
  }
  if (!firstDates.length) {
    for (const series of candlesByKey.values()) {
      const d = String(series?.[0]?.timestamp ?? '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) firstDates.push(d);
    }
  }
  if (!firstDates.length) return '2025-01-01';
  firstDates.sort();
  return firstDates[0];
}

function cleanSeries(candles) {
  return (candles ?? [])
    .filter((c) => finite(c?.open) > 0 && finite(c?.high) > 0 && finite(c?.low) > 0 && finite(c?.close) > 0)
    .map((c) => ({
      timestamp: String(c.timestamp ?? '').slice(0, 10),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: finite(c.volume) ?? 0
    }));
}

/**
 * Determines whether an instrument is a recent/future IPO listing relative to archive anchor
 * or explicit `listingDate` metadata.
 */
export function classifyIpoListing(instrument, cleanCandles, { anchorDate = '2025-01-01', cutoffDate = null } = {}) {
  if (!cleanCandles || cleanCandles.length < IPO_MIN_SESSIONS) return null;
  const resolvedCutoff = cutoffDate ?? addIsoDays(anchorDate, IPO_ANCHOR_BUFFER_DAYS) ?? '2025-01-08';
  const explicitListing = String(instrument?.listing_date ?? instrument?.listingDate ?? '').trim().slice(0, 10);
  const firstCandleDate = cleanCandles[0].timestamp;
  const listingDate = /^\d{4}-\d{2}-\d{2}$/.test(explicitListing) ? explicitListing : firstCandleDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(listingDate)) return null;
  if (listingDate <= resolvedCutoff) return null;
  return {
    listingDate,
    ipoYear: listingDate.slice(0, 4),
    listedSessions: cleanCandles.length
  };
}

function checkIpoEligibility(clean, { minTurnoverRupees = 20_000_000, minPrice = 20 } = {}) {
  const n = clean.length;
  if (n < IPO_MIN_SESSIONS) return { ok: false, reason: `Needs >=${IPO_MIN_SESSIONS} IPO sessions` };
  const last = clean[n - 1];
  const prev = clean[n - 2];
  if (!last || !prev || last.close < minPrice) return { ok: false, reason: `Price < ₹${minPrice}` };

  const dayPct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
  if (dayPct > 12) return { ok: false, reason: 'Signal-day gain > 12%' };

  const lookWin = clean.slice(Math.max(0, n - 21), -1);
  if (lookWin.some((c) => c.volume <= 0)) return { ok: false, reason: 'Zero-volume session' };

  const medTurnover = median(lookWin.map((c) => c.close * c.volume));
  if (medTurnover == null || medTurnover < minTurnoverRupees) return { ok: false, reason: 'Turnover below floor' };

  const avgVolBase = mean(lookWin.map((c) => c.volume));
  if (!avgVolBase || avgVolBase <= 0) return { ok: false, reason: 'Zero baseline volume' };

  // Reject consecutive flat upper-circuit locks
  const tail4 = clean.slice(-Math.min(4, n));
  let streak = 0;
  for (let i = 1; i < tail4.length; i += 1) {
    const c = tail4[i];
    const p = tail4[i - 1];
    const locked = c.high === c.low && c.open === c.close && c.close > p.close * 1.045;
    streak = locked ? streak + 1 : 0;
    if (streak >= 2) return { ok: false, reason: 'Consecutive upper circuits' };
  }

  const atrPeriod = Math.min(14, Math.max(5, n - 2));
  const atr = atrSeries(clean, atrPeriod).at(-1);
  const atrPct = atr != null && last.close > 0 ? (atr / last.close) * 100 : null;
  if (atrPct == null || atrPct < 0.6 || atrPct > 12.5) return { ok: false, reason: 'ATR% out of IPO bounds' };

  return { ok: true, medTurnover, avgVolBase, atr, atrPct };
}

function scoreIpoCandidate({
  listingInfo,
  ind,
  match,
  momPct = 50,
  sectorPct = 50
}) {
  const { close, rvol, clv, vdu, cleanScore, ema10, ema20, ema50, atr14, distFromIpoHighPct, retSinceIpoPct } = ind;
  const entry = close;
  const sl = match.stopLoss != null && match.stopLoss < entry ? match.stopLoss : entry * 0.94;
  const risk = Math.max(entry - sl, entry * 0.005);
  const riskPct = (risk / entry) * 100;
  const sTarget = match.structuralTarget && match.structuralTarget > entry ? match.structuralTarget : entry + 2.5 * risk;
  const rr = (sTarget - entry) / risk;
  const pivot = match.pivot ?? entry;
  const chaseAtr = atr14 > 0 ? Math.max(0, entry - pivot) / atr14 : 0;
  const ext = ema20 && atr14 > 0 ? (entry - ema20) / atr14 : 0;

  const penCheck = evaluateCommonPenalties({ rsi14: null, ext, riskPct, rr });
  if (penCheck.rejected) return null;

  // 100-pt IPO Quant Model: Momentum/Leadership(20) + Volume(20) + IPO Structure(25) + Trend(15) + Clean(10) + Entry(10)
  const leadershipScore = 0.12 * momPct + 0.08 * clip01(((retSinceIpoPct ?? 0) + 5) / 45) * 100;
  const volScore = match.volumeMode === 'pre_breakout'
    ? 12 * clip01((1 - (vdu ?? 1)) / 0.45) + 8 * clip01((clv - 45) / 45)
    : 13 * clip01(((rvol ?? 1) - 1) / 1.5) + 7 * clip01((clv - 50) / 45);
  const proximityScore = 10 * clip01(1 - (distFromIpoHighPct ?? 15) / 20);
  const patternScore = 15 * clamp(match.patternQuality ?? 0.75, 0, 1);
  const trendScore =
    (close > (ema10 ?? Infinity) ? 5 : 0)
    + (ema20 != null && close > ema20 ? 5 : (close > (ema10 ?? Infinity) ? 3 : 0))
    + (ema50 != null ? (close > ema50 ? 5 : 0) : (ema10 != null && ema20 != null && ema10 >= ema20 ? 4 : 2));
  const cleanPts = 10 * clip01((cleanScore ?? 50) / 100);
  const entryPts = 6 * clip01((rr - 1) / 2) + 4 * clip01(1 - chaseAtr / 1.5);
  const sectorBonus = 0.04 * (sectorPct - 50); // subtle ±2pt sector tilt

  const raw = leadershipScore + volScore + proximityScore + patternScore + trendScore + cleanPts + entryPts + sectorBonus - penCheck.penalties;
  const totalScore = Math.round(clamp(raw, 0, 100));
  const classification = classifyScore(totalScore);
  if (classification === 'REJECTED') return null;

  return {
    totalScore,
    classification,
    stage: match.stage,
    levels: {
      entry: round(entry),
      stopLoss: round(sl),
      target1: round(entry + 1.5 * risk),
      target2: round(entry + 2.5 * risk),
      target3: round(entry + 4.0 * risk),
      structuralTarget: round(sTarget),
      riskPct: round(riskPct),
      rr: round(rr)
    },
    scoreBreakdown: {
      leadership: round(leadershipScore, 1),
      volume: round(volScore, 1),
      structure: round(proximityScore + patternScore, 1),
      trend: round(trendScore, 1),
      cleanliness: round(cleanPts, 1),
      entry: round(entryPts, 1),
      penalties: penCheck.penalties
    },
    listingInfo
  };
}

/**
 * Evaluates a single IPO stock across all 4 IPO strategies.
 */
export function evaluateIpoSetups(instrument, candles, {
  anchorDate = '2025-01-01',
  cutoffDate = null,
  minTurnoverRupees = 20_000_000,
  momPct = 50,
  sectorPct = 50
} = {}) {
  const clean = cleanSeries(candles);
  const listingInfo = classifyIpoListing(instrument, clean, { anchorDate, cutoffDate });
  if (!listingInfo) return { matches: [], listingInfo: null };

  const elig = checkIpoEligibility(clean, { minTurnoverRupees, minPrice: 20 });
  if (!elig.ok) return { matches: [], listingInfo, ineligibleReason: elig.reason };

  const n = clean.length;
  const last = clean[n - 1];
  const prev = clean[n - 2];
  const closes = clean.map((c) => c.close);
  const vols = clean.map((c) => c.volume);

  const ema10Period = Math.min(10, Math.max(5, Math.floor(n * 0.5)));
  const ema10Arr = emaSeries(closes, ema10Period);
  const ema20Arr = n >= 20 ? emaSeries(closes, 20) : [];
  const ema50Arr = n >= 50 ? emaSeries(closes, 50) : [];
  const ema10 = ema10Arr.at(-1);
  const ema20 = ema20Arr.at(-1) ?? null;
  const ema50 = ema50Arr.at(-1) ?? null;

  const rvol = elig.avgVolBase > 0 ? last.volume / elig.avgVolBase : 1;
  const avgVol5Prior = mean(vols.slice(-6, -1));
  const vdu = avgVol5Prior != null && elig.avgVolBase > 0 ? avgVol5Prior / elig.avgVolBase : 1;

  const range = Math.max(last.high - last.low, 0.0001);
  const clv = ((last.close - last.low) / range) * 100;
  const isGreen = last.close > last.open;
  const r1 = returnN(closes, 1);
  const r20 = n > 20 ? returnN(closes, 20) : returnN(closes, Math.min(10, n - 1));
  const firstClose = clean[0].close;
  const retSinceIpoPct = firstClose > 0 ? ((last.close - firstClose) / firstClose) * 100 : 0;

  const priorIpoHigh = Math.max(...clean.slice(0, -1).map((c) => c.high));
  const ipoHigh = Math.max(priorIpoHigh, last.high);
  const ipoLow = Math.min(...clean.map((c) => c.low));
  const distFromIpoHighPct = ipoHigh > 0 ? ((ipoHigh - last.close) / ipoHigh) * 100 : 0;

  const day1High = clean[0].high;
  const diffFromDay1HighPct = day1High > 0 ? ((last.close - day1High) / day1High) * 100 : null;
  const absDay1DistPct = diffFromDay1HighPct != null ? Math.abs(diffFromDay1HighPct) : null;

  const cleanObj = n >= 20
    ? computeCompositeCleanliness(clean)
    : { score: computeChartCleanliness(clean, Math.min(12, n)).score };
  const preBreakClean = n >= 22
    ? computeCompositeCleanliness(clean.slice(0, -1)).score
    : cleanObj.score;

  const sectorKey = String(instrument.sector || instrument.business_theme || instrument.businessTheme || 'General').trim();
  const indPayload = {
    close: round(last.close),
    open: round(last.open),
    high: round(last.high),
    low: round(last.low),
    date: last.timestamp,
    dailyPct: round(r1),
    ret20d: round(r20),
    retSinceIpoPct: round(retSinceIpoPct, 1),
    ipoHigh: round(ipoHigh),
    ipoLow: round(ipoLow),
    day1High: round(day1High),
    diffFromDay1HighPct: round(diffFromDay1HighPct, 1),
    absDay1DistPct: round(absDay1DistPct, 1),
    distFromIpoHighPct: round(distFromIpoHighPct, 1),
    ema10: round(ema10),
    ema20: round(ema20),
    ema50: round(ema50),
    atr14: round(elig.atr),
    atrPct: round(elig.atrPct),
    volRatio: round(rvol),
    vdu: round(vdu),
    clv: round(clv, 1),
    cleanliness: cleanObj.score,
    turnoverCr: round(elig.medTurnover / 10_000_000),
    sector: sectorKey,
    listingDate: listingInfo.listingDate,
    ipoYear: listingInfo.ipoYear,
    listedSessions: listingInfo.listedSessions
  };

  const matches = [];
  const emit = ({
    strategyKey,
    strategy,
    category,
    stage,
    volumeMode,
    pivot,
    stopLoss,
    structuralTarget,
    patternQuality,
    patternLabel,
    checks,
    note,
    cleanOverride = null,
    scoreOverride = null
  }) => {
    const useClean = cleanOverride ?? (volumeMode === 'breakout' ? preBreakClean : cleanObj.score);
    let scored = scoreOverride;
    if (!scored) {
      scored = scoreIpoCandidate({
        listingInfo,
        ind: {
          close: last.close,
          rvol,
          clv,
          vdu,
          cleanScore: useClean,
          ema10,
          ema20,
          ema50,
          atr14: elig.atr,
          distFromIpoHighPct,
          retSinceIpoPct
        },
        match: { stage, volumeMode, pivot, stopLoss, structuralTarget, patternQuality },
        momPct,
        sectorPct
      });
    }
    if (!scored) return;
    matches.push({
      symbol: instrument.symbol,
      displayName: instrument.display_name ?? instrument.displayName ?? instrument.symbol,
      instrumentKey: instrument.instrument_key ?? instrument.instrumentKey,
      exchangeToken: instrument.exchange_token ?? instrument.exchangeToken ?? null,
      sector: sectorKey,
      businessTheme: instrument.business_theme ?? instrument.businessTheme ?? '',
      businessSpecialization: instrument.business_specialization ?? instrument.businessSpecialization ?? '',
      strategyKey,
      strategy,
      category,
      isIpo: true,
      ipoYear: listingInfo.ipoYear,
      listingDate: listingInfo.listingDate,
      listedSessions: listingInfo.listedSessions,
      side: 'BUY',
      stage: scored.stage,
      classification: scored.classification,
      quantScore: scored.totalScore,
      score: Math.max(1, Math.min(5, Math.round(scored.totalScore / 20))),
      rankScore: scored.totalScore,
      scoreBreakdown: scored.scoreBreakdown,
      pattern: patternLabel,
      note,
      checks,
      levels: scored.levels,
      indicators: { ...indPayload, cleanliness: useClean }
    });
  };

  // 0. Near 1st-Day Candle High (±20% range): surfaces all eligible IPOs within 20% of listing-day high
  if (absDay1DistPct != null && absDay1DistPct <= 20) {
    const proxBonus = 18 * clip01(1 - absDay1DistPct / 20);
    const maBonus = (last.close >= day1High ? 3 : 0) + (ema10 != null && last.close > ema10 ? 3 : 0) + (ema20 == null || last.close > ema20 ? 3 : 0);
    const qualBonus = 3 * (cleanObj.score / 100) + 3 * clip01(momPct / 100);
    const rangeScore = Math.round(clamp(65 + proxBonus + maBonus + qualBonus, 65, 97));
    const entry = last.close;
    const sl = Math.max(clean[0].low, ema20 ? Math.min(ema20, entry * 0.93) : entry * 0.92, entry * 0.88);
    const risk = Math.max(entry - sl, entry * 0.02);
    const stageLabel = last.close >= day1High ? 'ABOVE_DAY1_HIGH' : absDay1DistPct <= 5 ? 'AT_DAY1_HIGH' : 'NEAR_DAY1_HIGH';
    emit({
      strategyKey: 'IPO_DAY1_RANGE',
      strategy: 'Near Day-1 High (±20%)',
      category: 'IPO Day-1 Range',
      stage: stageLabel,
      volumeMode: 'pre_breakout',
      pivot: day1High,
      patternLabel: `Day-1 High ${diffFromDay1HighPct >= 0 ? `+${round(diffFromDay1HighPct, 1)}%` : `${round(diffFromDay1HighPct, 1)}%`}`,
      checks: [
        { pass: true, label: `Day-1 High ₹${round(day1High)} (${diffFromDay1HighPct >= 0 ? '+' : ''}${round(diffFromDay1HighPct, 1)}%)` },
        { pass: true, label: `Listed ${listingInfo.listingDate} (${n} sessions)` }
      ],
      note: `Trading within ±20% (${diffFromDay1HighPct >= 0 ? '+' : ''}${round(diffFromDay1HighPct, 1)}%) of 1st-day candle high ₹${round(day1High)}.`,
      cleanOverride: cleanObj.score,
      scoreOverride: {
        totalScore: rangeScore,
        classification: classifyScore(rangeScore),
        stage: stageLabel,
        levels: {
          entry: round(entry),
          stopLoss: round(sl),
          target1: round(entry + 1.5 * risk),
          target2: round(entry + 2.5 * risk),
          target3: round(entry + 4.0 * risk),
          structuralTarget: round(Math.max(day1High * 1.15, ipoHigh * 1.10, entry * 1.12)),
          riskPct: round((risk / entry) * 100),
          rr: round((Math.max(day1High * 1.15, ipoHigh * 1.10, entry * 1.12) - entry) / risk)
        },
        scoreBreakdown: { day1Proximity: round(proxBonus, 1), trend: maBonus, quality: round(qualBonus, 1) }
      }
    });
  }

  if (n < 12) return { matches, listingInfo };

  // 1. IPO High / ATH Breakout
  if (priorIpoHigh > 0 && last.high >= priorIpoHigh * 0.992 && last.close >= priorIpoHigh * 0.985
    && ema10 != null && last.close > ema10 && (ema20 == null || last.close > ema20)
    && (ema50 == null || last.close > ema50 * 0.99)
    && isGreen && clv >= 60 && rvol >= 1.25 && (r1 ?? 0) >= 0.4) {
    const freshBreak = last.close > priorIpoHigh;
    emit({
      strategyKey: 'IPO_ATH_BREAKOUT',
      strategy: 'IPO High Breakout',
      category: 'IPO Breakout',
      stage: freshBreak ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
      volumeMode: 'breakout',
      pivot: priorIpoHigh,
      stopLoss: Math.max(ema10 * 0.975, last.low - 0.35 * elig.atr),
      structuralTarget: last.close * 1.15,
      patternQuality: clamp(0.55 + clip01((rvol - 1.2) / 1.5) * 0.25 + clip01((clv - 60) / 35) * 0.20, 0.5, 1),
      patternLabel: freshBreak ? 'New IPO High' : 'Testing IPO High',
      checks: [
        { pass: true, label: `IPO high ${round(priorIpoHigh)} (${n} sessions listed)` },
        { pass: true, label: `Green bar (${round(rvol)}x RVOL · ${round(clv, 0)}% CLV)` }
      ],
      note: `IPO ${listingInfo.ipoYear} (${listingInfo.listingDate}) clearing ${round(priorIpoHigh)} high on ${round(rvol)}x volume.`
    });
  }

  // 2. IPO Base Breakout (calm post-listing consolidation breaking upward)
  const baseLen = Math.min(15, n - 2);
  const extBase = priorWindowExtremes(clean, baseLen, 1);
  if (baseLen >= 8 && extBase.hh > 0 && (extBase.rcPct ?? 99) <= 18
    && last.close > extBase.hh && ema10 != null && last.close > ema10
    && (ema20 == null || (last.close > ema20 && ema10 >= ema20 * 0.99))
    && vdu <= 1.10 && isGreen && clv >= 60 && rvol >= 1.25) {
    const prev5Low = Math.min(...clean.slice(-6, -1).map((c) => c.low), last.low);
    emit({
      strategyKey: 'IPO_BASE_BREAKOUT',
      strategy: 'IPO Base Breakout',
      category: 'IPO Breakout',
      stage: 'BREAKOUT_CONFIRMED',
      volumeMode: 'breakout',
      pivot: extBase.hh,
      stopLoss: prev5Low - 0.25 * elig.atr,
      structuralTarget: extBase.hh + (extBase.hh - extBase.ll) * 1.4,
      patternQuality: clamp((1 - (extBase.rcPct ?? 16) / 20) * 0.55 + clip01((rvol - 1.2) / 1.5) * 0.45, 0.5, 1),
      patternLabel: `${baseLen}d IPO Base Breakout`,
      checks: [
        { pass: true, label: `${baseLen}d IPO base (${round(extBase.rcPct, 1)}% range)` },
        { pass: true, label: `Broke ${round(extBase.hh)} on ${round(rvol)}x RVOL` }
      ],
      note: `${listingInfo.ipoYear} IPO broke out of ${round(extBase.rcPct, 1)}% ${baseLen}-day base above ${round(extBase.hh)}.`
    });
  }

  // 3. IPO Tight Coil (Pre-breakout quiet range near IPO High)
  const ext5 = priorWindowExtremes(clean, Math.min(5, n - 1), 1);
  const prev5Closes = closes.slice(-Math.min(6, n), -1);
  const tightMean = mean(prev5Closes);
  const tightPct = tightMean > 0 && prev5Closes.length >= 4
    ? ((Math.max(...prev5Closes) - Math.min(...prev5Closes)) / tightMean) * 100
    : 99;
  if (tightPct <= 3.5 && (ext5.rcPct ?? 99) <= 7.5 && vdu <= 0.90
    && distFromIpoHighPct <= 14 && ema10 != null && last.close >= ema10 * 0.995
    && (ema20 == null || last.close > ema20) && retSinceIpoPct >= -5) {
    emit({
      strategyKey: 'IPO_TIGHT_COIL',
      strategy: 'IPO Tight Coil',
      category: 'IPO Pre-breakout',
      stage: last.close > (ext5.hh ?? last.close) && isGreen && rvol >= 1.25 ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
      volumeMode: 'pre_breakout',
      pivot: ext5.hh ?? priorIpoHigh,
      stopLoss: (ext5.ll ?? last.low) - 0.30 * elig.atr,
      structuralTarget: Math.max(ipoHigh, last.close * 1.12),
      patternQuality: clamp((1 - tightPct / 4.0) * 0.5 + (1 - (vdu ?? 0.9)) * 0.5, 0.5, 1),
      patternLabel: 'Tight IPO Coil',
      checks: [
        { pass: true, label: `5D spread ${round(tightPct, 2)}% · ${round(distFromIpoHighPct, 1)}% off IPO high` },
        { pass: true, label: `Volume contraction VDU ${round(vdu)}` }
      ],
      note: `${listingInfo.ipoYear} IPO coiling quietly (${round(tightPct, 1)}% close spread, ${round(distFromIpoHighPct, 1)}% off high).`
    });
  }

  // 4. Post-IPO EMA Pullback (Controlled dip into EMA10/20 on lighter volume + reclaim)
  if (n >= 22 && ema20 != null && last.close > ema20 && ema10 >= ema20 * 0.995 && (ema50 == null || ema20 >= ema50)) {
    const pbSlice = clean.slice(-9, -1);
    let peakOffset = -1;
    let peakHigh = -Infinity;
    for (let i = 0; i < pbSlice.length - 1; i += 1) {
      if (pbSlice[i].high > peakHigh) {
        peakHigh = pbSlice[i].high;
        peakOffset = i;
      }
    }
    const barsBack = pbSlice.length - peakOffset;
    if (peakOffset >= 0 && barsBack >= 2 && barsBack <= 7) {
      const pullBars = pbSlice.slice(peakOffset + 1);
      const pullLow = Math.min(...pullBars.map((c) => c.low), last.low);
      const pullDepth = peakHigh > 0 ? ((peakHigh - pullLow) / peakHigh) * 100 : 99;
      const avgPullVol = mean(pullBars.map((c) => c.volume)) ?? Infinity;
      const touchedZone = pullLow <= ema10 * 1.015 && pullLow >= ema20 - 0.75 * elig.atr;
      const triggered = last.close > prev.high && isGreen && clv >= 60;
      if (pullDepth >= 2.5 && pullDepth <= 10.5 && touchedZone && avgPullVol < elig.avgVolBase * 0.90 && (triggered || last.close >= ema20)) {
        const prePullIdx = n - 1 - pbSlice.length + peakOffset + 1;
        const prePullClean = prePullIdx >= 15 ? computeChartCleanliness(clean.slice(Math.max(0, prePullIdx - 20), prePullIdx), Math.min(20, prePullIdx)).score : cleanObj.score;
        emit({
          strategyKey: 'IPO_PULLBACK',
          strategy: 'Post-IPO Pullback',
          category: 'IPO Continuation',
          stage: triggered ? 'CONTINUATION' : 'DEVELOPING',
          volumeMode: triggered ? 'breakout' : 'pre_breakout',
          pivot: prev.high,
          stopLoss: pullLow - 0.30 * elig.atr,
          structuralTarget: Math.max(peakHigh * 1.08, peakHigh + (peakHigh - pullLow)),
          patternQuality: clamp((1 - Math.abs(pullDepth - 5) / 6) * 0.55 + clip01((0.95 - avgPullVol / elig.avgVolBase) / 0.45) * 0.45, 0.5, 1),
          cleanOverride: Math.max(cleanObj.score, prePullClean),
          patternLabel: triggered ? 'IPO EMA Bounce' : 'Post-IPO EMA Pullback',
          checks: [
            { pass: true, label: `-${round(pullDepth, 1)}% pullback to EMA10/20 on light volume` },
            { pass: triggered, label: triggered ? `Reclaimed prior high ${round(prev.high)} (${round(clv, 0)}% CLV)` : `Coiled at EMA above ${round(ema20)}` }
          ],
          note: `${listingInfo.ipoYear} IPO ${triggered ? 'bounced off' : 'holding'} EMA support (-${round(pullDepth, 1)}% dip).`
        });
      }
    }
  }

  return { matches, listingInfo };
}

/**
 * Scans all recent & future IPO stocks dynamically by listing year (2025, 2026, 2027+).
 */
export function scanIpoUniverse({
  instruments = [],
  candlesByKey = new Map(),
  historyStartDate = null,
  minTurnoverRupees = 20_000_000,
  minCleanliness = 'auto',
  minQuantScore = 65,
  topAllLimit = 100,
  extraMatches = [],
  scannedAt = Date.now()
} = {}) {
  const anchorDate = resolveArchiveAnchorDate(candlesByKey, historyStartDate);
  const cutoffDate = addIsoDays(anchorDate, IPO_ANCHOR_BUFFER_DAYS) ?? '2025-01-08';

  // First pass across IPO candidates to compute cross-sectional IPO momentum & sector percentile
  const ipoRaw = [];
  const momMap = new Map();
  const sectorRetBuckets = new Map();

  for (const inst of instruments) {
    const key = inst.instrument_key ?? inst.instrumentKey;
    const rawCandles = key ? candlesByKey.get(key) : null;
    if (!rawCandles?.length) continue;
    const clean = cleanSeries(rawCandles);
    const info = classifyIpoListing(inst, clean, { anchorDate, cutoffDate });
    if (!info) continue;

    const firstC = clean[0].close;
    const lastC = clean[clean.length - 1].close;
    const sincePct = firstC > 0 ? ((lastC - firstC) / firstC) * 100 : 0;
    const r20 = clean.length > 20 ? returnN(clean.map((c) => c.close), 20) : sincePct;
    const compositeMom = 0.6 * (r20 ?? sincePct) + 0.4 * sincePct;
    momMap.set(inst.symbol, compositeMom);

    const sector = String(inst.sector || inst.business_theme || inst.businessTheme || 'General').trim();
    if (!sectorRetBuckets.has(sector)) sectorRetBuckets.set(sector, []);
    sectorRetBuckets.get(sector).push(r20 ?? sincePct);

    ipoRaw.push({ inst, clean, info, sector });
  }

  const momPctMap = percentileRankMap(momMap);
  const sectorMeanMap = new Map([...sectorRetBuckets.entries()].map(([k, arr]) => [k, mean(arr) ?? 0]));
  const sectorPctMap = percentileRankMap(sectorMeanMap);

  const isAutoClean = minCleanliness === 'auto' || minCleanliness == null || minCleanliness === '';
  const explicitClean = isAutoClean ? null : Number(minCleanliness);
  const cleanFloor = explicitClean != null && Number.isFinite(explicitClean) ? explicitClean : 35;

  const universeCountsByYear = {};
  const infoBySymbol = new Map();
  let eligibleCount = 0;
  const allMatches = [];

  for (const { inst, clean, info, sector } of ipoRaw) {
    universeCountsByYear[info.ipoYear] = (universeCountsByYear[info.ipoYear] ?? 0) + 1;
    const d1h = clean[0]?.high ?? null;
    const lastC = clean[clean.length - 1]?.close ?? null;
    const d1Diff = d1h > 0 && lastC != null ? round(((lastC - d1h) / d1h) * 100, 1) : null;
    infoBySymbol.set(inst.symbol, { ...info, day1High: round(d1h), diffFromDay1HighPct: d1Diff });
    const eligCheck = checkIpoEligibility(clean, { minTurnoverRupees, minPrice: 20 });
    if (eligCheck.ok) eligibleCount += 1;

    const { matches } = evaluateIpoSetups(inst, clean, {
      anchorDate,
      cutoffDate,
      minTurnoverRupees,
      momPct: momPctMap.get(inst.symbol) ?? 50,
      sectorPct: sectorPctMap.get(sector) ?? 50
    });

    for (const m of matches) {
      const reqClean = explicitClean != null && Number.isFinite(explicitClean)
        ? explicitClean
        : (m.strategyKey === 'IPO_DAY1_RANGE' ? 0 : cleanFloor);
      if ((m.indicators?.cleanliness ?? 0) >= reqClean && m.quantScore >= minQuantScore) {
        allMatches.push(m);
      }
    }
  }

  // Merge qualifying standard Strategy hits for classified IPO stocks (deduped per symbol+strategyKey)
  const seenKeySym = new Set(allMatches.map((m) => `${m.strategyKey}:${m.symbol}`));
  for (const m of extraMatches ?? []) {
    const info = infoBySymbol.get(m?.symbol);
    if (!info) continue;
    const uid = `${m.strategyKey}:${m.symbol}`;
    if (seenKeySym.has(uid)) continue;
    seenKeySym.add(uid);
    allMatches.push({
      ...m,
      isIpo: true,
      ipoYear: info.ipoYear,
      listingDate: info.listingDate,
      listedSessions: info.listedSessions,
      indicators: {
        ...(m.indicators ?? {}),
        listingDate: info.listingDate,
        ipoYear: info.ipoYear,
        listedSessions: info.listedSessions,
        day1High: info.day1High,
        diffFromDay1HighPct: info.diffFromDay1HighPct
      }
    });
  }

  allMatches.sort((a, b) => (b.quantScore ?? 0) - (a.quantScore ?? 0) || (b.listingDate ?? '').localeCompare(a.listingDate ?? ''));

  const dedupeBest = (list, limit = Infinity) => {
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (seen.has(item.symbol)) continue;
      seen.add(item.symbol);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  };

  const years = Object.keys(universeCountsByYear).sort((a, b) => b.localeCompare(a));
  const countsByYear = {};
  const byYear = {};
  for (const yr of years) {
    const yrBest = dedupeBest(allMatches.filter((m) => m.ipoYear === yr));
    countsByYear[yr] = yrBest.length;
    byYear[yr] = yrBest.slice(0, topAllLimit);
  }

  const extraStrategyKeys = [...new Set(allMatches.map((m) => m.strategyKey))].filter(
    (k) => !IPO_STRATEGY_CATALOG.some((d) => d.key === k)
  );
  const fullCatalog = [
    ...IPO_STRATEGY_CATALOG,
    ...extraStrategyKeys.map((k) => {
      const sample = allMatches.find((m) => m.strategyKey === k);
      return { key: k, label: sample?.strategy ?? k, category: sample?.category ?? 'Classic Setup', tier: 'Classic' };
    })
  ];
  const countsByStrategy = {};
  for (const def of fullCatalog) {
    countsByStrategy[def.key] = allMatches.filter((m) => m.strategyKey === def.key).length;
  }

  const topAll = dedupeBest(allMatches, topAllLimit);

  return {
    scannedAt,
    anchorDate,
    cutoffDate,
    totalIpoUniverse: ipoRaw.length,
    eligibleCount,
    totalHits: topAll.length,
    day1RangeCount: countsByStrategy.IPO_DAY1_RANGE ?? 0,
    rawHits: allMatches.length,
    years,
    universeCountsByYear,
    countsByYear,
    countsByStrategy,
    catalog: fullCatalog,
    topAll,
    byYear,
    matches: allMatches.slice(0, 300)
  };
}
