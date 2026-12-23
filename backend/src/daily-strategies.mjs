import {
  atrSeries,
  bollingerSeries,
  clamp,
  clip01,
  computeChartCleanliness,
  computeCompositeCleanliness,
  directionalEfficiency,
  emaSeries,
  findSwings,
  finite,
  keltnerSeries,
  linearRegressionR2,
  macdAtEnd,
  mean,
  priorWindowExtremes,
  quadraticFit,
  returnN,
  round,
  rsiSeries
} from './strategy-indicators.mjs';
import {
  checkUniversalEligibility,
  computeUniverseContext,
  scoreAndClassifyCandidate
} from './strategy-scoring.mjs';
import { scanIpoUniverse } from './ipo-scanner.mjs';

export { computeChartCleanliness, computeCompositeCleanliness };

export const STRATEGY_MIN_CLEANLINESS = {
  ADVANCED_VCP: 40,
  TIGHT_CLOSE: 40,
  BB_KC_SQUEEZE: 40,
  DARVAS_BOX: 40,
  STAGE_2_BREAKOUT: 45,
  RS_NEW_HIGH: 45,
  POWER_PLAY: 45,
  ADVANCED_CUP_HANDLE: 45,
  GAP_CONTINUATION: 45,
  SECTOR_LEADER: 45,
  ALL_TIME_HIGH: 45,
  ASCENDING_TRIANGLE: 45,
  POCKET_PIVOT: 50,
  BREAKOUT_RETEST: 50,
  EMA20_PULLBACK: 52,
  CONSTANT_UPTREND: 70,
  UNDERCUT_RALLY: 35,
  FAILED_BREAKDOWN: 35,
  DOUBLE_BOTTOM: 35,
  ROUNDING_BOTTOM: 35,
  CANDLE_REVERSAL: 35
};

const BREAKOUT_PRE_CLEAN_KEYS = new Set([
  'ADVANCED_VCP', 'RS_NEW_HIGH', 'STAGE_2_BREAKOUT', 'POCKET_PIVOT', 'POWER_PLAY',
  'DARVAS_BOX', 'TIGHT_CLOSE', 'BB_KC_SQUEEZE', 'ADVANCED_CUP_HANDLE', 'GAP_CONTINUATION',
  'SECTOR_LEADER', 'ALL_TIME_HIGH', 'ASCENDING_TRIANGLE'
]);

/**
 * Detects textbook bullish daily candlestick patterns on the latest completed bars.
 */
export function detectDailyCandlestickPatterns(candles) {
  if (!candles || candles.length < 3) return [];
  const patterns = [];
  const last = candles.at(-1);
  const prev = candles.at(-2);
  const bar2 = candles.at(-3);

  const range = Math.max(last.high - last.low, 0.0001);
  const body = Math.abs(last.close - last.open);
  const bodyRatio = body / range;
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const clv = ((last.close - last.low) / range) * 100;
  const isGreen = last.close > last.open;

  const prevRange = Math.max(prev.high - prev.low, 0.0001);
  const prevBody = Math.abs(prev.close - prev.open);
  const prevIsRed = prev.close < prev.open;

  if (prevIsRed && isGreen && last.open <= prev.close * 1.003 && last.close >= prev.open && body >= prevBody * 1.05 && clv >= 62) {
    patterns.push({ key: 'ENGULFING', label: 'Bullish Engulfing', tone: 'strong', detail: 'Green candle engulfs prior red body and closes strong.' });
  }
  if (lowerWick >= Math.max(body * 2.0, range * 0.48) && upperWick <= range * 0.25 && clv >= 60) {
    patterns.push({ key: 'HAMMER', label: isGreen ? 'Bullish Hammer' : 'Pin-Bar Reversal', tone: 'strong', detail: 'Long lower rejection wick absorbing supply at support.' });
  }
  const bar2IsRed = bar2.close < bar2.open && (bar2.open - bar2.close) / Math.max(bar2.high - bar2.low, 0.0001) >= 0.45 && bar2.close < bar2.open * 0.99;
  const prevIndecision = prevBody / prevRange <= 0.42 && Math.max(prev.open, prev.close) <= bar2.open * 0.995;
  if (bar2IsRed && prevIndecision && isGreen && last.close >= (bar2.open + bar2.close) / 2 && clv >= 60) {
    patterns.push({ key: 'MORNING_STAR', label: 'Morning Star', tone: 'strong', detail: 'Three-bar bottoming sequence shifting control to buyers.' });
  }
  if (prev.high <= bar2.high && prev.low >= bar2.low && isGreen && last.close > prev.high && clv >= 65) {
    patterns.push({ key: 'INSIDE_BREAK', label: 'Inside-Bar Breakout', tone: 'positive', detail: 'Contracted inside session broke upward on strong close.' });
  }
  if (isGreen && bodyRatio >= 0.65 && clv >= 80 && last.close > prev.close * 1.012) {
    patterns.push({ key: 'MARUBOZU', label: 'Strong Closing Drive', tone: 'positive', detail: 'Full-bodied green bar finishing near session high.' });
  }
  if (!patterns.some((p) => p.key === 'ENGULFING') && prevIsRed && isGreen && last.open < prev.close && last.close > (prev.open + prev.close) / 2 && last.close < prev.open && clv >= 60) {
    patterns.push({ key: 'PIERCING', label: 'Piercing Reversal', tone: 'positive', detail: 'Gap-down shakeout reclaimed upper half of prior red candle.' });
  }
  return patterns;
}

function linearSlopePct(points) {
  if (points.length < 2) return 0;
  const meanX = points.reduce((s, p) => s + p.idx, 0) / points.length;
  const meanY = points.reduce((s, p) => s + p.price, 0) / points.length;
  let cov = 0;
  let varX = 0;
  for (const p of points) {
    cov += (p.idx - meanX) * (p.price - meanY);
    varX += (p.idx - meanX) ** 2;
  }
  if (varX === 0 || meanY <= 0) return 0;
  return ((cov / varX) / meanY) * 100;
}

/**
 * Counts independent touches within `tolerance` separated by at least `minSep` bars.
 */
function countSeparatedTouches(bars, targetPrice, side, tolerance, minSep = 3) {
  let touches = 0;
  let lastIdx = -minSep - 1;
  for (let i = 0; i < bars.length; i += 1) {
    const val = side === 'top' ? bars[i].high : bars[i].low;
    if (Math.abs(val - targetPrice) <= tolerance && (i - lastIdx) >= minSep) {
      touches += 1;
      lastIdx = i;
    }
  }
  return touches;
}

function extractContractionWaves(win, radius) {
  const { highs, lows } = findSwings(win, radius);
  if (highs.length < 2) return [];
  const waves = [];
  for (let i = 0; i < highs.length; i += 1) {
    const h = highs[i];
    const nextHIdx = i + 1 < highs.length ? highs[i + 1].idx : win.length - 1;
    const subLows = lows.filter((l) => l.idx > h.idx && l.idx <= nextHIdx);
    let lowPoint = subLows.length
      ? subLows.reduce((best, cur) => (cur.price < best.price ? cur : best), subLows[0])
      : null;
    // Allow final forming right-edge contraction when >= 2 bars past last swing high
    if (!lowPoint && i === highs.length - 1 && (win.length - 1 - h.idx) >= 2) {
      const tailSlice = win.slice(h.idx + 1, -1);
      if (tailSlice.length >= 2) {
        let minP = Infinity;
        let minIdx = -1;
        tailSlice.forEach((b, off) => {
          if (b.low < minP) { minP = b.low; minIdx = h.idx + 1 + off; }
        });
        if (minIdx > h.idx) lowPoint = { idx: minIdx, price: minP };
      }
    }
    if (!lowPoint) continue;
    const depth = h.price > 0 ? ((h.price - lowPoint.price) / h.price) * 100 : 99;
    waves.push({ highIdx: h.idx, high: h.price, lowIdx: lowPoint.idx, low: lowPoint.price, depth });
  }
  return waves;
}

function matchBestVcpTriple(waves) {
  if (waves.length < 3) return null;
  for (let k = waves.length - 1; k >= 2; k -= 1) {
    const w3 = waves[k];
    if (w3.depth > 8 || (waves.length - 1 - k) > 1) continue;
    for (let j = k - 1; j >= 1; j -= 1) {
      const w2 = waves[j];
      if (!(w3.low > w2.low && w3.depth <= w2.depth * 0.82)) continue;
      for (let i = j - 1; i >= 0; i -= 1) {
        const w1 = waves[i];
        if (w1.depth < 8 || w1.depth > 35) continue;
        if (!(w2.depth <= w1.depth * 0.82 && w2.low > w1.low)) continue;
        const maxH = Math.max(w1.high, w2.high, w3.high);
        const minH = Math.min(w1.high, w2.high, w3.high);
        if (minH > 0 && (maxH / minH) <= 1.08) {
          return {
            w1, w2, w3,
            pivot: Math.max(w2.high, w3.high),
            finalLow: w3.low,
            quality: clamp((1 - w3.depth / 10) * 0.45 + (1 - (maxH / minH - 1) / 0.08) * 0.35 + 0.2, 0, 1)
          };
        }
      }
    }
  }
  return null;
}

/**
 * Strategy 1 — Advanced VCP contraction wave extractor.
 * Requires >= 3 progressive contractions with C1 [8,35], C2 <= 0.82*C1, C3 <= 0.82*C2, C3 <= 8, higher lows, flat ceiling <= 1.08.
 */
function detectAdvancedVcpWaves(candles) {
  const win = candles.slice(-Math.min(120, candles.length));
  return matchBestVcpTriple(extractContractionWaves(win, 3))
    ?? matchBestVcpTriple(extractContractionWaves(win, 2));
}

/**
 * Evaluates a single stock across all 15 Production Spec Strategies + All-Time High & Retained Classics.
 */
