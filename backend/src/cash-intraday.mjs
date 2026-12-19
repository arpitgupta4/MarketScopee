function finite(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function round(value, digits = 2) {
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
}

function pctChange(current, base) {
  if (current == null || base == null || base <= 0) return null;
  return ((current - base) / base) * 100;
}

function median(values) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length & 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeEma(values, period) {
  if (values.length < period) {
    if (!values.length) return null;
    const mult = 2 / (period + 1);
    return values.slice(1).reduce((prev, val) => val * mult + prev * (1 - mult), values[0]);
  }
  const seed = values.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
  const mult = 2 / (period + 1);
  return values.slice(period).reduce((prev, val) => val * mult + prev * (1 - mult), seed);
}

function computeRsi(closes, period = 14) {
  if (closes.length <= period) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

/**
 * Analyzes live 5-minute intraday OHLCV candles for ORB (first 15m), 5m EMA9/EMA20, RSI14,
 * 5m volume spike (vs session median bar volume), 15m burst momentum, and ATR/swing stop + R:R targets.
 */
export function analyzeFiveMinuteCandles(candles = [], { ltp = null, vwap = null, side = 'LONG' } = {}) {
  const valid = (candles ?? []).filter((c) => finite(c?.close) > 0 && finite(c?.open) > 0 && finite(c?.high) > 0 && finite(c?.low) > 0);
  if (valid.length < 3) {
    return { available: false, barCount: valid.length, bars5m: [] };
  }

  const closes = valid.map((c) => Number(c.close));
  const lastBar = valid.at(-1);
  const currentPrice = finite(ltp) ?? lastBar.close;

  // 15-min Opening Range Breakout = first three 5m candles (09:15, 09:20, 09:25)
  const orbSlice = valid.slice(0, Math.min(3, valid.length));
  const orbHigh = Math.max(...orbSlice.map((c) => Number(c.high)));
  const orbLow = Math.min(...orbSlice.map((c) => Number(c.low)));
  const orbState = currentPrice > orbHigh
    ? 'ABOVE_ORB'
    : currentPrice < orbLow
      ? 'BELOW_ORB'
      : 'INSIDE_ORB';
  const freshOrbBreakUp = valid.length > 3
    && currentPrice > orbHigh
    && valid.slice(-4, -1).some((c) => Number(c.close) <= orbHigh);
  const freshOrbBreakDown = valid.length > 3
    && currentPrice < orbLow
    && valid.slice(-4, -1).some((c) => Number(c.close) >= orbLow);

  const ema9 = computeEma(closes, 9);
  const ema20 = computeEma(closes, 20);
  const rsi5m = computeRsi(closes, 14);
  const trend5m = ema9 != null && ema20 != null
    ? (currentPrice > ema9 && ema9 > ema20 ? 'UPTREND' : currentPrice < ema9 && ema9 < ema20 ? 'DOWNTREND' : 'MIXED')
    : 'MIXED';

  // Skip first 09:15 opening auction bar when computing baseline 5m bar volume
  const baselineSlice = valid.length > 4 ? valid.slice(1, -1) : valid.slice(0, -1);
  const baselineVol = median(baselineSlice.map((c) => finite(c.volume) ?? 0).filter((v) => v > 0));
  const recentVols = valid.slice(-2).map((c) => finite(c.volume) ?? 0);
  const peakRecentVol = Math.max(...recentVols, 0);
  const volSpike5m = baselineVol && baselineVol > 0 ? peakRecentVol / baselineVol : null;

  const ref15mOpen = valid[Math.max(0, valid.length - 3)].open;
  const ret15m = pctChange(currentPrice, ref15mOpen);
  const ret5m = pctChange(currentPrice, lastBar.open);

  // Recent 6-bar range compression (flag tightness before breakout)
  const flagSlice = valid.slice(-Math.min(6, valid.length));
  const flagHigh = Math.max(...flagSlice.map((c) => Number(c.high)));
  const flagLow = Math.min(...flagSlice.map((c) => Number(c.low)));
  const flagRangePct = flagLow > 0 ? ((flagHigh - flagLow) / flagLow) * 100 : null;

  // Compute running cumulative intraday VWAP series for 5m chart overlay
  let cumPV = 0;
  let cumVol = 0;
  const enrichedBars = valid.map((c) => {
    const vol = Math.max(finite(c.volume) ?? 0, 0);
    const typ = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
    cumPV += typ * vol;
    cumVol += vol;
    return {
      t: String(c.timestamp).slice(11, 16) || String(c.timestamp),
      o: round(Number(c.open)),
      h: round(Number(c.high)),
      l: round(Number(c.low)),
      c: round(Number(c.close)),
      v: vol,
      vwap: cumVol > 0 ? round(cumPV / cumVol) : round(typ)
    };
  });

  // Practical structural 5m Stop & 1.5R / 2.5R targets
  const swingLow5m = Math.min(...valid.slice(-Math.min(4, valid.length)).map((c) => Number(c.low)));
  const swingHigh5m = Math.max(...valid.slice(-Math.min(4, valid.length)).map((c) => Number(c.high)));
  const vwapPrice = finite(vwap) ?? enrichedBars.at(-1)?.vwap ?? currentPrice;
  const stop5m = side === 'SHORT'
    ? round(Math.min(Math.max(swingHigh5m * 1.001, vwapPrice * 1.001), currentPrice * 1.022), 2)
    : round(Math.max(Math.min(swingLow5m * 0.999, vwapPrice * 0.999), currentPrice * 0.978), 2);
  const risk = Math.max(Math.abs(currentPrice - (stop5m ?? currentPrice)), currentPrice * 0.004);
  const target1 = round(side === 'SHORT' ? currentPrice - risk * 1.5 : currentPrice + risk * 1.5, 2);
  const target2 = round(side === 'SHORT' ? currentPrice - risk * 2.5 : currentPrice + risk * 2.5, 2);
  const riskPct = round((risk / currentPrice) * 100, 2);

  return {
    available: true,
    barCount: valid.length,
    orbHigh: round(orbHigh),
    orbLow: round(orbLow),
    orbState,
    freshOrbBreakUp,
    freshOrbBreakDown,
    ema9: round(ema9),
    ema20: round(ema20),
    rsi5m: round(rsi5m, 1),
    trend5m,
    volSpike5m: round(volSpike5m),
    ret5m: round(ret5m),
    ret15m: round(ret15m),
    flagRangePct: round(flagRangePct),
    stop5m,
    target1,
    target2,
    riskPct,
    bars5m: enrichedBars.slice(-40)
  };
}

const minMedianTurnover = Number(process.env.CASH_INTRADAY_MIN_MEDIAN_TURNOVER ?? 20_000_000); // ₹2 Cr
const minIntradayTurnover = Number(process.env.CASH_INTRADAY_MIN_VALUE ?? 50_000_000); // ₹5 Cr

/**
 * Evaluates one stock's live full quote + previous tick + daily baseline across 4 focused intraday strategies.
 */
export function analyzeCashIntradayQuote({
  symbol,
  displayName,
  instrumentKey,
  businessTheme = '',
  businessSpecialization = '',
  quote,
  prevQuote = null,
  level = null,
  benchmarkChange = null,
  sessionFraction = 1,
  nowMs = Date.now()
}) {
  const ltp = finite(quote?.last_price ?? quote?.lastPrice);
  const open = finite(quote?.ohlc?.open);
  const high = finite(quote?.ohlc?.high);
  const low = finite(quote?.ohlc?.low);
  const prevClose = finite(quote?.prev_close_price ?? quote?.cp ?? quote?.ohlc?.close ?? level?.previousClose);
  const vwap = finite(quote?.average_price) ?? ltp;
  const volume = finite(quote?.volume ?? quote?.ohlc?.volume) ?? 0;

  if (!ltp || ltp <= 0 || !open || open <= 0 || !high || !low || high <= 0 || low <= 0) {
    return { eligible: false, symbol, instrumentKey, signal: 'Quote incomplete', score: 0, rankScore: 0 };
  }

  const effectiveHigh = Math.max(high, open, ltp);
  const effectiveLow = Math.min(low, open, ltp);
  const range = effectiveHigh - effectiveLow;
  const rangePosition = range > 0 ? ((ltp - effectiveLow) / range) * 100 : 50;
  const dayRangePct = effectiveLow > 0 ? (range / effectiveLow) * 100 : 0;
  const distFromHighPct = effectiveHigh > 0 ? ((effectiveHigh - ltp) / effectiveHigh) * 100 : 99;
  const distFromLowPct = effectiveLow > 0 ? ((ltp - effectiveLow) / effectiveLow) * 100 : 99;

  const changePct = pctChange(ltp, prevClose);
  const openChangePct = pctChange(ltp, open);
  const vwapSpreadPct = pctChange(ltp, vwap);
  const effectiveFraction = Number.isFinite(sessionFraction) && sessionFraction > 0 && sessionFraction < 1
    ? Math.max(sessionFraction, 0.12)
    : 1;
  const projectedVolume = volume / effectiveFraction;
  const medianVol = finite(level?.medianVolume);
  const volumeRatio = medianVol && medianVol > 0 ? projectedVolume / medianVol : null;
  const tradedValue = volume * (vwap || ltp);
  const medianTurnover = finite(level?.medianTurnover);
  const hasBaseline = medianTurnover != null;
  const liquid = (!hasBaseline || medianTurnover >= minMedianTurnover) && tradedValue >= minIntradayTurnover;

  const prevLast = finite(prevQuote?.lastPrice ?? prevQuote?.last_price);
  const prevAgeMs = prevQuote?.receivedAt ? nowMs - Number(prevQuote.receivedAt) : null;
  const recentPrev = prevLast != null && prevLast > 0 && (prevAgeMs == null || (prevAgeMs > 0 && prevAgeMs <= 25 * 60_000));
  const tickMovePct = recentPrev ? pctChange(ltp, prevLast) : null;

  const buyQty = finite(quote?.total_buy_quantity) ?? 0;
  const sellQty = finite(quote?.total_sell_quantity) ?? 0;
  const bookTotal = buyQty + sellQty;
  const buyRatio = bookTotal > 0 ? buyQty / bookTotal : null;
  const relativeChange = benchmarkChange != null && changePct != null ? changePct - benchmarkChange : null;

  const notOverextended = changePct != null && Math.abs(changePct) <= 11;
  const activeExpansion = dayRangePct >= 1.3;
  const strongLongRvol = volumeRatio == null ? tradedValue >= 100_000_000 : volumeRatio >= 1.5;
  const strongShortRvol = volumeRatio == null ? tradedValue >= 100_000_000 : volumeRatio >= 1.8;

  // 1. Fresh Day's High Breakout
  const hodChecks = [
    { pass: distFromHighPct <= 0.35 && rangePosition >= 92, label: 'At Day High (HOD)' },
    { pass: openChangePct != null && openChangePct >= 0.8 && (changePct ?? 0) >= 1.0, label: 'Green open drive' },
    { pass: vwapSpreadPct != null && vwapSpreadPct >= 0.15 && vwapSpreadPct <= 4.0, label: 'Above VWAP' },
    { pass: strongLongRvol, label: 'High RVOL pace' },
    { pass: (relativeChange == null || relativeChange >= 0.5) && (tickMovePct == null || tickMovePct >= 0), label: 'Outperforming Nifty' }
  ];
  const hodScore = hodChecks.filter((c) => c.pass).length;
  const isHodBreakout = hodScore >= 4 && hodChecks[0].pass && hodChecks[1].pass && hodChecks[2].pass;

  // 2. Sudden Pump
  const burstDetected = tickMovePct != null && tickMovePct >= 0.7 && (vwapSpreadPct ?? 0) > 0.2 && rangePosition >= 78;
  const impulseDetected = (volumeRatio ?? 0) >= 2.5 && (openChangePct ?? 0) >= 1.5 && (vwapSpreadPct ?? 0) >= 0.5 && (vwapSpreadPct ?? 0) <= 4.5 && rangePosition >= 80 && tradedValue >= 80_000_000;
  const pumpChecks = [
    { pass: burstDetected || impulseDetected, label: burstDetected ? `Burst +${round(tickMovePct, 1)}%` : 'Explosive impulse' },
    { pass: (openChangePct ?? 0) >= 1.2 && (changePct ?? 0) >= 1.5, label: 'Strong price thrust' },
    { pass: vwapSpreadPct != null && vwapSpreadPct >= 0.35 && vwapSpreadPct <= 4.5, label: 'Cleanly above VWAP' },
    { pass: volumeRatio == null ? tradedValue >= 100_000_000 : volumeRatio >= 2.0, label: 'Surge RVOL >= 2x' },
    { pass: rangePosition >= 80 && (buyRatio == null || buyRatio >= 0.45), label: 'Upper-range hold' }
  ];
  const pumpScore = pumpChecks.filter((c) => c.pass).length;
  const isSuddenPump = (burstDetected || impulseDetected) && pumpScore >= 4;

  // 3. VWAP Pullback
  const pullbackChecks = [
    { pass: (changePct ?? 0) >= 1.2 && (openChangePct ?? 0) >= 0.35, label: 'Intraday uptrend' },
    { pass: vwapSpreadPct != null && vwapSpreadPct >= -0.2 && vwapSpreadPct <= 0.75, label: 'Coiled at VWAP' },
    { pass: rangePosition >= 55 && ltp >= open, label: 'Holding above open' },
    { pass: volumeRatio == null ? tradedValue >= 80_000_000 : volumeRatio >= 1.4, label: 'Active RVOL' },
    { pass: relativeChange == null || relativeChange >= 0.4, label: 'Positive RS' }
  ];
  const pullbackScore = pullbackChecks.filter((c) => c.pass).length;
  const isVwapPullback = pullbackScore === 5 || (pullbackScore >= 4 && pullbackChecks[1].pass && pullbackChecks[0].pass);

  // 4. Fresh Day's Low Breakdown
  const lodChecks = [
    { pass: distFromLowPct <= 0.35 && rangePosition <= 8, label: 'At Day Low (LOD)' },
    { pass: openChangePct != null && openChangePct <= -1.0 && (changePct ?? 0) <= -1.2, label: 'Bearish open breakdown' },
    { pass: vwapSpreadPct != null && vwapSpreadPct <= -0.25 && vwapSpreadPct >= -4.0, label: 'Rejected below VWAP' },
    { pass: strongShortRvol, label: 'Heavy sell RVOL' },
    { pass: relativeChange == null || relativeChange <= -0.5, label: 'Underperforming Nifty' }
  ];
  const lodScore = lodChecks.filter((c) => c.pass).length;
  const isLodBreakdown = lodScore >= 4 && lodChecks[0].pass && lodChecks[1].pass && lodChecks[2].pass;

  let setup = null;
  if (isSuddenPump && (!isHodBreakout || burstDetected)) {
    setup = { side: 'LONG', strategyKey: 'SUDDEN_PUMP', signal: 'Sudden Pump', strategy: 'Sudden Pump', score: pumpScore, checks: pumpChecks };
  } else if (isHodBreakout) {
    setup = { side: 'LONG', strategyKey: 'HOD_BREAKOUT', signal: 'Fresh HOD Breakout', strategy: 'Fresh HOD Breakout', score: hodScore, checks: hodChecks };
  } else if (isSuddenPump) {
    setup = { side: 'LONG', strategyKey: 'SUDDEN_PUMP', signal: 'Sudden Pump', strategy: 'Sudden Pump', score: pumpScore, checks: pumpChecks };
  } else if (isVwapPullback) {
    setup = { side: 'LONG', strategyKey: 'VWAP_PULLBACK', signal: 'VWAP Pullback', strategy: 'VWAP Pullback', score: pullbackScore, checks: pullbackChecks };
  } else if (isLodBreakdown) {
    setup = { side: 'SHORT', strategyKey: 'LOD_BREAKDOWN', signal: 'Fresh LOD Breakdown', strategy: 'Fresh LOD Breakdown', score: lodScore, checks: lodChecks };
  }

  const eligible = Boolean(setup && liquid && activeExpansion && notOverextended);
  if (!eligible) {
    return {
      eligible: false,
      symbol,
      instrumentKey,
      changePct: round(changePct),
      signal: 'No intraday setup',
      score: Math.max(hodScore, pumpScore, pullbackScore, lodScore),
      rankScore: 0
    };
  }

  const rvolScore = Math.min(volumeRatio ?? 1.5, 6) * 5.5;
  const turnoverCr = tradedValue / 10_000_000;
  const liquidityScore = Math.min(Math.log10(Math.max(turnoverCr, 1)) * 6, 15);
  const convictionScore = setup.side === 'LONG' ? rangePosition * 0.2 : (100 - rangePosition) * 0.2;
  const rsScore = Math.min(Math.abs(relativeChange ?? 0) * 1.4, 8);
  const burstBonus = burstDetected ? 10 : isHodBreakout ? 5 : 0;
  const rankScore = round(setup.score * 14 + rvolScore + liquidityScore + convictionScore + rsScore + burstBonus, 2);

  const stopRef = setup.side === 'LONG'
    ? round(Math.max(effectiveLow, Math.min(vwap ?? ltp, open ?? ltp) * 0.997), 2)
    : round(Math.min(effectiveHigh, Math.max(vwap ?? ltp, open ?? ltp) * 1.003), 2);
  const reason = setup.checks.filter((c) => c.pass).map((c) => c.label).join(' · ');

  return {
    eligible: true,
    symbol,
    displayName,
    instrumentKey,
    businessTheme,
    businessSpecialization,
    side: setup.side,
    strategyKey: setup.strategyKey,
    signal: setup.signal,
    strategy: setup.strategy,
    confidence: setup.score >= 5 ? 'Higher' : 'Moderate',
    score: setup.score,
    rankScore,
    reason,
    metrics: {
      ltp: round(ltp),
      open: round(open),
      high: round(effectiveHigh),
      low: round(effectiveLow),
      prevClose: round(prevClose),
      vwap: round(vwap),
      stopRef,
      changePct: round(changePct),
      openChangePct: round(openChangePct),
      vwapSpreadPct: round(vwapSpreadPct),
      distFromHighPct: round(distFromHighPct),
      tickMovePct: round(tickMovePct),
      rangePosition: round(rangePosition, 1),
      dayRangePct: round(dayRangePct),
      volumeRatio: round(volumeRatio),
      tradedValueCrores: round(turnoverCr),
      buyRatio: buyRatio == null ? null : round(buyRatio * 100, 1),
      relativeChange: round(relativeChange)
    }
  };
}

/**
 * Enriches an eligible intraday candidate with live 5-minute candle confirmations (ORB, EMA9/20, RSI, VolSpike, 15m thrust, R:R targets).
 */
export function enrichCandidateWithFiveMinute(candidate, candles5m = []) {
  if (!candidate?.eligible) return candidate;
  const f = analyzeFiveMinuteCandles(candles5m, {
    ltp: candidate.metrics?.ltp,
    vwap: candidate.metrics?.vwap,
    side: candidate.side
  });
  if (!f.available) return candidate;

  let bonus = 0;
  const extras = [];
  if (candidate.side === 'LONG') {
    if (f.orbState === 'ABOVE_ORB') { bonus += 4; extras.push(f.freshOrbBreakUp ? 'Fresh 15m ORB' : 'Above 15m ORB'); }
    else if (f.orbState === 'BELOW_ORB') bonus -= 6;
    if (f.trend5m === 'UPTREND') { bonus += 4; extras.push('5m EMA9>20'); }
    else if (f.trend5m === 'DOWNTREND') bonus -= 6;
    if ((f.volSpike5m ?? 0) >= 2.0) { bonus += 4; extras.push(`5m Vol ${f.volSpike5m}×`); }
    if ((f.ret15m ?? 0) >= 0.8 && (f.volSpike5m ?? 0) >= 1.8) bonus += 4;
    if ((f.rsi5m ?? 50) > 84) bonus -= 4;
  } else {
    if (f.orbState === 'BELOW_ORB') { bonus += 4; extras.push(f.freshOrbBreakDown ? 'Fresh ORB break' : 'Below 15m ORB'); }
    else if (f.orbState === 'ABOVE_ORB') bonus -= 6;
    if (f.trend5m === 'DOWNTREND') { bonus += 4; extras.push('5m EMA9<20'); }
    if ((f.volSpike5m ?? 0) >= 2.0) { bonus += 4; extras.push(`5m Vol ${f.volSpike5m}×`); }
  }

  // Upgrade to Sudden Pump dynamically if the 5-min tape itself shows an active 15m thrust + 5m volume spike.
  let strategyKey = candidate.strategyKey;
  let strategy = candidate.strategy;
  let signal = candidate.signal;
  if (candidate.side === 'LONG' && (f.ret15m ?? 0) >= 1.1 && (f.volSpike5m ?? 0) >= 2.0 && strategyKey !== 'SUDDEN_PUMP') {
    strategyKey = 'SUDDEN_PUMP';
    strategy = 'Sudden Pump';
    signal = 'Sudden Pump';
    extras.unshift(`5m Pump +${f.ret15m}%`);
    bonus += 5;
  }

  return {
    ...candidate,
    strategyKey,
    strategy,
    signal,
    rankScore: round((candidate.rankScore ?? 0) + bonus, 2),
    reason: extras.length ? `${extras.join(' · ')} · ${candidate.reason}` : candidate.reason,
    metrics: {
      ...candidate.metrics,
      stopRef: f.stop5m ?? candidate.metrics.stopRef,
      target1: f.target1,
      target2: f.target2,
      riskPct: f.riskPct,
      orbHigh: f.orbHigh,
      orbLow: f.orbLow,
      orbState: f.orbState,
      ema9_5m: f.ema9,
      ema20_5m: f.ema20,
      rsi5m: f.rsi5m,
      trend5m: f.trend5m,
      volSpike5m: f.volSpike5m,
      ret5m: f.ret5m,
      ret15m: f.ret15m,
      flagRangePct: f.flagRangePct,
      barCount5m: f.barCount,
      bars5m: f.bars5m
    }
  };
}

/**
 * Ranks and selects the top candidate shortlist (`limit` max) ready for 5-min candle enrichment.
 */
export function scanCashIntradayUniverse({
  universe = [],
  quotesByKey = new Map(),
  prevQuotesByKey = new Map(),
  levelsByKey = new Map(),
  benchmarkChange = null,
  sessionFraction = 1,
  limit = 25,
  maxShorts = 7,
  scannedAt = Date.now()
}) {
  let evaluated = 0;
  let advancing = 0;
  let declining = 0;
  const longs = [];
  const shorts = [];

  for (const stock of universe) {
    const key = stock.instrument_key ?? stock.instrumentKey;
    if (!key) continue;
    const quote = quotesByKey.get(key);
    if (!quote) continue;
    evaluated += 1;
    const analysis = analyzeCashIntradayQuote({
      symbol: stock.symbol,
      displayName: stock.display_name ?? stock.displayName ?? stock.symbol,
      instrumentKey: key,
      businessTheme: stock.business_theme ?? stock.businessTheme ?? '',
      businessSpecialization: stock.business_specialization ?? stock.businessSpecialization ?? '',
      quote,
      prevQuote: prevQuotesByKey.get(key) ?? null,
      level: levelsByKey.get(key) ?? null,
      benchmarkChange,
      sessionFraction,
      nowMs: scannedAt
    });
    if ((analysis.changePct ?? analysis.metrics?.changePct ?? 0) > 0) advancing += 1;
    else if ((analysis.changePct ?? analysis.metrics?.changePct ?? 0) < 0) declining += 1;
    if (!analysis.eligible) continue;
    const row = { ...analysis, scannedAt };
    if (row.side === 'LONG') longs.push(row);
    else shorts.push(row);
  }

  const byRank = (left, right) => (right.rankScore ?? 0) - (left.rankScore ?? 0) || (right.metrics?.tradedValueCrores ?? 0) - (left.metrics?.tradedValueCrores ?? 0);
  longs.sort(byRank);
  shorts.sort(byRank);

  const cappedShorts = shorts.slice(0, Math.min(maxShorts, limit));
  const remainingLongSlots = Math.max(limit - Math.min(cappedShorts.length, 6), 15);
  const combined = [...longs.slice(0, remainingLongSlots), ...cappedShorts]
    .sort(byRank)
    .slice(0, limit);

  const strategyCounts = {
    HOD_BREAKOUT: combined.filter((r) => r.strategyKey === 'HOD_BREAKOUT').length,
    SUDDEN_PUMP: combined.filter((r) => r.strategyKey === 'SUDDEN_PUMP').length,
    VWAP_PULLBACK: combined.filter((r) => r.strategyKey === 'VWAP_PULLBACK').length,
    LOD_BREAKDOWN: combined.filter((r) => r.strategyKey === 'LOD_BREAKDOWN').length
  };

  return {
    scannedAt,
    evaluated,
    advancing,
    declining,
    benchmarkChange: round(benchmarkChange),
    sessionFraction: round(sessionFraction, 3),
    totalEligibleLongs: longs.length,
    totalEligibleShorts: shorts.length,
    longCount: combined.filter((r) => r.side === 'LONG').length,
    shortCount: combined.filter((r) => r.side === 'SHORT').length,
    strategyCounts,
    rows: combined
  };
}
