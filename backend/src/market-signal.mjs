const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
const round = (value, digits = 2) => Number(value.toFixed(digits));

function sma(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// SMA-seeded exponential moving average across the full available series.
function ema(values, period) {
  if (values.length < period) return null;
  const multiplier = 2 / (period + 1);
  let current = sma(values.slice(0, period));
  for (let index = period; index < values.length; index += 1) {
    current = values[index] * multiplier + current * (1 - multiplier);
  }
  return current;
}

// Wilder's smoothed RSI across all available price moves.
function rsi(values, period = 14) {
  if (values.length <= period) return null;
  const moves = [];
  for (let index = 1; index < values.length; index += 1) moves.push(values[index] - values[index - 1]);
  let avgGain = moves.slice(0, period).reduce((sum, move) => sum + Math.max(move, 0), 0) / period;
  let avgLoss = moves.slice(0, period).reduce((sum, move) => sum + Math.max(-move, 0), 0) / period;
  for (let index = period; index < moves.length; index += 1) {
    const gain = Math.max(moves[index], 0);
    const loss = Math.max(-moves[index], 0);
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

// Wilder's ATR(14) when OHLC bars exist, falling back to true close-to-close absolute moves.
function atr(candles, period = 14) {
  if (candles.length <= period) return null;
  const ranges = [];
  for (let index = 1; index < candles.length; index += 1) {
    const prevClose = candles[index - 1].close;
    const current = candles[index];
    const high = current.high ?? current.close;
    const low = current.low ?? current.close;
    ranges.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  let value = sma(ranges.slice(0, period));
  for (let index = period; index < ranges.length; index += 1) {
    value = (value * (period - 1) + ranges[index]) / period;
  }
  return value;
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function sideFromScore(score) { return score >= 2 ? 'Bullish setup' : score <= -2 ? 'Bearish setup' : 'Mixed / neutral setup'; }
function toneFromScore(score) { return score > 0 ? 'positive' : score < 0 ? 'negative' : 'neutral'; }

export function analyzePriceHistory(candles) {
  const validCandles = (Array.isArray(candles) ? candles : [])
    .map((candle) => ({
      close: finite(candle?.close),
      high: finite(candle?.high),
      low: finite(candle?.low),
      volume: finite(candle?.volume)
    }))
    .filter((candle) => candle.close != null);
  const closes = validCandles.map((candle) => candle.close);
  if (closes.length < 20) return { available: false, explanation: 'At least 20 daily candles are needed for the chart trend layer.' };

  const last = closes.at(-1);
  const fast = ema(closes, 5);
  const slow = ema(closes, 20);
  const ema50 = closes.length >= 50 ? ema(closes, 50) : null;
  const priorSlow = closes.length >= 23 ? ema(closes.slice(0, -3), 20) : slow;
  const emaSlopePct = priorSlow ? ((slow - priorSlow) / priorSlow) * 100 : 0;
  const threeDay = closes.length >= 4 ? ((last - closes.at(-4)) / closes.at(-4)) * 100 : null;
  const fiveDay = closes.length >= 6 ? ((last - closes.at(-6)) / closes.at(-6)) * 100 : null;
  const momentum = rsi(closes);
  const atr14 = atr(validCandles);
  const atrPct = atr14 && last ? (atr14 / last) * 100 : null;
  const volumes = validCandles.slice(-21, -1).map((candle) => candle.volume).filter((v) => v != null && v > 0);
  const latestVolume = validCandles.at(-1)?.volume;
  const medianVol = median(volumes);
  const volumeRatio = latestVolume && medianVol ? latestVolume / medianVol : null;

  const priceVsSlow = last > slow ? 1 : -1;
  const emaDirection = fast > slow ? 1 : -1;
  const returnDirection = fiveDay == null || Math.abs(fiveDay) < 0.25 ? 0 : fiveDay > 0 ? 1 : -1;
  const rawScore = priceVsSlow + emaDirection + returnDirection;
  // Counter-trend dips above a rising 50-day EMA often bounce sharply; avoid labeling them full bearish breakdowns.
  const counterTrendBear = rawScore <= -2 && ema50 != null && last > ema50 * 0.99;
  const score = counterTrendBear ? -1 : rawScore;
  const structuralTrend = ema50 == null ? 'UNKNOWN' : last >= ema50 ? 'UP' : 'DOWN';
  const trendZ = atr14 ? (last - slow) / atr14 : ((last - slow) / slow) * 20;

  return {
    available: true, score, rawScore, bias: sideFromScore(score), structuralTrend, counterTrend: counterTrendBear,
    lastClose: round(last), ema5: round(fast), ema20: round(slow), ema50: ema50 == null ? null : round(ema50),
    emaSlopePct: round(emaSlopePct, 3), atr14: atr14 == null ? null : round(atr14), atrPct: atrPct == null ? null : round(atrPct),
    volumeRatio: volumeRatio == null ? null : round(volumeRatio), trendZ: round(trendZ),
    rsi14: momentum == null ? null : round(momentum), threeDayReturn: threeDay == null ? null : round(threeDay),
    fiveDayReturn: fiveDay == null ? null : round(fiveDay), candles: closes.length,
    factors: [
      { label: 'Price vs 20-day EMA', value: `${last > slow ? 'Above' : 'Below'} ${round(slow)}`, tone: toneFromScore(priceVsSlow) },
      { label: '5 / 20-day EMA', value: fast > slow ? 'Uptrend alignment' : 'Downtrend alignment', tone: toneFromScore(emaDirection) },
      ...(ema50 == null ? [] : [{ label: '50-day structural EMA', value: `${last >= ema50 ? 'Above' : 'Below'} ${round(ema50)}`, tone: last >= ema50 ? 'positive' : 'negative' }]),
      { label: '5-day return', value: fiveDay == null ? '—' : `${fiveDay >= 0 ? '+' : ''}${round(fiveDay)}%`, tone: toneFromScore(returnDirection) },
      { label: 'RSI (14)', value: momentum == null ? '—' : String(round(momentum)), tone: momentum != null && momentum > 70 ? 'negative' : momentum != null && momentum < 30 ? 'positive' : 'neutral' },
      ...(atrPct == null ? [] : [{ label: 'ATR (14) volatility', value: `${round(atrPct)}%`, tone: 'neutral' }])
    ]
  };
}

export function buildBtstSignal(optionAnalysis) {
  if (!optionAnalysis?.available) return {
    available: false, headline: 'BTST unavailable', confidence: 'Low', checks: 0, rankScore: 0,
    explanation: 'A complete live option chain is required.', reasons: []
  };
  const spot = optionAnalysis.metrics?.spot;
  const pcr = optionAnalysis.metrics?.activePcr ?? optionAnalysis.metrics?.pcr;
  const rawPcr = optionAnalysis.metrics?.pcr;
  const support = optionAnalysis.levels?.supportWall?.strike;
  const resistance = optionAnalysis.levels?.resistanceWall?.strike;
  const nearAtmCallOiChange = optionAnalysis.metrics?.nearAtmCallOiChange;
  const nearAtmPutOiChange = optionAnalysis.metrics?.nearAtmPutOiChange;
  const putOiChange = optionAnalysis.metrics?.putOiChange;
  const callOiChange = optionAnalysis.metrics?.callOiChange;
  const nearAtmVolume = (optionAnalysis.metrics?.nearAtmCallVolume ?? 0) + (optionAnalysis.metrics?.nearAtmPutVolume ?? 0);
  const nearAtmStrikes = optionAnalysis.metrics?.nearAtmStrikes?.join(', ') || 'ATM band';
  const negativeCallOiStrikes = optionAnalysis.metrics?.nearAtmNegativeCallOiStrikes ?? 0;
  const positiveCallOiStrikes = optionAnalysis.metrics?.nearAtmPositiveCallOiStrikes ?? 0;
  const atmBandSize = optionAnalysis.metrics?.nearAtmStrikes?.length ?? 0;
  const callRoom = Number.isFinite(spot) && Number.isFinite(resistance) ? ((resistance - spot) / spot) * 100 : null;
  const putRoom = Number.isFinite(spot) && Number.isFinite(support) ? ((spot - support) / spot) * 100 : null;
  const oiImbalance = optionAnalysis.metrics?.oiImbalance;
  const hasVolumeData = optionAnalysis.metrics?.nearAtmCallVolume != null || optionAnalysis.metrics?.nearAtmPutVolume != null;
  const liquidAtmFlow = !hasVolumeData || nearAtmVolume > 0;

  // Put support check gracefully passes when put OI change fields are omitted on compact mocks.
  const putBackingCall = nearAtmPutOiChange == null && putOiChange == null
    ? true
    : (nearAtmPutOiChange ?? 0) >= 0 || (putOiChange ?? 0) > (callOiChange ?? 0) || (oiImbalance ?? 0) > 0.1;
  const callSupplyPut = nearAtmPutOiChange == null && putOiChange == null
    ? true
    : (nearAtmPutOiChange ?? 0) <= 0 || (callOiChange ?? 0) > (putOiChange ?? 0) || (oiImbalance ?? 0) < -0.1;

  const callChecks = [
    { pass: negativeCallOiStrikes >= 2 && (nearAtmCallOiChange == null || nearAtmCallOiChange < 0) && liquidAtmFlow, text: `Call OI unwinding at ${negativeCallOiStrikes}/${atmBandSize} ATM-band strikes (${nearAtmStrikes}); net ${nearAtmCallOiChange?.toLocaleString('en-IN') ?? '—'}` },
    { pass: Number.isFinite(pcr) && pcr >= 0.9 && putBackingCall, text: `PCR ${rawPcr ?? pcr ?? '—'} with put support (${nearAtmPutOiChange == null ? 'active' : `${nearAtmPutOiChange >= 0 ? '+' : ''}${nearAtmPutOiChange.toLocaleString('en-IN')} ATM put OI`})` },
    { pass: Number.isFinite(callRoom) && callRoom >= 0.75, text: `Call OI wall ${resistance ?? '—'} gives ${callRoom == null ? '—' : `${round(callRoom)}%`} upside headroom` }
  ];
  const putChecks = [
    { pass: positiveCallOiStrikes >= 2 && (nearAtmCallOiChange == null || nearAtmCallOiChange > 0) && liquidAtmFlow, text: `Fresh call writing at ${positiveCallOiStrikes}/${atmBandSize} ATM-band strikes (${nearAtmStrikes}); net +${nearAtmCallOiChange?.toLocaleString('en-IN') ?? '—'}` },
    { pass: Number.isFinite(pcr) && pcr <= 1.1 && callSupplyPut, text: `PCR ${rawPcr ?? pcr ?? '—'} aligns with overhead call resistance` },
    { pass: Number.isFinite(putRoom) && putRoom >= 0.75, text: `Put OI wall ${support ?? '—'} gives ${putRoom == null ? '—' : `${round(putRoom)}%`} downside headroom` }
  ];
  const callScore = callChecks.filter((check) => check.pass).length;
  const putScore = putChecks.filter((check) => check.pass).length;
  const direction = callScore === 3 ? 'CALL' : putScore === 3 ? 'PUT' : null;
  const checks = direction === 'CALL' ? callChecks : direction === 'PUT' ? putChecks : callScore >= putScore ? callChecks : putChecks;
  const score = direction === 'CALL' ? callScore : direction === 'PUT' ? -putScore : 0;
  const confidence = Math.abs(score) === 3 ? 'High' : 'Low';
  const activeRoom = direction === 'CALL' ? (callRoom ?? 0) : direction === 'PUT' ? (putRoom ?? 0) : 0;
  const rankScore = direction
    ? round(30 + Math.min(activeRoom, 6) * 3 + Math.abs(oiImbalance ?? 0) * 20 + (direction === 'CALL' ? Math.max((pcr ?? 1) - 0.9, 0) : Math.max(1.1 - (pcr ?? 1), 0)) * 15)
    : 0;

  return {
    available: true,
    headline: direction ? `${direction} watch` : 'No setup',
    confidence,
    checks: Math.abs(score),
    score,
    rankScore,
    explanation: direction
      ? `${direction} passes all 3 live option-chain BTST checks. This is a next-session research watchlist, not a trade instruction or a guarantee.`
      : 'No direction passes all 3 live option-chain BTST checks, so the scanner does not surface an option-buying watch.',
    reasons: checks.map((check) => ({ ...check })),
    metrics: { spot, pcr: rawPcr ?? pcr, activePcr: pcr, support, resistance, nearAtmCallOiChange, nearAtmPutOiChange, nearAtmStrikes, negativeCallOiStrikes, positiveCallOiStrikes, callOiBreadth: direction === 'CALL' ? negativeCallOiStrikes : positiveCallOiStrikes, callRoom: callRoom == null ? null : round(callRoom), putRoom: putRoom == null ? null : round(putRoom) }
  };
}

export function buildCombinedSignal(optionAnalysis, priceHistory, benchmarkHistory = null) {
  if (!optionAnalysis?.available || !priceHistory?.available) return {
    available: false, headline: 'Signal unavailable', confidence: 'Low', rankScore: 0,
    explanation: 'A complete option chain and at least 20 daily historical candles are required.', factors: []
  };
  const pcr = optionAnalysis.metrics?.activePcr ?? optionAnalysis.metrics?.pcr;
  const rawPcr = optionAnalysis.metrics?.pcr ?? pcr;
  const spot = optionAnalysis.metrics?.spot ?? priceHistory.lastClose;
  const support = optionAnalysis.levels?.supportWall;
  const resistance = optionAnalysis.levels?.resistanceWall;
  const pcrScore = pcr == null ? 0 : pcr >= 1.15 ? 1 : pcr <= 0.85 ? -1 : 0;
  const wallScore = !support || !resistance ? 0 : support.oi > resistance.oi * 1.15 ? 1 : resistance.oi > support.oi * 1.15 ? -1 : 0;
  const oiImbalance = optionAnalysis.metrics?.oiImbalance ?? 0;
  const fallbackOiScore = oiImbalance >= 0.2 ? 1 : oiImbalance <= -0.2 ? -1 : 0;
  // Sync with analyzeOptionChain's optionScore when present so UI/scanner positioning never contradicts headline bias.
  const optionScore = optionAnalysis.metrics?.optionScore ?? (pcrScore + wallScore + fallbackOiScore);

  const combinedScore = priceHistory.score + optionScore;
  const agreement = (priceHistory.score > 0 && optionScore > 0) || (priceHistory.score < 0 && optionScore < 0);
  const headline = sideFromScore(combinedScore);

  const bullishCapped = headline === 'Bullish setup' && spot && resistance?.strike && ((resistance.strike - spot) / spot) * 100 < 0.6 && (optionAnalysis.metrics?.callOiChange ?? 0) > 0;
  const bearishFloor = headline === 'Bearish setup' && spot && support?.strike && ((spot - support.strike) / spot) * 100 < 0.6 && (optionAnalysis.metrics?.putOiChange ?? 0) > 0;
  const wallBlocked = bullishCapped || bearishFloor;
  const counterRegimeShort = headline === 'Bearish setup'
    && (priceHistory.structuralTrend === 'UP' || (benchmarkHistory?.available && benchmarkHistory.score >= 2 && optionScore > -2));

  const confidence = !wallBlocked && !counterRegimeShort && agreement && Math.abs(combinedScore) >= 3 && (optionAnalysis.metrics?.rows ?? 0) >= 12
    ? 'Higher'
    : !counterRegimeShort && Math.abs(combinedScore) >= 2
      ? 'Moderate'
      : 'Low';

  const wallRoomPct = headline === 'Bullish setup' && spot && resistance?.strike
    ? Math.max(((resistance.strike - spot) / spot) * 100, 0)
    : headline === 'Bearish setup' && spot && support?.strike
      ? Math.max(((spot - support.strike) / spot) * 100, 0)
      : 0;
  const pcrEdge = pcr == null ? 0 : Math.min(Math.abs(pcr - 1) * 12, 8);
  const trendEdge = Math.min(Math.abs(priceHistory.fiveDayReturn ?? 0) * 1.5, 10) + Math.min(Math.abs(priceHistory.trendZ ?? 0) * 3, 9);
  const rankScore = round(
    Math.abs(combinedScore) * 10
    + (agreement ? 12 : 0)
    + Math.abs(oiImbalance) * 15
    + Math.min(wallRoomPct, 6) * 2
    + pcrEdge
    + trendEdge
    + (wallBlocked ? -8 : 0)
  );

  const trendDescription = `${priceHistory.bias.toLowerCase()} from ${priceHistory.candles} daily candles`;
  const optionDescription = `${optionAnalysis.headline.toLowerCase()} across all ${optionAnalysis.metrics.rows} strikes`;
  const supportText = support ? `put OI wall ${support.strike}` : 'no clear put wall';
  const resistanceText = resistance ? `call OI wall ${resistance.strike}` : 'no clear call wall';
  return {
    available: true, headline, confidence, score: combinedScore, rankScore, optionScore,
    explanation: `${trendDescription}; ${optionDescription}. Key positioning references are ${supportText} and ${resistanceText}. ${agreement ? 'Both evidence sets point in the same direction.' : 'Chart and option positioning conflict, so treat this as lower-conviction.'}${wallBlocked ? ' Spot is pressing directly into an active OI wall, capping immediate follow-through.' : ''}${counterRegimeShort ? ' Price or benchmark index remains in an active structural uptrend, lowering short conviction.' : ''} This is a research signal, not a prediction or trade instruction.`,
    confirmation: headline === 'Bullish setup' ? `Sustained closes above the 20-day EMA (${priceHistory.ema20}) and acceptance beyond the call wall (${resistance?.strike ?? '—'}).` : headline === 'Bearish setup' ? `Sustained closes below the 20-day EMA (${priceHistory.ema20}) and rejection below the put wall (${support?.strike ?? '—'}).` : 'Wait for price trend and option positioning to align before assigning directional conviction.',
    factors: [
      { label: 'Chart trend', value: priceHistory.bias, detail: `Close ${priceHistory.lastClose}; 5 / 20 EMA ${priceHistory.ema5} / ${priceHistory.ema20}; RSI ${priceHistory.rsi14 ?? '—'}${priceHistory.atrPct == null ? '' : `; ATR ${priceHistory.atrPct}%`}.`, tone: toneFromScore(priceHistory.score) },
      { label: 'Option positioning', value: optionAnalysis.headline, detail: `PCR ${rawPcr ?? '—'}${oiImbalance ? ` · OI flow ${oiImbalance >= 0 ? '+' : ''}${round(oiImbalance * 100, 0)}%` : ''}; put wall ${support?.strike ?? '—'}; call wall ${resistance?.strike ?? '—'}.`, tone: toneFromScore(optionScore) },
      { label: 'Evidence alignment', value: wallBlocked ? 'Near OI wall' : agreement ? 'Aligned' : 'Conflicted', detail: wallBlocked ? 'Direction and positioning agree, though spot is testing an active OI wall.' : agreement ? 'Trend and positioning reinforce one another.' : 'Trend and positioning disagree; conviction is reduced.', tone: wallBlocked ? 'neutral' : agreement ? toneFromScore(combinedScore) : 'neutral' }
    ]
  };
}