export function evaluateDailyStrategies(instrument, candles, {
  benchmarkCandles = [],
  universeContext = null,
  minTurnoverRupees = 20_000_000,
  strictEligibility = false
} = {}) {
  const clean = (candles ?? []).filter((c) => finite(c?.open) > 0 && finite(c?.high) > 0 && finite(c?.low) > 0 && finite(c?.close) > 0);
  const elig = checkUniversalEligibility(clean, { minTurnoverRupees, minPrice: 20, strictEligibility });
  if (!elig.ok) return { matches: [], snapshot: null };

  const n = clean.length;
  const last = clean.at(-1);
  const prev = clean.at(-2);
  const closes = clean.map((c) => c.close);
  const volumes = clean.map((c) => finite(c.volume) ?? 0);

  const avgVol5 = mean(volumes.slice(-6, -1));
  const avgVol10 = mean(volumes.slice(-11, -1));
  const avgVol20 = mean(volumes.slice(-21, -1));
  const avgVol50 = mean(volumes.slice(-51, -1));
  const lastVol = volumes.at(-1);
  const rvol = avgVol20 && avgVol20 > 0 ? lastVol / avgVol20 : null;
  const vdu = avgVol5 != null && avgVol20 > 0 ? avgVol5 / avgVol20 : null;

  const ema10Arr = emaSeries(closes, 10);
  const ema20Arr = emaSeries(closes, 20);
  const ema50Arr = emaSeries(closes, 50);
  const ema150Arr = emaSeries(closes, 150);
  const ema200Arr = emaSeries(closes, 200);
  const rsiArr = rsiSeries(closes, 14);
  const atr5Arr = atrSeries(clean, 5);
  const atr10Arr = atrSeries(clean, 10);
  const atr14Arr = atrSeries(clean, 14);
  const atr20Arr = atrSeries(clean, 20);
  const atr22Arr = atrSeries(clean, 22);
  const atr50Arr = atrSeries(clean, 50);
  const bbArr = bollingerSeries(closes, 20, 2);
  const macd = macdAtEnd(closes);

  const ema10 = ema10Arr.at(-1);
  const ema20 = ema20Arr.at(-1);
  const ema20_5d = ema20Arr.length >= 6 ? ema20Arr.at(-6) : null;
  const ema20_10d = ema20Arr.length >= 11 ? ema20Arr.at(-11) : null;
  const ema50 = ema50Arr.at(-1);
  const ema50_15d = ema50Arr.length >= 16 ? ema50Arr.at(-16) : null;
  const ema150 = ema150Arr.at(-1);
  const ema200 = ema200Arr.at(-1);
  const ema200_20d = ema200Arr.length >= 21 ? ema200Arr.at(-21) : null;
  const rsi14 = rsiArr.at(-1);
  const rsiPrev3 = rsiArr.length >= 4 ? rsiArr.at(-4) : null;
  const atr5 = atr5Arr.at(-1);
  const atr10 = atr10Arr.at(-1);
  const atr14 = atr14Arr.at(-1);
  const atr20 = atr20Arr.at(-1);
  const atr22 = atr22Arr.at(-1);
  const atr50 = atr50Arr.at(-1);

  const kcArr = keltnerSeries(clean, ema20Arr, atr20Arr, 1.5);
  const atr5Over20 = atr5 != null && atr20 > 0 ? atr5 / atr20 : null;
  const atr5Over20Prev = atr5Arr.length >= 2 && atr20Arr.length >= 2 && atr20Arr.at(-2) > 0
    ? atr5Arr.at(-2) / atr20Arr.at(-2)
    : atr5Over20;
  const atr10Over50 = atr10 != null && atr50 > 0 ? atr10 / atr50 : null;
  const ext = ema20 != null && atr14 > 0 ? (last.close - ema20) / atr14 : null;

  const range = Math.max(last.high - last.low, 0.0001);
  const clv = ((last.close - last.low) / range) * 100;
  const bodyPct = (Math.abs(last.close - last.open) / range) * 100;
  const upperWickPct = ((last.high - Math.max(last.open, last.close)) / range) * 100;
  const lowerWickPct = ((Math.min(last.open, last.close) - last.low) / range) * 100;
  const isGreen = last.close > last.open;

  const r1 = returnN(closes, 1);
  const r5 = returnN(closes, 5);
  const r10 = returnN(closes, 10);
  const r20 = returnN(closes, 20);
  const r40 = returnN(closes, 40);
  const r60 = returnN(closes, 60);
  const r120 = returnN(closes, 120);

  const er40 = directionalEfficiency(closes, 40);
  const reg40 = linearRegressionR2(closes, 40);
  const compositeClean = computeCompositeCleanliness(clean);
  const preBreakoutClean = clean.length >= 22 ? computeCompositeCleanliness(clean.slice(0, -1)) : compositeClean;
  const baseClean = compositeClean.score;
  // Item 4: Separate trend direction from cleanliness so smooth downtrends never qualify as bullish trends.
  const bullishTrend = compositeClean.slopePctPerBar20 > 0
    && ema20 != null
    && ema20_5d != null
    && ema20 > ema20_5d
    && last.close > ema20;

  const ext5 = priorWindowExtremes(clean, 5, 1);
  const ext10 = priorWindowExtremes(clean, 10, 1);
  const ext20 = priorWindowExtremes(clean, 20, 1);
  const ext25 = priorWindowExtremes(clean, 25, 1);
  const ext40 = priorWindowExtremes(clean, 40, 1);
  const ext60 = priorWindowExtremes(clean, 60, 1);
  const ext252 = priorWindowExtremes(clean, Math.min(252, n - 1), 1);

  const d60 = ext60.hh > 0 ? ((ext60.hh - last.close) / ext60.hh) * 100 : null;
  const d252 = ext252.hh > 0 ? ((ext252.hh - last.close) / ext252.hh) * 100 : null;

  const rs20 = r20;
  const rs40 = r40;
  const rs60 = r60;
  const rs120 = r120;

  const sectorKey = String(instrument.sector || instrument.business_theme || instrument.businessTheme || 'General').trim();
  const sStat = universeContext?.sectorStats?.get(sectorKey) ?? null;
  const srs20 = r20 != null && sStat?.ret20 != null ? r20 - sStat.ret20 : r20;

  const chandelierStop = atr22 != null && ext22High(clean, 22) != null
    ? ext22High(clean, 22) - 3 * atr22
    : null;

  const patterns = detectDailyCandlestickPatterns(clean);
  const primaryPattern = patterns[0]?.label ?? (isGreen ? 'Green Drive' : 'Tight Base');
  const swings = findSwings(clean.slice(-Math.min(120, n)), 3);

  const snap = {
    symbol: instrument.symbol,
    sectorKey,
    close: last.close,
    rvol,
    vdu,
    clv,
    atr14,
    atr5Over20,
    ext,
    rsi14,
    cleanliness: baseClean,
    ema20,
    ema20_10d,
    ema50,
    ema200,
    ema200_20d,
    chandelierStop
  };

  const baseIndicators = {
    close: round(last.close),
    open: round(last.open),
    high: round(last.high),
    low: round(last.low),
    date: String(last.timestamp).slice(0, 10),
    dailyPct: round(r1),
    ret5d: round(r5),
    ret20d: round(r20),
    ret60d: round(r60),
    ema20: round(ema20),
    ema50: round(ema50),
    ema200: round(ema200),
    rsi14: round(rsi14, 1),
    atrPct: round(elig.atrPct),
    volRatio: round(rvol),
    vdu: round(vdu),
    clv: round(clv, 1),
    cleanliness: baseClean,
    preBreakoutCleanliness: preBreakoutClean.score,
    clean10: compositeClean.c10,
    clean20: compositeClean.c20,
    clean40: compositeClean.c40,
    bullishTrend,
    r2: compositeClean.r2,
    turnoverCr: round(elig.medTurnover / 10_000_000),
    rs20d: round(rs20),
    rs60d: round(rs60),
    sector: sectorKey,
    sectorRs20: sStat?.rs20 ?? null,
    sectorBreadth50: sStat?.breadth50 ?? null
  };

  const matches = [];
  const pushMatch = ({
    strategyKey,
    strategy,
    category,
    rankPriority = 50,
    stage = 'BREAKOUT_CONFIRMED',
    volumeMode = 'breakout',
    checks,
    patternLabel,
    patternQuality = null,
    cleanlinessOverride = null,
    pivot = null,
    stopLoss,
    structuralTarget = null,
    note,
    extraMetrics = {}
  }) => {
    const passCount = checks.filter((c) => c.pass).length;
    const checksPassRatio = checks.length > 0 ? passCount / checks.length : 0.7;
    const minCleanRequired = STRATEGY_MIN_CLEANLINESS[strategyKey] ?? 40;
    const effectiveClean = Number.isFinite(cleanlinessOverride)
      ? cleanlinessOverride
      : BREAKOUT_PRE_CLEAN_KEYS.has(strategyKey) && stage === 'BREAKOUT_CONFIRMED'
        ? preBreakoutClean.score
        : baseClean;
    const scored = universeContext
      ? scoreAndClassifyCandidate({
          match: { category, stage, volumeMode, cleanliness: effectiveClean, patternQuality: patternQuality ?? checksPassRatio, checksPassRatio, pivot, stopLoss, structuralTarget },
          snap,
          ctx: universeContext
        })
      : fallbackScoreCandidate({ snap, stage, checksPassRatio, stopLoss, structuralTarget, isReversal: category === 'Reversal' });

    const { totalScore, classification, levels, scoreBreakdown, sectorContext, percentiles } = scored;
    if (classification === 'REJECTED') return;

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
      rankPriority,
      side: 'BUY',
      stage,
      classification,
      quantScore: totalScore,
      score: Math.max(1, Math.min(5, Math.round(totalScore / 20))),
      rankScore: totalScore,
      scoreBreakdown,
      sectorContext,
      percentiles,
      pattern: patternLabel ?? primaryPattern,
      patterns: patterns.map((p) => p.label),
      note,
      checks,
      levels,
      indicators: { ...baseIndicators, cleanliness: effectiveClean, minCleanRequired, ...extraMetrics }
    });
  };

  // Helper: flexible EMA200 guard (strict requires ema200; flexible falls back to ema50 when < 200 sessions)
  const aboveLongMa = ema200 != null ? last.close > ema200 : (!strictEligibility && ema50 != null && last.close > ema50);
  const ema50Above150 = ema150 != null ? (ema50 != null && ema50 > ema150) : (!strictEligibility && ema20 != null && ema50 != null && ema20 > ema50);
  const ema150Above200 = (ema150 != null && ema200 != null) ? ema150 > ema200 : !strictEligibility;
  const ema200Rising = (ema200 != null && ema200_20d != null) ? ema200 > ema200_20d : !strictEligibility;

  // =========================================================================
  // 1. ADVANCED VCP (Pre-breakout)
  // =========================================================================
  const vcpTrend = ema20 != null && ema50 != null && last.close > ema20 && ema20 > ema50
    && ema50Above150 && ema150Above200 && ema200Rising
    && (r60 == null || r60 >= 0) && (r120 == null || r120 >= 12) && (d252 == null || d252 <= 15);
  const vcpWaves = vcpTrend ? detectAdvancedVcpWaves(clean) : null;
  const vcpAtrRatio = atr5Over20Prev ?? atr5Over20;
  if (vcpWaves && vcpAtrRatio != null && vcpAtrRatio <= 0.85 && vdu != null && vdu <= 0.80 && (ext5.rcPct ?? 99) <= 7.0) {
    const confirmedBreak = last.close > vcpWaves.pivot + 0.10 * (atr14 ?? 0) && (rvol ?? 0) >= 1.50 && clv >= 75 && isGreen;
    const earlyWatch = last.close >= vcpWaves.pivot * 0.97 && last.close <= vcpWaves.pivot + 0.10 * (atr14 ?? 0);
    if (confirmedBreak || earlyWatch) {
      pushMatch({
        strategyKey: 'ADVANCED_VCP',
        strategy: 'Advanced VCP',
        category: 'Pre-breakout',
        rankPriority: 1,
        stage: confirmedBreak ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
        volumeMode: confirmedBreak ? 'breakout' : 'pre_breakout',
        pivot: vcpWaves.pivot,
        stopLoss: vcpWaves.finalLow - 0.25 * (atr14 ?? 0),
        structuralTarget: vcpWaves.pivot + (vcpWaves.w1.high - vcpWaves.w1.low),
        patternQuality: vcpWaves.quality,
        patternLabel: confirmedBreak ? 'VCP Pivot Breakout' : '3-Wave VCP Coil',
        checks: [
          { pass: true, label: `3 contractions (${round(vcpWaves.w1.depth, 1)}% -> ${round(vcpWaves.w2.depth, 1)}% -> ${round(vcpWaves.w3.depth, 1)}%)` },
          { pass: true, label: `ATR5/20 ${round(vcpAtrRatio)} & VDU ${round(vdu)}` },
          { pass: confirmedBreak, label: confirmedBreak ? `Pivot ${round(vcpWaves.pivot)} broken on ${round(rvol)}x` : `Coiled within 3% of pivot ${round(vcpWaves.pivot)}` }
        ],
        note: confirmedBreak
          ? `3-wave VCP (${round(vcpWaves.w1.depth, 0)}%->${round(vcpWaves.w3.depth, 1)}%) breaking ${round(vcpWaves.pivot)} pivot.`
          : `Early watchlist: ${round(vcpWaves.w3.depth, 1)}% final contraction drying up below ${round(vcpWaves.pivot)} pivot.`
      });
    }
  }

  // =========================================================================
  // 2. RELATIVE STRENGTH NEW HIGH (Pure Universe / Sector Momentum Leader)
  // =========================================================================
  if (n >= 62 && ema20 != null && ema50 != null && ext60.hh != null) {
    const rsOk = last.close < ext60.hh && last.close >= ext60.hh * 0.95
      && last.close > ema20 && ema20 > ema50 && aboveLongMa
      && (r20 ?? -99) >= 4 && (r60 ?? -99) >= 10 && (srs20 ?? r20 ?? 0) >= 0
      && (vdu ?? 9) <= 0.90 && (atr5Over20Prev ?? atr5Over20 ?? 9) <= 0.90;
    const rsTrigger = last.close > ext60.hh && (rvol ?? 0) >= 1.40 && clv >= 70
      && last.close > ema20 && ema20 > ema50 && (r60 ?? -99) >= 10;
    if (rsOk || rsTrigger) {
      pushMatch({
        strategyKey: 'RS_NEW_HIGH',
        strategy: 'Relative Strength New High',
        category: 'Early leadership',
        rankPriority: 2,
        stage: rsTrigger ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
        volumeMode: rsTrigger ? 'breakout' : 'pre_breakout',
        pivot: ext60.hh,
        stopLoss: ext10.ll - 0.25 * (atr14 ?? 0),
        structuralTarget: ext60.hh * 1.12,
        patternQuality: clamp(((r20 ?? 5) / 15) * 0.5 + ((1 - (vdu ?? 0.9)) / 0.4) * 0.5, 0.4, 1),
        patternLabel: rsTrigger ? 'Momentum-Led Breakout' : 'Tight Momentum Leader',
        checks: [
          { pass: (r60 ?? 0) >= 10, label: `60D gain ${round(r60, 1)}% · 20D gain ${round(r20, 1)}%` },
          { pass: true, label: `Sector RS ${round(srs20, 1)}% · VDU ${round(vdu)}` },
          { pass: rsTrigger, label: rsTrigger ? `Cleared ${round(ext60.hh)} resistance on ${round(rvol)}x` : `Coiled within 5% of ${round(ext60.hh)}` }
        ],
        note: rsTrigger
          ? `Momentum leader breaking 60D resistance (${round(ext60.hh)}) on ${round(rvol)}x volume.`
          : `Coiled within 5% of ${round(ext60.hh)} resistance with strong 60D leadership.`
      });
    }
  }

  // =========================================================================
  // 3. STAGE 2 BREAKOUT (Trend initiation)
  // =========================================================================
  if (ema50 != null && last.close > ema50 && ema50Above150 && ema150Above200 && ema200Rising
    && ext252.ll > 0 && last.close >= ext252.ll * 1.30 && last.close >= ext252.hh * 0.75
    && (rs60 == null || rs60 >= 5) && (r120 == null || (rs120 ?? 10) >= 10)
    && (ext60.rcPct ?? 99) <= 28 && (ext20.rcPct ?? 99) <= 16
    && (atr10Over50 ?? 9) <= 0.90 && (avgVol10 != null && avgVol50 > 0 && avgVol10 / avgVol50 <= 0.90)
    && ext60.hh != null && last.close > ext60.hh + 0.15 * (atr14 ?? 0)
    && (rvol ?? 0) >= 1.75 && clv >= 75 && bodyPct >= 50 && upperWickPct <= 20) {
    pushMatch({
      strategyKey: 'STAGE_2_BREAKOUT',
      strategy: 'Stage 2 Breakout',
      category: 'Trend initiation',
      rankPriority: 3,
      stage: 'BREAKOUT_CONFIRMED',
      volumeMode: 'breakout',
      pivot: ext60.hh,
      stopLoss: Math.max(ext20.ll ?? ext60.hh, ext60.hh - 2 * (atr14 ?? 0)) - 0.20 * (atr14 ?? 0),
      structuralTarget: ext60.hh + (ext60.hh - (ext60.ll ?? ext20.ll)),
      patternQuality: clamp((1 - (ext60.rcPct ?? 20) / 30) * 0.5 + clip01((rvol - 1.5) / 1.5) * 0.5, 0.5, 1),
      patternLabel: 'Stage 2 Base Breakout',
      checks: [
        { pass: true, label: 'EMA50 > 150 > rising EMA200 alignment' },
        { pass: true, label: `Tight base RC60 ${round(ext60.rcPct, 1)}% / RC20 ${round(ext20.rcPct, 1)}%` },
        { pass: true, label: `Breakout > ${round(ext60.hh)} on ${round(rvol)}x vol & ${round(clv, 0)}% CLV` }
      ],
      note: `Breaking 60D base (${round(ext60.rcPct, 1)}% range) into Stage-2 uptrend on ${round(rvol)}x volume.`
    });
  }

  // =========================================================================
  // 4. EMA20 LOW-VOLUME PULLBACK (Continuation)
  // =========================================================================
  if (ema10 != null && ema20 != null && ema50 != null && ema10 > ema20 && ema20 > ema50 && aboveLongMa
    && ema20_10d != null && ema20 > ema20_10d && (r40 ?? 0) >= 12 && (rs40 ?? 5) >= 5 && (er40 ?? 0) >= 0.30 && reg40.r2 >= 0.65) {
    // Peak between 2 and 8 sessions before today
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
    if (peakOffset >= 0 && barsBack >= 2 && barsBack <= 8) {
      const pullBars = pbSlice.slice(peakOffset + 1);
      const pullLow = Math.min(...pullBars.map((c) => c.low), last.low);
      const pullDepth = peakHigh > 0 ? ((peakHigh - pullLow) / peakHigh) * 100 : 99;
      const avgPullVol = mean(pullBars.map((c) => finite(c.volume) ?? 0)) ?? Infinity;
      const emaBandOk = atr14 != null && pullLow >= ema20 - 0.75 * atr14 && pullLow <= ema20 + 0.50 * atr14;
      const volDry = avgVol20 > 0 && avgPullVol <= avgVol20 * 0.75;
      const rsiOk = rsi14 != null && rsi14 >= 42 && rsi14 <= 65;
      const trigger = last.close > prev.high && last.close > ema20 && isGreen && clv >= 70 && (rvol ?? 0) >= 1.10 && (ext ?? 9) <= 1.50;
      if (pullDepth >= 3 && pullDepth <= 10 && emaBandOk && volDry && rsiOk && (trigger || last.close >= ema20)) {
        const prePullIdx = n - 1 - pbSlice.length + peakOffset + 1;
        const prePullClean = prePullIdx >= 20 ? computeCompositeCleanliness(clean.slice(0, prePullIdx)).score : baseClean;
        pushMatch({
          strategyKey: 'EMA20_PULLBACK',
          strategy: 'EMA20 Low-Volume Pullback',
          category: 'Continuation',
          rankPriority: 4,
          stage: trigger ? 'CONTINUATION' : 'DEVELOPING',
          volumeMode: trigger ? 'breakout' : 'pre_breakout',
          pivot: prev.high,
          stopLoss: pullLow - 0.30 * (atr14 ?? 0),
          structuralTarget: peakHigh + (peakHigh - pullLow),
          patternQuality: clamp(reg40.r2 * 0.5 + clip01((0.8 - avgPullVol / avgVol20) / 0.4) * 0.5, 0.5, 1),
          cleanlinessOverride: Math.max(baseClean, prePullClean),
          patternLabel: trigger ? 'EMA20 Bounce Trigger' : 'Low-Vol EMA20 Pullback',
          checks: [
            { pass: true, label: `Clean trend ER40 ${round(er40)} · R² ${reg40.r2}` },
            { pass: true, label: `${round(pullDepth, 1)}% pullback to EMA20 on dry volume` },
            { pass: trigger, label: trigger ? `Reclaimed prev high ${round(prev.high)} (${round(clv, 0)}% CLV)` : 'Awaiting break above prior day high' }
          ],
          note: `Controlled -${round(pullDepth, 1)}% low-vol pullback into rising EMA20 (${round(ema20)}).`
        });
      }
    }
  }

  // =========================================================================
  // 5. BREAKOUT RETEST (Continuation)
  // =========================================================================
  if (n >= 55 && ema20 != null && last.close > ema20) {
    let retestMatch = null;
    for (let ago = 2; ago <= 12; ago += 1) {
      const bIdx = n - 1 - ago;
      if (bIdx < 41) break;
      const bBar = clean[bIdx];
      const prior40Bars = clean.slice(bIdx - 40, bIdx);
      const pLevel = Math.max(...prior40Bars.map((c) => c.high));
      const bVol20 = mean(clean.slice(bIdx - 20, bIdx).map((c) => finite(c.volume) ?? 0));
      const bRvol = bVol20 > 0 ? (bBar.volume ?? 0) / bVol20 : 0;
      const bRange = Math.max(bBar.high - bBar.low, 0.0001);
      const bClv = ((bBar.close - bBar.low) / bRange) * 100;
      if (bBar.close <= pLevel || bRvol < 1.80 || bClv < 75) continue;

      const between = clean.slice(bIdx + 1, n - 1);
      if (!between.length) continue;
      const brokenBelow = atr14 != null && between.some((c) => c.close < pLevel - 0.75 * atr14);
      if (brokenBelow) continue;

      const touchedZone = atr14 != null && [...between, last].some((c) => c.low >= pLevel - 0.50 * atr14 && c.low <= pLevel + 0.50 * atr14);
      const avgRetestVol = mean(between.map((c) => finite(c.volume) ?? 0)) ?? Infinity;
      const dryVol = (bBar.volume ?? 0) > 0 && avgRetestVol <= bBar.volume * 0.60;
      if (touchedZone && dryVol && last.close >= pLevel) {
        const retestLow = Math.min(...between.map((c) => c.low), last.low);
        const bounceTrigger = last.close > prev.high && isGreen && clv >= 70 && (rvol ?? 0) >= 1.10;
        const preBreakClean = bIdx >= 20 ? computeCompositeCleanliness(clean.slice(0, bIdx + 1)).score : baseClean;
        retestMatch = { ago, pLevel, bRvol, retestLow, bounceTrigger, preBreakClean };
        break;
      }
    }
    if (retestMatch) {
      pushMatch({
        strategyKey: 'BREAKOUT_RETEST',
        strategy: 'Breakout Retest',
        category: 'Continuation',
        rankPriority: 5,
        stage: retestMatch.bounceTrigger ? 'RETEST' : 'DEVELOPING',
        volumeMode: retestMatch.bounceTrigger ? 'breakout' : 'pre_breakout',
        pivot: prev.high,
        stopLoss: Math.min(retestMatch.retestLow, retestMatch.pLevel) - 0.30 * (atr14 ?? 0),
        structuralTarget: last.close * 1.12,
        cleanlinessOverride: Math.max(baseClean, retestMatch.preBreakClean),
        patternLabel: retestMatch.bounceTrigger ? 'Breakout Retest Bounce' : 'Quiet Resistance Retest',
        checks: [
          { pass: true, label: `Breakout ${retestMatch.ago}d ago > ${round(retestMatch.pLevel)} (${round(retestMatch.bRvol)}x RVOL)` },
          { pass: true, label: 'Low-vol pullback held prior resistance P' },
          { pass: retestMatch.bounceTrigger, label: retestMatch.bounceTrigger ? 'Bouncing above prior high' : 'Holding above P cleanly' }
        ],
        note: `Defended prior breakout pivot ${round(retestMatch.pLevel)} (${retestMatch.ago}d ago) on <60% volume.`
      });
    }
  }

  // =========================================================================
  // 6. POCKET PIVOT ACCUMULATION (Early momentum)
  // =========================================================================
  const prev11 = clean.slice(-12, -1);
  const downVols = [];
  for (let i = 1; i < prev11.length; i += 1) {
    if (prev11[i].close < prev11[i - 1].close) downVols.push(finite(prev11[i].volume) ?? 0);
  }
  const maxDownVol10 = downVols.length >= 2 ? Math.max(...downVols) : null;
  if (maxDownVol10 != null && ema10 != null && ema20 != null && ema50 != null
    && last.close > ema10 && ema10 >= ema20 && ema20 > ema50 && aboveLongMa
    && lastVol > maxDownVol10 && (rvol ?? 0) >= 1.40
    && (r1 ?? 0) >= 1.5 && (r1 ?? 99) <= 8
    && isGreen && clv >= 75 && bodyPct >= 50
    && (d60 ?? 99) <= 10 && (ext ?? 9) <= 2.0 && (rs20 ?? -99) >= 3) {
    pushMatch({
      strategyKey: 'POCKET_PIVOT',
      strategy: 'Pocket Pivot Accumulation',
      category: 'Early momentum',
      rankPriority: 6,
      stage: 'CONTINUATION',
      volumeMode: 'breakout',
      pivot: prev.high,
      stopLoss: Math.min(last.low, ema20) - 0.20 * (atr14 ?? 0),
      structuralTarget: Math.max(ext60.hh ?? last.close, last.close * 1.12),
      patternQuality: clamp(clip01((rvol - 1.3) / 1.7) * 0.6 + clip01((clv - 70) / 30) * 0.4, 0.5, 1),
      patternLabel: 'Institutional Pocket Pivot',
      checks: [
        { pass: true, label: `Vol > max 10D down-vol (${downVols.length} down days, ${round(rvol)}x RVOL)` },
        { pass: true, label: `Green body ${round(bodyPct, 0)}% · CLV ${round(clv, 0)}% · D60 ${round(d60, 1)}%` },
        { pass: true, label: `EMA10 >= EMA20 > EMA50 · RS20 ${round(rs20, 1)}%` }
      ],
      note: `Accumulation drive (+${round(r1, 1)}%, ${round(rvol)}x RVOL) clearing 10D down-volume.`
    });
  }

  // =========================================================================
  // 7. POWER PLAY / HIGH TIGHT FLAG (Explosive momentum)
  // =========================================================================
  if (n >= 46 && ema20 != null && last.close > ema20) {
    let bestPower = null;
    for (let fLen = 5; fLen <= 20 && fLen <= n - 20; fLen += 1) {
      const peakIdx = n - 1 - fLen;
      const startScan = Math.max(0, peakIdx - 40);
      const endScan = Math.max(startScan + 1, peakIdx - 14);
      let lowA = Infinity;
      let lowAIdx = -1;
      for (let i = startScan; i < endScan; i += 1) {
        if (clean[i].low < lowA) {
          lowA = clean[i].low;
          lowAIdx = i;
        }
      }
      if (lowAIdx < 0) continue;
      const highB = clean[peakIdx].high;
      const impulse = lowA > 0 ? ((highB - lowA) / lowA) * 100 : 0;
      if (impulse < 50) continue;
      const impCloses = clean.slice(lowAIdx, peakIdx + 1).map((c) => c.close);
      const impEff = directionalEfficiency(impCloses, impCloses.length - 1);
      if ((impEff ?? 0) < 0.45) continue;
      const avgImpVol = mean(clean.slice(lowAIdx, peakIdx + 1).map((c) => finite(c.volume) ?? 0));
      const preVol20 = mean(clean.slice(Math.max(0, lowAIdx - 20), lowAIdx).map((c) => finite(c.volume) ?? 0)) ?? avgVol20;
      if (!avgImpVol || !preVol20 || avgImpVol < preVol20 * 1.30) continue;

      const flagBars = clean.slice(peakIdx + 1, n - 1);
      const flagHigh = Math.max(...flagBars.map((c) => c.high));
      const flagLow = Math.min(...flagBars.map((c) => c.low));
      const flagDepth = flagHigh > 0 ? ((flagHigh - flagLow) / flagHigh) * 100 : 99;
      const avgFlagVol = mean(flagBars.map((c) => finite(c.volume) ?? 0)) ?? Infinity;
      if (flagDepth <= 15 && flagLow >= lowA + 0.70 * (highB - lowA) && avgFlagVol <= avgImpVol * 0.65) {
        bestPower = { impulse, fLen, flagDepth, flagHigh, flagLow, htfClassic: impulse >= 90 };
        break;
      }
    }
    if (bestPower) {
      const triggered = last.close > bestPower.flagHigh && (rvol ?? 0) >= 1.80 && clv >= 75 && bodyPct >= 50;
      if (triggered || last.close >= bestPower.flagHigh * 0.96) {
        pushMatch({
          strategyKey: 'POWER_PLAY',
          strategy: 'Power Play',
          category: 'Explosive momentum',
          rankPriority: 7,
          stage: triggered ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
          volumeMode: triggered ? 'breakout' : 'pre_breakout',
          pivot: bestPower.flagHigh,
          stopLoss: bestPower.flagLow - 0.20 * (atr14 ?? 0),
          structuralTarget: bestPower.flagHigh * 1.25,
          patternLabel: bestPower.htfClassic ? 'Classical High Tight Flag (90%+)' : `Power Play (+${round(bestPower.impulse, 0)}%)`,
          checks: [
            { pass: true, label: `+${round(bestPower.impulse, 0)}% pole surge${bestPower.htfClassic ? ' (HTF 90%+)' : ''}` },
            { pass: true, label: `${bestPower.fLen}d tight flag (-${round(bestPower.flagDepth, 1)}%) on lower volume` },
            { pass: triggered, label: triggered ? `Flag high ${round(bestPower.flagHigh)} broken` : `Tight near flag pivot ${round(bestPower.flagHigh)}` }
          ],
          note: `+${round(bestPower.impulse, 0)}% flagpole holding a -${round(bestPower.flagDepth, 1)}% tight upper shelf.`
        });
      }
    }
  }

  // =========================================================================
  // 8. ENHANCED DARVAS BOX (Breakout)
  // =========================================================================
  const boxBars = clean.slice(-26, -1);
  if (boxBars.length >= 25 && atr14 != null && ema20 != null && ema50 != null && ema20 > ema50 && aboveLongMa) {
    const top = ext25.hh;
    const bottom = ext25.ll;
    const boxHeight = ext25.rcPct ?? 99;
    const tol = 0.40 * atr14;
    const topTouches = countSeparatedTouches(boxBars, top, 'top', tol, 3);
    const bottomTouches = countSeparatedTouches(boxBars, bottom, 'low', tol, 3);
    const darvasReady = boxHeight <= 12 && topTouches >= 3 && bottomTouches >= 2
      && (atr5Over20Prev ?? atr5Over20 ?? 9) <= 0.85 && (vdu ?? 9) <= 0.80 && (rs20 ?? -99) >= 3;
    if (darvasReady) {
      const triggered = last.close > top + 0.10 * atr14 && last.close <= top + 1.25 * atr14 && (rvol ?? 0) >= 1.50 && clv >= 75;
      const nearCeiling = last.close >= top * 0.985 && last.close <= top + 0.10 * atr14;
      if (triggered || nearCeiling) {
        pushMatch({
          strategyKey: 'DARVAS_BOX',
          strategy: 'Enhanced Darvas Box',
          category: 'Breakout',
          rankPriority: 8,
          stage: triggered ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
          volumeMode: triggered ? 'breakout' : 'pre_breakout',
          pivot: top,
          stopLoss: Math.max(bottom, top - 1.75 * atr14) - 0.20 * atr14,
          structuralTarget: top + (top - bottom) * 1.5,
          patternLabel: triggered ? 'Darvas Ceiling Breakout' : 'Tight Darvas Coil',
          checks: [
            { pass: true, label: `25D box height ${round(boxHeight, 1)}% (${topTouches} top / ${bottomTouches} bot touches)` },
            { pass: true, label: `VDU ${round(vdu)} · ATR5/20 ${round(atr5Over20)} · RS20 ${round(rs20, 1)}%` },
            { pass: triggered, label: triggered ? `Broke top ${round(top)} on ${round(rvol)}x` : `Coiling under box top ${round(top)}` }
          ],
          note: `25D Darvas Box (${round(boxHeight, 1)}% height, ${topTouches}x ceiling tests) near ${round(top)}.`
        });
      }
    }
  }

  // =========================================================================
  // 9. TIGHT CLOSE ACCUMULATION (Pre-breakout)
  // =========================================================================
  const prev5Closes = closes.slice(-6, -1);
  const tightMean = mean(prev5Closes);
  const tightness5 = tightMean > 0 ? ((Math.max(...prev5Closes) - Math.min(...prev5Closes)) / tightMean) * 100 : 99;
  if (tightness5 <= 2.5 && (ext5.rcPct ?? 99) <= 6.5
    && (atr5Over20Prev ?? atr5Over20 ?? 9) <= 0.85 && (vdu ?? 9) <= 0.85
    && ema20 != null && ema50 != null && last.close > ema20 && ema20 > ema50
    && (d60 ?? 99) <= 5 && (rs20 ?? -99) >= 4 && (r40 ?? 0) >= 12) {
    const tightTrigger = last.close > ext5.hh && isGreen && (rvol ?? 0) >= 1.50 && clv >= 75;
    pushMatch({
      strategyKey: 'TIGHT_CLOSE',
      strategy: 'Tight Close Accumulation',
      category: 'Pre-breakout',
      rankPriority: 9,
      stage: tightTrigger ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
      volumeMode: tightTrigger ? 'breakout' : 'pre_breakout',
      pivot: ext5.hh,
      stopLoss: ext5.ll - 0.25 * (atr14 ?? 0),
      structuralTarget: ext5.hh * 1.10,
      patternQuality: clamp((1 - tightness5 / 2.5) * 0.5 + (1 - (vdu ?? 0.75) / 0.8) * 0.5, 0.5, 1),
      patternLabel: tightTrigger ? 'Tight-Close Breakout' : '5D Tight-Close Coil',
      checks: [
        { pass: true, label: `5D close spread ${round(tightness5, 2)}% (<=2.5%) · RC5 ${round(ext5.rcPct, 1)}%` },
        { pass: true, label: `D60 ${round(d60, 1)}% · RS20 ${round(rs20, 1)}% · R40 ${round(r40, 1)}%` },
        { pass: tightTrigger, label: tightTrigger ? `Cleared 5D high ${round(ext5.hh)}` : 'Poised below 5D tight high' }
      ],
      note: `5 sessions of <${round(tightness5, 1)}% close spread within ${round(d60, 1)}% of 60D high.`
    });
  }

  // =========================================================================
  // 10. BOLLINGER–KELTNER SQUEEZE (Volatility expansion)
  // =========================================================================
  if (n >= 130 && ema20 != null && ema50 != null && ema20 > ema50 && aboveLongMa && (rs20 ?? -99) >= 2) {
    let prevSqueezeStreak = 0;
    for (let i = n - 2; i >= Math.max(0, n - 25); i -= 1) {
      const bb = bbArr[i];
      const kc = kcArr[i];
      if (bb && kc && bb.upper < kc.upper && bb.lower > kc.lower) prevSqueezeStreak += 1;
      else break;
    }
    const prevBbwHist = bbArr.slice(-121, -1).map((b) => b?.bbw).filter(Number.isFinite);
    const prevBbwNow = bbArr.at(-2)?.bbw;
    const rankLessOrEq = prevBbwHist.length > 20 && prevBbwNow != null
      ? (prevBbwHist.filter((v) => v <= prevBbwNow).length / prevBbwHist.length) * 100
      : 99;
    const bbNow = bbArr.at(-1);
    const kcNow = kcArr.at(-1);
    const fired = bbNow && kcNow && bbNow.upper >= kcNow.upper
      && last.close > bbNow.upper && ext10.hh != null && last.close > ext10.hh
      && (rvol ?? 0) >= 1.50 && clv >= 75 && (macd?.hist ?? 0) > 0;
    const coiling = bbNow && kcNow && bbNow.upper < kcNow.upper && last.close > ema20 && (macd?.hist ?? 0) >= 0;

    if (prevSqueezeStreak >= 5 && rankLessOrEq <= 20 && (fired || coiling)) {
      pushMatch({
        strategyKey: 'BB_KC_SQUEEZE',
        strategy: 'Bollinger–Keltner Squeeze',
        category: 'Volatility expansion',
        rankPriority: 10,
        stage: fired ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
        volumeMode: fired ? 'breakout' : 'pre_breakout',
        pivot: bbNow?.upper ?? ext10.hh,
        stopLoss: ema20 - 0.50 * (atr14 ?? 0),
        structuralTarget: last.close * 1.12,
        patternLabel: fired ? 'BB–KC Squeeze Fired' : `${prevSqueezeStreak}d BB–KC Squeeze`,
        checks: [
          { pass: true, label: `${prevSqueezeStreak} sessions inside Keltner · BBW pct ${round(rankLessOrEq, 0)}%` },
          { pass: true, label: 'EMA20 > EMA50 & > EMA200 with positive MACD Hist' },
          { pass: fired, label: fired ? 'Squeeze fired > BB Upper + HH10' : 'Coiled inside Keltner ready to fire' }
        ],
        note: `${prevSqueezeStreak}-bar Bollinger–Keltner squeeze (${round(rankLessOrEq, 0)}th BBW pct) ${fired ? 'firing upward' : 'tightly compressed'}.`
      });
    }
  }

  // =========================================================================
  // 11. UNDERCUT AND RALLY (Reversal)
  // =========================================================================
  if (swings.lows.length >= 1 && (rsi14 == null || (rsi14 >= 35 && rsi14 <= 60)) && (ema200 == null || last.close >= ema200 * 0.95)) {
    const winStart = Math.max(0, n - Math.min(120, n));
    for (let look = 0; look <= 3; look += 1) {
      const rIdx = n - 1 - look;
      const revBar = clean[rIdx];
      const rRange = Math.max(revBar.high - revBar.low, 0.0001);
      const rClv = ((revBar.close - revBar.low) / rRange) * 100;
      const rLw = ((Math.min(revBar.open, revBar.close) - revBar.low) / rRange) * 100;
      const rAvg20 = mean(clean.slice(Math.max(0, rIdx - 20), rIdx).map((c) => finite(c.volume) ?? 0));
      const rRvol = rAvg20 > 0 ? (revBar.volume ?? 0) / rAvg20 : 0;
      if (revBar.close <= revBar.open || rClv < 75 || rLw < 35 || rRvol < 1.30) continue;

      const revRel = rIdx - winStart;
      const supportCandidate = swings.lows.slice().reverse().find((sw) => {
        const dist = revRel - sw.idx;
        if (dist < 10 || dist > 60) return false;
        const maxBetween = Math.max(...clean.slice(winStart + sw.idx + 1, rIdx).map((c) => c.high));
        return maxBetween >= sw.price * 1.05;
      });
      if (!supportCandidate) continue;
      const S = supportCandidate.price;
      const undercutPct = S > 0 ? ((S - revBar.low) / S) * 100 : 0;
      if (undercutPct >= 0.30 && undercutPct <= 3.00 && revBar.low < S && revBar.close > S) {
        const confirmed = look > 0 && last.close > revBar.high + 0.05 * (atr14 ?? 0);
        pushMatch({
          strategyKey: 'UNDERCUT_RALLY',
          strategy: 'Undercut and Rally',
          category: 'Reversal',
          rankPriority: 11,
          stage: confirmed ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
          volumeMode: 'breakout',
          pivot: revBar.high + 0.05 * (atr14 ?? 0),
          stopLoss: revBar.low - 0.20 * (atr14 ?? 0),
          structuralTarget: S * 1.12,
          patternLabel: 'Undercut & Rally Hammer',
          checks: [
            { pass: true, label: `Undercut prior low ${round(S)} by -${round(undercutPct, 2)}% & reclaimed` },
            { pass: true, label: `Lower wick ${round(rLw, 0)}% · CLV ${round(rClv, 0)}% · ${round(rRvol)}x RVOL` },
            { pass: confirmed, label: confirmed ? `Triggered > rev high ${round(revBar.high)}` : `Entry above ${round(revBar.high + 0.05 * (atr14 ?? 0))}` }
          ],
          note: `Brief -${round(undercutPct, 2)}% undercut below ${round(S)} swept stops and snapped back strongly.`
        });
        break;
      }
    }
  }

  // =========================================================================
  // 12. FAILED BREAKDOWN RECLAIM (Reversal, 1-5 sessions after breakdown)
  // =========================================================================
  for (let ago = 1; ago <= 5 && n - 1 - ago >= 21; ago += 1) {
    const bdIdx = n - 1 - ago;
    const bdBar = clean[bdIdx];
    const sSupport = Math.min(...clean.slice(bdIdx - 20, bdIdx).map((c) => c.low));
    const bdAvgVol = mean(clean.slice(bdIdx - 20, bdIdx).map((c) => finite(c.volume) ?? 0));
    const bdRvol = bdAvgVol > 0 ? (bdBar.volume ?? 0) / bdAvgVol : 0;
    if (bdBar.close < sSupport && bdBar.close >= sSupport * 0.96 && bdRvol >= 1.30) {
      if (last.close > sSupport + 0.15 * (atr14 ?? 0) && last.close > bdBar.high && (rvol ?? 0) >= 1.50 && clv >= 75 && isGreen && (rsi14 ?? 0) > 40) {
        const lowestSince = Math.min(...clean.slice(bdIdx).map((c) => c.low));
        pushMatch({
          strategyKey: 'FAILED_BREAKDOWN',
          strategy: 'Failed Breakdown Reclaim',
          category: 'Reversal',
          rankPriority: 12,
          stage: 'BREAKOUT_CONFIRMED',
          volumeMode: 'breakout',
          pivot: bdBar.high,
          stopLoss: lowestSince - 0.25 * (atr14 ?? 0),
          structuralTarget: last.close + (last.close - lowestSince) * 1.5,
          patternLabel: 'Failed Breakdown Reclaim',
          checks: [
            { pass: true, label: `Failed breakdown below 20D low ${round(sSupport)} (${ago}d ago)` },
            { pass: true, label: `Reclaimed S + 0.15 ATR & broke BD high ${round(bdBar.high)}` },
            { pass: true, label: `${round(rvol)}x RVOL · ${round(clv, 0)}% CLV` }
          ],
          note: `Reclaimed frozen 20D support ${round(sSupport)} ${ago}d after failed breakdown on ${round(rvol)}x volume.`
        });
        break;
      }
    }
  }

  // =========================================================================
  // 13. ADVANCED CUP AND HANDLE (Breakout — evaluated on completed prior sessions)
  // =========================================================================
  const cupCompleted = clean.slice(0, -1);
  if (cupCompleted.length >= 45) {
    let foundCup = false;
    for (let hLen = 5; hLen <= Math.min(25, Math.floor(cupCompleted.length * 0.25)) && !foundCup; hLen += 3) {
      const handleSlice = cupCompleted.slice(-hLen);
      const beforeHandleLen = cupCompleted.length - hLen;
      const cupLengths = [40, 55, 70, 90, 120, 150, 180]
        .filter((len) => len >= 35 && len <= beforeHandleLen)
        .concat(beforeHandleLen >= 35 ? [Math.min(180, beforeHandleLen)] : []);
      const triedLen = new Set();

      for (const cLen of cupLengths) {
        if (triedLen.has(cLen)) continue;
        triedLen.add(cLen);
        const cupStart = beforeHandleLen - cLen;
        const cupBody = cupCompleted.slice(cupStart, beforeHandleLen);
        const preWinStart = Math.max(0, cupStart - 45);
        const priorMin = Math.min(...cupCompleted.slice(preWinStart, Math.min(cupCompleted.length, cupStart + 10)).map((c) => c.close));
        const leftZone = cupBody.slice(0, Math.max(5, Math.floor(cupBody.length * 0.22)));
        const rimA = Math.max(...leftZone.map((c) => c.high));
        const priorAdv = priorMin > 0 ? ((rimA - priorMin) / priorMin) * 100 : 0;
        if (priorAdv < 20) continue;

        let lowB = Infinity;
        let bIdx = -1;
        for (let i = Math.floor(cupBody.length * 0.15); i < Math.floor(cupBody.length * 0.85); i += 1) {
          if (cupBody[i].low < lowB) {
            lowB = cupBody[i].low;
            bIdx = i;
          }
        }
        if (bIdx <= 0) continue;
        const rightRim = Math.max(...cupBody.slice(-Math.max(5, Math.floor(cupBody.length * 0.22))).map((c) => c.high));
        const cupDepth = rimA > 0 ? ((rimA - lowB) / rimA) * 100 : 0;
        const rimDiff = rimA > 0 ? (Math.abs(rimA - rightRim) / rimA) * 100 : 99;
        if (cupDepth < 12 || cupDepth > 35 || rimDiff > 5) continue;

        const leftRightRatio = (cupBody.length - 1 - bIdx) > 0 ? bIdx / (cupBody.length - 1 - bIdx) : 99;
        if (leftRightRatio < 0.40 || leftRightRatio > 2.50) continue;

        const bottomZone = lowB + 0.25 * (rimA - lowB);
        const dwellCount = cupBody.filter((c) => c.close <= bottomZone).length;
        if (dwellCount < 0.15 * cupBody.length) continue;

        const qFit = quadraticFit(cupBody.map((c) => c.close));
        if (!qFit || qFit.a <= 0 || qFit.r2 < 0.65) continue;

        const hHigh = Math.max(...handleSlice.map((c) => c.high));
        const hLow = Math.min(...handleSlice.map((c) => c.low));
        const hDepth = hHigh > 0 ? ((hHigh - hLow) / hHigh) * 100 : 99;
        const avgCupVol = mean(cupBody.map((c) => finite(c.volume) ?? 0)) ?? Infinity;
        const avgHVol = mean(handleSlice.map((c) => finite(c.volume) ?? 0)) ?? Infinity;
        if (hDepth >= 2 && hDepth <= 10 && hLow >= lowB + 0.50 * (rimA - lowB) && avgHVol <= avgCupVol * 0.75) {
          const cupTrigger = last.close > hHigh && (rvol ?? 0) >= 1.50 && clv >= 75;
          if (cupTrigger || last.close >= hHigh * 0.96) {
            pushMatch({
              strategyKey: 'ADVANCED_CUP_HANDLE',
              strategy: 'Advanced Cup & Handle',
              category: 'Breakout',
              rankPriority: 13,
              stage: cupTrigger ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
              volumeMode: cupTrigger ? 'breakout' : 'pre_breakout',
              pivot: hHigh,
              stopLoss: hLow - 0.25 * (atr14 ?? 0),
              structuralTarget: hHigh + (rightRim - lowB),
              patternQuality: clamp(qFit.r2 * 0.6 + (1 - hDepth / 10) * 0.4, 0.5, 1),
              patternLabel: cupTrigger ? 'Cup & Handle Breakout' : `U-Cup (Quad R² ${qFit.r2})`,
              checks: [
                { pass: true, label: `${cupBody.length}d Cup (-${round(cupDepth, 1)}%, Quadratic R² ${qFit.r2})` },
                { pass: true, label: `${hLen}d Handle (-${round(hDepth, 1)}%) in upper half on low vol` },
                { pass: cupTrigger, label: cupTrigger ? `Breaking handle high ${round(hHigh)}` : `Near handle pivot ${round(hHigh)}` }
              ],
              note: `${round(cupDepth, 0)}% U-shaped Cup (Quad R² ${qFit.r2}) + ${round(hDepth, 1)}% quiet handle.`
            });
            foundCup = true;
            break;
          }
        }
      }
    }
  }

  // =========================================================================
  // 14. HIGH-VOLUME GAP CONTINUATION / EARNINGS GAP (Event momentum)
  // Note: Without point-in-time earnings feed, classified as High-Volume Gap Continuation.
  // =========================================================================
  for (let ago = 2; ago <= 10 && n - 1 - ago >= 61; ago += 1) {
    const gIdx = n - 1 - ago;
    const gBar = clean[gIdx];
    const gPrev = clean[gIdx - 1];
    const gapPct = gPrev.close > 0 ? ((gBar.open - gPrev.close) / gPrev.close) * 100 : 0;
    const gAvgVol20 = mean(clean.slice(gIdx - 20, gIdx).map((c) => finite(c.volume) ?? 0));
    const gRvol = gAvgVol20 > 0 ? (gBar.volume ?? 0) / gAvgVol20 : 0;
    const gClv = ((gBar.close - gBar.low) / Math.max(gBar.high - gBar.low, 0.0001)) * 100;
    const hh60Before = Math.max(...clean.slice(Math.max(0, gIdx - 60), gIdx).map((c) => c.high));
    const gEma50 = ema50Arr[gIdx];
    if (gapPct < 4 || gapPct > 15 || gRvol < 2.50 || gClv < 70 || gBar.close <= hh60Before || (gEma50 != null && gBar.close <= gEma50)) continue;

    const consol = clean.slice(gIdx + 1, n - 1);
    const cLow = Math.min(...consol.map((c) => c.low));
    const cHigh = Math.max(...consol.map((c) => c.high));
    const cRange = cHigh > 0 ? ((cHigh - cLow) / cHigh) * 100 : 99;
    const cAvgVol = mean(consol.map((c) => finite(c.volume) ?? 0)) ?? Infinity;
    const upperHold = cLow >= gBar.low && cLow >= gBar.low + 0.50 * (gBar.high - gBar.low);
    if (upperHold && cAvgVol <= (gBar.volume ?? 0) * 0.50 && cRange <= 10) {
      const pivot = Math.max(gBar.high, cHigh);
      const trigger = last.close > pivot && (rvol ?? 0) >= 1.50 && clv >= 70;
      pushMatch({
        strategyKey: 'GAP_CONTINUATION',
        strategy: 'Earnings / HV Gap Continuation',
        category: 'Event momentum',
        rankPriority: 14,
        stage: trigger ? 'BREAKOUT_CONFIRMED' : 'CONTINUATION',
        volumeMode: trigger ? 'breakout' : 'pre_breakout',
        pivot,
        stopLoss: cLow - 0.30 * (atr14 ?? 0),
        structuralTarget: pivot * 1.15,
        patternLabel: `HV Gap +${round(gapPct, 1)}% (${ago}d shelf)`,
        checks: [
          { pass: true, label: `+${round(gapPct, 1)}% HV Gap ${ago}d ago (${round(gRvol)}x RVOL) · No earnings API` },
          { pass: true, label: `Consolidation held upper 50% (range ${round(cRange, 1)}%, <=50% vol)` },
          { pass: trigger, label: trigger ? `Breaking gap high ${round(pivot)}` : `Tight below ${round(pivot)}` }
        ],
        note: `+${round(gapPct, 1)}% HV gap (${round(gRvol)}x vol) holding upper shelf (unverified earnings flag).`
      });
      break;
    }
  }

  // =========================================================================
  // 15. SECTOR ROTATION LEADER (Relative momentum)
  // =========================================================================
  if (sStat && sStat.percentile >= 75 && sStat.rs20 > 0 && sStat.rs60 > 0
    && sStat.breadth50 >= 60 && sStat.breadth50 > (sStat.breadth50_10d ?? 0)) {
    const stockMomPct = universeContext?.momPct?.get(instrument.symbol) ?? 0;
    if ((rs20 ?? -99) >= 5 && (rs60 ?? -99) >= 10 && (srs20 ?? -99) >= 3 && stockMomPct >= 85
      && ema20 != null && ema50 != null && ema20 > ema50 && aboveLongMa && (d60 ?? 99) <= 7
      && ext20.hh != null && last.close > ext20.hh && (rvol ?? 0) >= 1.40 && clv >= 70 && (ext ?? 9) <= 2.50) {
      pushMatch({
        strategyKey: 'SECTOR_LEADER',
        strategy: 'Sector Rotation Leader',
        category: 'Relative momentum',
        rankPriority: 15,
        stage: 'BREAKOUT_CONFIRMED',
        volumeMode: 'breakout',
        pivot: ext20.hh,
        stopLoss: ext10.ll - 0.25 * (atr14 ?? 0),
        structuralTarget: last.close * 1.15,
        patternLabel: `Top Sector (${round(sStat.percentile, 0)}%ile) Leader`,
        checks: [
          { pass: true, label: `Sector ${sectorKey}: ${round(sStat.percentile, 0)}th% · Breadth ${sStat.breadth50}%` },
          { pass: true, label: `Stock Mom ${round(stockMomPct, 0)}th% · RS20 ${round(rs20, 1)}% · SRS20 ${round(srs20, 1)}%` },
          { pass: true, label: `20D breakout > ${round(ext20.hh)} on ${round(rvol)}x RVOL` }
        ],
        note: `Top-quartile sector leader (${sectorKey}, ${sStat.breadth50}% > 50EMA) breaking 20D high.`
      });
    }
  }

  // =========================================================================
  // ALL-TIME HIGH BREAKOUT + CLEAN RETAINED CLASSICS
  // =========================================================================
  const priorArchiveHigh = Math.max(...clean.slice(0, -1).map((c) => c.high));
  if (priorArchiveHigh > 0 && last.high >= priorArchiveHigh * 0.992 && last.close >= priorArchiveHigh * 0.985
    && preBreakoutClean.score >= STRATEGY_MIN_CLEANLINESS.ALL_TIME_HIGH && bullishTrend) {
    const isFreshRecord = last.close > priorArchiveHigh;
    if (isGreen && clv >= 60 && (r1 ?? 0) >= 0.4 && (r10 == null || r10 <= 20)
      && ema20 != null && ema50 != null && last.close > ema20 && ema20 > ema50 && (rvol ?? 0) >= 1.2) {
      pushMatch({
        strategyKey: 'ALL_TIME_HIGH',
        strategy: 'All-Time High Breakout',
        category: 'Breakout',
        rankPriority: 16,
        stage: isFreshRecord ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
        volumeMode: 'breakout',
        pivot: priorArchiveHigh,
        stopLoss: Math.max(ema20 * 0.985, last.low * 0.98),
        structuralTarget: last.close * 1.15,
        patternLabel: isFreshRecord ? 'New All-Time High' : primaryPattern,
        checks: [
          { pass: true, label: `Clearing recorded ATH ${round(priorArchiveHigh)} (${n} sessions)` },
          { pass: true, label: `Green breakout (${round(rvol)}x vol, ${round(clv, 0)}% CLV)` },
          { pass: true, label: 'Stage-2 EMA20 > EMA50 aligned' }
        ],
        note: `Closing at recorded All-Time High (${round(priorArchiveHigh)}) across ${n} sessions.`
      });
    }
  }

  // Retained: Constant Clean Uptrend, Ascending Triangle, Flat Base, Double Bottom, Rounding Bottom, Candle Reversal
  const aboveEma20Count = ema20 != null ? clean.slice(-40).filter((c, idx) => {
    const e = ema20Arr[n - 40 + idx];
    return e != null && c.close >= e * 0.99;
  }).length : 0;
  if (bullishTrend && compositeClean.r2Long >= 0.72 && compositeClean.efficiencyLong >= 0.38 && compositeClean.jaggedCount === 0
    && baseClean >= STRATEGY_MIN_CLEANLINESS.CONSTANT_UPTREND
    && ema10 != null && ema20 != null && ema50 != null && ema10 > ema20 && ema20 > ema50 && (ema50_15d == null || ema50 > ema50_15d)
    && aboveEma20Count >= 32 && rsi14 != null && rsi14 >= 54 && rsi14 <= 78 && isGreen && clv >= 55) {
    pushMatch({
      strategyKey: 'CONSTANT_UPTREND',
      strategy: 'Constant Clean Uptrend',
      category: 'Confirmation',
      rankPriority: 17,
      stage: 'CONTINUATION',
      volumeMode: 'breakout',
      stopLoss: Math.min(ema20, last.low * 0.985),
      structuralTarget: last.close * 1.12,
      patternLabel: primaryPattern,
      checks: [
        { pass: true, label: `Smooth curve R² ${compositeClean.r2Long} (Clean ${baseClean}%)` },
        { pass: true, label: `${aboveEma20Count}/40 sessions held above EMA20` },
        { pass: true, label: 'Stacked rising EMA10 > EMA20 > EMA50' }
      ],
      note: `Ultra-clean steady staircase (R² ${compositeClean.r2Long}, ${aboveEma20Count}/40d above EMA20).`
    });
  }

  // Ascending Triangle / Double Bottom (Retained)
  if (swings.highs.length >= 2 && swings.lows.length >= 2 && preBreakoutClean.score >= STRATEGY_MIN_CLEANLINESS.ASCENDING_TRIANGLE && bullishTrend && ema50 != null && last.close > ema50) {
    const h2 = swings.highs.slice(-3);
    const l2 = swings.lows.slice(-3);
    const lSlope = linearSlopePct(l2);
    const flatTop = Math.abs(h2.at(-1).price - h2.at(-2).price) / h2.at(-1).price <= 0.018;
    const topCeil = Math.max(...h2.map((p) => p.price));
    if (flatTop && lSlope >= 0.14 && last.close >= topCeil * 0.96 && ema20 != null && last.close > ema20 && isGreen && clv >= 55) {
      pushMatch({
        strategyKey: 'ASCENDING_TRIANGLE',
        strategy: 'Ascending Triangle',
        category: 'Breakout',
        rankPriority: 18,
        stage: last.close > topCeil ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
        volumeMode: last.close > topCeil ? 'breakout' : 'pre_breakout',
        pivot: topCeil,
        stopLoss: l2.at(-1).price * 0.99,
        structuralTarget: topCeil + (topCeil - l2[0].price),
        patternLabel: primaryPattern,
        checks: [
          { pass: true, label: `Flat resistance ~${round(topCeil)} with rising higher lows` },
          { pass: true, label: 'Stage-2 EMA20/EMA50 alignment' }
        ],
        note: `Horizontal ceiling ~${round(topCeil)} squeezed upward by rising lows.`
      });
    }
  }

  if (swings.lows.length >= 2) {
    const b2 = swings.lows.at(-1);
    const b1 = swings.lows.at(-2);
    const gap = b2.idx - b1.idx;
    const lowsMatchPct = b1.price > 0 ? Math.abs(b2.price - b1.price) / b1.price * 100 : 99;
    if (gap >= 10 && gap <= 65 && lowsMatchPct <= 3.2) {
      const subWin = clean.slice(-Math.min(120, n));
      const neckHigh = Math.max(...subWin.slice(b1.idx, b2.idx + 1).map((c) => c.high));
      if (last.close >= b2.price * 1.03 && last.close >= neckHigh * 0.94 && ema20 != null && last.close >= ema20 && isGreen && clv >= 58) {
        const floor = Math.min(b1.price, b2.price);
        pushMatch({
          strategyKey: 'DOUBLE_BOTTOM',
          strategy: 'Double Bottom',
          category: 'Reversal',
          rankPriority: 19,
          stage: last.close > neckHigh ? 'BREAKOUT_CONFIRMED' : 'BREAKOUT_READY',
          volumeMode: 'breakout',
          pivot: neckHigh,
          stopLoss: floor * 0.988,
          structuralTarget: neckHigh + (neckHigh - floor),
          patternLabel: patterns[0]?.label ?? 'Double Bottom W',
          checks: [
            { pass: true, label: `Double Bottom W-lows ${round(b1.price)} / ${round(b2.price)}` },
            { pass: true, label: `Lifting toward/past ${round(neckHigh)} neckline` }
          ],
          note: `W-double floor near ${round(floor)} pushing toward ${round(neckHigh)} neckline.`
        });
      }
    }
  }

  // Experimental / Classic: Rounding Bottom & Candlestick Reversal
  const bowlWin = clean.slice(-Math.min(130, n));
  if (bowlWin.length >= 65) {
    const bn = bowlWin.length;
    const leftEnd = Math.floor(bn * 0.35);
    const midEnd = Math.floor(bn * 0.78);
    const leftRimHigh = Math.max(...bowlWin.slice(0, leftEnd).map((c) => c.high));
    let troughLow = Infinity;
    let troughIdx = -1;
    for (let i = Math.floor(bn * 0.2); i < bn - 8; i += 1) {
      if (bowlWin[i].low < troughLow) { troughLow = bowlWin[i].low; troughIdx = i; }
    }
    const priorDrop = leftRimHigh > 0 && troughLow < Infinity ? ((leftRimHigh - troughLow) / leftRimHigh) * 100 : 0;
    const offBottom = troughLow > 0 ? ((last.close - troughLow) / troughLow) * 100 : 0;
    const barsSinceBot = troughIdx >= 0 ? (bn - 1 - troughIdx) : 0;
    const midAvg = mean(bowlWin.slice(leftEnd, midEnd).map((c) => c.close)) ?? 0;
    const rightAvg = mean(bowlWin.slice(-10).map((c) => c.close)) ?? 0;
    if (priorDrop >= 16 && barsSinceBot >= 10 && offBottom >= 6 && offBottom <= 48 && rightAvg > midAvg * 1.03
      && ema20 != null && ema50 != null && last.close > ema20 && ema20 >= ema50 * 0.985 && (ema20_5d == null || ema20 > ema20_5d)
      && rsi14 != null && rsi14 >= 50 && rsi14 <= 74 && isGreen && clv >= 65 && (rvol ?? 0) >= 1.15) {
      pushMatch({
        strategyKey: 'ROUNDING_BOTTOM',
        strategy: 'Rounding Bottom Uptrend',
        category: 'Reversal',
        rankPriority: 20,
        stage: last.close >= leftRimHigh ? 'BREAKOUT_CONFIRMED' : 'DEVELOPING',
        volumeMode: 'pre_breakout',
        pivot: leftRimHigh,
        stopLoss: Math.min(ema20, last.low * 0.985),
        structuralTarget: leftRimHigh + (leftRimHigh - troughLow) * 0.5,
        patternLabel: patterns[0]?.label ?? 'Rounding U-Base',
        checks: [
          { pass: true, label: `Rounded base after -${round(priorDrop, 0)}% decline` },
          { pass: true, label: `+${round(offBottom, 1)}% off bottom above rising EMA20` }
        ],
        note: `Bottomed at ${round(troughLow)} and turned into Stage-2 uptrend toward ${round(leftRimHigh)}.`,
        extraMetrics: { offBottomPct: round(offBottom, 1) }
      });
    }
  }

  const hasRevCandle = patterns.some((p) => ['ENGULFING', 'HAMMER', 'MORNING_STAR', 'PIERCING'].includes(p.key));
  const nearSupport = (ema50 != null && Math.abs((last.low - ema50) / ema50) <= 0.035)
    || (ema20 != null && Math.abs((last.low - ema20) / ema20) <= 0.025)
    || (ext60.ll > 0 && last.low <= ext60.ll * 1.06);
  const priorPullback = r5 != null && r5 <= 1.5 && ((closes.at(-6) < closes.at(-15)) || (rsiPrev3 != null && rsiPrev3 <= 48));
  if (hasRevCandle && (priorPullback || nearSupport) && rsi14 != null && rsi14 >= 36 && rsi14 <= 60 && clv >= 64 && (rvol ?? 0) >= 1.15) {
    pushMatch({
      strategyKey: 'CANDLE_REVERSAL',
      strategy: 'Candlestick Bottom Reversal',
      category: 'Confirmation',
      rankPriority: 21,
      stage: 'BREAKOUT_READY',
      volumeMode: 'breakout',
      stopLoss: Math.min(last.low, prev.low) * 0.992,
      structuralTarget: last.close * 1.10,
      patternLabel: primaryPattern,
      checks: [
        { pass: true, label: primaryPattern },
        { pass: true, label: `Reversing off support (${round(rvol)}x RVOL, ${round(clv, 0)}% CLV)` }
      ],
      note: `${primaryPattern} reversing cleanly off MA/swing support.`
    });
  }

  return {
    matches,
    snapshot: {
      symbol: instrument.symbol,
      displayName: instrument.display_name ?? instrument.displayName ?? instrument.symbol,
      sector: sectorKey,
      patterns,
      indicators: baseIndicators,
      matches
    }
  };
}

function ext22High(candles, n = 22) {
  const slice = candles.slice(-n);
  return slice.length ? Math.max(...slice.map((c) => c.high)) : null;
}

function fallbackScoreCandidate({ snap, stage, checksPassRatio, stopLoss, structuralTarget, isReversal }) {
  const entry = snap.close;
  const sl = stopLoss != null && stopLoss < entry ? stopLoss : entry - Math.max(snap.atr14 ?? entry * 0.025, entry * 0.015);
  const risk = Math.max(entry - sl, entry * 0.005);
  const target1 = entry + 1.5 * risk;
  const target2 = entry + 2.5 * risk;
  const target3 = entry + 4.0 * risk;
  const sTarget = structuralTarget && structuralTarget > entry ? structuralTarget : target2;
  const rr = (sTarget - entry) / risk;
  const trendPts = isReversal ? 11 : ((snap.close > (snap.ema20 ?? Infinity) ? 4 : 0) + ((snap.ema20 ?? 0) > (snap.ema50 ?? Infinity) ? 5 : 0) + 4);
  const volPts = Math.min(15, 7 + clip01(((snap.rvol ?? 1) - 1) / 1.5) * 8);
  const totalScore = Math.round(clamp(12 + volPts + checksPassRatio * 20 + trendPts + 6 + 6 + 6, 0, 100));
  return {
    totalScore,
    classification: totalScore >= 75 ? 'TRADE_READY' : totalScore >= 65 ? 'WATCHLIST' : 'RADAR',
    stage,
    scoreBreakdown: null,
    levels: {
      entry: round(entry),
      stopLoss: round(sl),
      target1: round(target1),
      target2: round(target2),
      target3: round(target3),
      structuralTarget: round(sTarget),
      chandelierStop: round(snap.chandelierStop),
      riskPct: round((risk / entry) * 100),
      riskInAtr: snap.atr14 && snap.atr14 > 0 ? round(risk / snap.atr14) : 1,
      rr: round(rr)
    },
    sectorContext: null,
    percentiles: null
  };
}

export const BUY_STRATEGY_CATALOG = [
  { key: 'ADVANCED_VCP', label: '1. Advanced VCP', category: 'Pre-breakout', tier: 'Core' },
  { key: 'RS_NEW_HIGH', label: '2. RS New High', category: 'Early leadership', tier: 'Core' },
  { key: 'STAGE_2_BREAKOUT', label: '3. Stage 2 Breakout', category: 'Trend initiation', tier: 'Core' },
  { key: 'EMA20_PULLBACK', label: '4. EMA20 Low-Vol Pullback', category: 'Continuation', tier: 'Core' },
  { key: 'BREAKOUT_RETEST', label: '5. Breakout Retest', category: 'Continuation', tier: 'Core' },
  { key: 'POCKET_PIVOT', label: '6. Pocket Pivot Accumulation', category: 'Early momentum', tier: 'Core' },
  { key: 'POWER_PLAY', label: '7. Power Play / HTF', category: 'Explosive momentum', tier: 'Core' },
  { key: 'DARVAS_BOX', label: '8. Enhanced Darvas Box', category: 'Breakout', tier: 'Core' },
  { key: 'TIGHT_CLOSE', label: '9. Tight Close Accumulation', category: 'Pre-breakout', tier: 'Core' },
  { key: 'BB_KC_SQUEEZE', label: '10. BB–Keltner Squeeze', category: 'Volatility expansion', tier: 'Core' },
  { key: 'UNDERCUT_RALLY', label: '11. Undercut and Rally', category: 'Reversal', tier: 'Core' },
  { key: 'FAILED_BREAKDOWN', label: '12. Failed Breakdown Reclaim', category: 'Reversal', tier: 'Core' },
  { key: 'ADVANCED_CUP_HANDLE', label: '13. Advanced Cup & Handle', category: 'Breakout', tier: 'Core' },
  { key: 'GAP_CONTINUATION', label: '14. Gap Continuation', category: 'Event momentum', tier: 'Core' },
  { key: 'SECTOR_LEADER', label: '15. Sector Rotation Leader', category: 'Relative momentum', tier: 'Core' },
  { key: 'ALL_TIME_HIGH', label: 'All-Time High Breakout', category: 'Breakout', tier: 'Bonus' },
  { key: 'CONSTANT_UPTREND', label: 'Constant Clean Uptrend', category: 'Confirmation', tier: 'Retained' },
  { key: 'ASCENDING_TRIANGLE', label: 'Ascending Triangle', category: 'Breakout', tier: 'Retained' },
  { key: 'DOUBLE_BOTTOM', label: 'Double Bottom', category: 'Reversal', tier: 'Retained' },
  { key: 'ROUNDING_BOTTOM', label: 'Rounding Bottom Uptrend', category: 'Reversal', tier: 'Experimental' },
  { key: 'CANDLE_REVERSAL', label: 'Candlestick Reversal', category: 'Confirmation', tier: 'Confirmation' }
];

/**
 * Scans the entire mapped equity universe using two-pass cross-sectional context
 * (Market regime + 22 NSE sector rotation rankings + 100-pt quantitative scoring).
 */
export function scanDailyStrategiesUniverse({
  instruments = [],
  candlesByKey = new Map(),
  benchmarkCandles = [],
  historyStartDate = null,
  perStrategyLimit = 18,
  topAllLimit = 24,
  minTurnoverRupees = 20_000_000,
  minCleanliness = 'auto',
  minQuantScore = 65,
  strictEligibility = false,
  scannedAt = Date.now()
} = {}) {
  const isAutoClean = minCleanliness === 'auto' || minCleanliness == null || minCleanliness === '';
  const explicitMinClean = isAutoClean ? null : Number(minCleanliness);
  const universeContext = computeUniverseContext({ instruments, candlesByKey, benchmarkCandles });
  const allMatches = [];
  let evaluated = 0;

  for (const instrument of instruments) {
    const key = instrument.instrument_key ?? instrument.instrumentKey;
    const candles = candlesByKey.get(key);
    if (!key || !candles?.length) continue;
    evaluated += 1;
    const { matches } = evaluateDailyStrategies(instrument, candles, {
      benchmarkCandles,
      universeContext,
      minTurnoverRupees,
      strictEligibility
    });
    for (const m of matches) {
      const cleanScore = m.indicators?.cleanliness ?? 0;
      const cleanThreshold = explicitMinClean != null && Number.isFinite(explicitMinClean)
        ? explicitMinClean
        : (m.indicators?.minCleanRequired ?? STRATEGY_MIN_CLEANLINESS[m.strategyKey] ?? 40);
      if (cleanScore >= cleanThreshold && m.quantScore >= minQuantScore) {
        allMatches.push(m);
      }
    }
  }

  const byRank = (a, b) => (b.quantScore ?? 0) - (a.quantScore ?? 0) || (a.rankPriority ?? 99) - (b.rankPriority ?? 99);
  const byStrategy = {};
  const counts = {};
  const combinedPool = [];
  const seenUid = new Set();

  for (const def of BUY_STRATEGY_CATALOG) {
    const list = allMatches.filter((m) => m.strategyKey === def.key).sort(byRank);
    counts[def.key] = list.length;
    byStrategy[def.key] = list.slice(0, perStrategyLimit);
    for (const item of byStrategy[def.key].slice(0, 4)) {
      const uid = `${item.strategyKey}:${item.symbol}`;
      if (!seenUid.has(uid)) {
        seenUid.add(uid);
        combinedPool.push(item);
      }
    }
  }
  combinedPool.sort(byRank);

  const topAll = [];
  const seenSymbols = new Set();
  for (const item of combinedPool) {
    if (seenSymbols.has(item.symbol)) continue;
    seenSymbols.add(item.symbol);
    topAll.push(item);
    if (topAll.length >= topAllLimit) break;
  }

  const topSectors = [...universeContext.sectorStats.values()]
    .sort((a, b) => b.percentile - a.percentile)
    .slice(0, 6);

  let latestCandleDate = String(benchmarkCandles.at(-1)?.timestamp ?? allMatches[0]?.indicators?.date ?? '').slice(0, 10) || null;
  if (!latestCandleDate) {
    for (const series of candlesByKey.values()) {
      const d = String(series?.at(-1)?.timestamp ?? '').slice(0, 10);
      if (d && (!latestCandleDate || d > latestCandleDate)) latestCandleDate = d;
    }
  }

  const ipo = scanIpoUniverse({
    instruments,
    candlesByKey,
    historyStartDate,
    minTurnoverRupees,
    minCleanliness,
    minQuantScore,
    extraMatches: allMatches,
    scannedAt
  });

  return {
    scannedAt,
    side: 'BUY_ONLY',
    latestCandleDate,
    evaluated,
    totalHits: allMatches.length,
    marketBreadth50: universeContext.marketBreadth50,
    marketScore: universeContext.marketScore,
    topSectors,
    catalog: BUY_STRATEGY_CATALOG,
    counts,
    topAll,
    byStrategy,
    ipo
  };
}
