import { analyzeOptionChain } from './option-analysis.mjs';

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value, digits = 2) {
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
}

function sma(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function ema(values, period) {
  if (!values.length) return null;
  const effectivePeriod = Math.min(period, values.length);
  const multiplier = 2 / (effectivePeriod + 1);
  let current = sma(values.slice(0, effectivePeriod));
  for (let index = effectivePeriod; index < values.length; index += 1) {
    current = values[index] * multiplier + current * (1 - multiplier);
  }
  return current;
}

function rsi(values, period = 14) {
  if (values.length < 3) return null;
  const effective = Math.min(period, values.length - 1);
  const moves = [];
  for (let index = 1; index < values.length; index += 1) moves.push(values[index] - values[index - 1]);
  let avgGain = moves.slice(0, effective).reduce((sum, move) => sum + Math.max(move, 0), 0) / effective;
  let avgLoss = moves.slice(0, effective).reduce((sum, move) => sum + Math.max(-move, 0), 0) / effective;
  for (let index = effective; index < moves.length; index += 1) {
    avgGain = (avgGain * (effective - 1) + Math.max(moves[index], 0)) / effective;
    avgLoss = (avgLoss * (effective - 1) + Math.max(-moves[index], 0)) / effective;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function sessionFairValueAnchor(candles) {
  if (!candles.length) return { value: null, label: 'TWAP' };
  let weightedSum = 0;
  let totalWeight = 0;
  let tpSum = 0;
  for (const candle of candles) {
    const close = finite(candle.close);
    const high = finite(candle.high) ?? close;
    const low = finite(candle.low) ?? close;
    if (close == null) continue;
    const typical = (high + low + close) / 3;
    const vol = Math.max(finite(candle.volume) ?? 0, 0);
    tpSum += typical;
    if (vol > 0) {
      weightedSum += typical * vol;
      totalWeight += vol;
    }
  }
  if (totalWeight > 0) return { value: round(weightedSum / totalWeight), label: 'VWAP' };
  return { value: round(tpSum / candles.length), label: 'TWAP' };
}

function topOiLevels(chain, spot, side, limit = 2) {
  const rows = (Array.isArray(chain) ? chain : [])
    .map((row) => {
      const strike = finite(row.strike_price);
      const market = row?.[`${side}_options`]?.market_data ?? {};
      const oi = finite(market.oi) ?? 0;
      const prevOi = finite(market.prev_oi) ?? 0;
      return { strike, oi, oiChange: oi - prevOi };
    })
    .filter((item) => item.strike != null && item.strike > 0 && item.oi > 0);

  const directional = spot == null
    ? rows
    : rows.filter((item) => (side === 'put' ? item.strike <= spot : item.strike >= spot));
  const corridor = spot && spot > 0
    ? directional.filter((item) => Math.abs(item.strike - spot) / spot <= 0.035)
    : directional;
  const pool = corridor.length >= limit ? corridor : (directional.length ? directional : rows);
  return pool
    .sort((left, right) => (right.oi + Math.max(0, right.oiChange) * 0.25) - (left.oi + Math.max(0, left.oiChange) * 0.25))
    .slice(0, limit)
    .map((item, idx) => ({
      rank: idx === 0 ? (side === 'put' ? 'S1' : 'R1') : (side === 'put' ? 'S2' : 'R2'),
      strike: item.strike,
      oi: item.oi,
      oiChange: item.oiChange,
      distancePct: spot && spot > 0 ? round(((item.strike - spot) / spot) * 100) : null
    }));
}

export function analyzeIndexIntraday({ instrument, candles = [], quote = null, chain = [], expiry = null }) {
  const cleanCandles = (Array.isArray(candles) ? candles : [])
    .filter((candle) => finite(candle?.close) != null)
    .sort((left, right) => new Date(left.timestamp) - new Date(right.timestamp));

  const optionAnalysis = analyzeOptionChain(chain);
  const spot = finite(quote?.lastPrice ?? quote?.last_price)
    ?? optionAnalysis.metrics?.spot
    ?? finite(cleanCandles.at(-1)?.close);
  const previousClose = finite(quote?.closePrice ?? quote?.cp)
    ?? finite(cleanCandles[0]?.open)
    ?? null;
  const changePct = spot != null && previousClose != null && previousClose !== 0
    ? round(((spot - previousClose) / previousClose) * 100)
    : null;

  const closes = cleanCandles.map((candle) => finite(candle.close));
  if (spot != null && closes.length && Math.abs(spot - closes.at(-1)) > 0.001) {
    closes[closes.length - 1] = spot;
  }
  const ema9 = closes.length >= 3 ? round(ema(closes, 9)) : null;
  const ema21 = closes.length >= 5 ? round(ema(closes, 21)) : null;
  const rsi14 = closes.length >= 5 ? round(rsi(closes, 14)) : null;
  const anchor = sessionFairValueAnchor(cleanCandles);
  const sessionHigh = cleanCandles.length ? round(Math.max(...cleanCandles.map((c) => finite(c.high) ?? finite(c.close)), spot ?? -Infinity)) : spot;
  const sessionLow = cleanCandles.length ? round(Math.min(...cleanCandles.map((c) => finite(c.low) ?? finite(c.close)), spot ?? Infinity)) : spot;
  const sessionOpen = cleanCandles.length ? round(finite(cleanCandles[0].open) ?? finite(cleanCandles[0].close)) : null;

  const supports = topOiLevels(chain, spot, 'put', 2);
  const resistances = topOiLevels(chain, spot, 'call', 2);

  // Intraday technical score (-3 to +3) using EMA alignment, VWAP/TWAP anchor, and session open.
  let techScore = 0;
  if (spot != null && ema9 != null) techScore += spot > ema9 ? 1 : -1;
  if (ema9 != null && ema21 != null) techScore += ema9 > ema21 ? 1 : -1;
  const referenceLevel = anchor.value ?? sessionOpen;
  if (spot != null && referenceLevel != null && Math.abs(spot - referenceLevel) / referenceLevel > 0.0005) {
    techScore += spot > referenceLevel ? 1 : -1;
  }

  // Sign-safe live option-chain score (-3 to +3) combining active PCR, net OI imbalance, and ATM pressure.
  let optionScore = 0;
  const pcr = optionAnalysis.metrics?.activePcr ?? optionAnalysis.metrics?.pcr ?? null;
  const rawPcr = optionAnalysis.metrics?.pcr ?? pcr;
  const putOiChange = optionAnalysis.metrics?.putOiChange ?? 0;
  const callOiChange = optionAnalysis.metrics?.callOiChange ?? 0;
  const oiImbalance = optionAnalysis.metrics?.oiImbalance ?? 0;
  const nearAtmNegativeCalls = optionAnalysis.metrics?.nearAtmNegativeCallOiStrikes ?? 0;
  const nearAtmPositiveCalls = optionAnalysis.metrics?.nearAtmPositiveCallOiStrikes ?? 0;

  if (pcr != null) optionScore += pcr >= 1.15 ? 1 : pcr <= 0.85 ? -1 : 0;
  if (optionAnalysis.available) {
    if (oiImbalance >= 0.2) optionScore += 1;
    else if (oiImbalance <= -0.2) optionScore -= 1;
    if (nearAtmNegativeCalls >= 2 && (optionAnalysis.metrics?.nearAtmImbalance ?? oiImbalance) >= 0) optionScore += 1;
    else if (nearAtmPositiveCalls >= 2 && oiImbalance < 0) optionScore -= 1;
  }

  const totalScore = techScore + optionScore;
  const sameDirection = (techScore > 0 && optionScore > 0) || (techScore < 0 && optionScore < 0);

  let action = 'WAIT';
  let signalLabel = 'Neutral / Wait';
  let confidence = 'Low';

  if (totalScore >= 3 || (techScore >= 2 && optionScore >= 1)) {
    action = 'BUY';
    signalLabel = totalScore >= 4 && sameDirection ? 'Strong Intraday Buy' : 'Intraday Buy';
    confidence = totalScore >= 4 && sameDirection ? 'High' : 'Moderate';
  } else if (totalScore <= -3 || (techScore <= -2 && optionScore <= -1)) {
    action = 'SELL';
    signalLabel = totalScore <= -4 && sameDirection ? 'Strong Intraday Sell' : 'Intraday Sell';
    confidence = totalScore <= -4 && sameDirection ? 'High' : 'Moderate';
  } else if (techScore >= 2 && optionScore === 0) {
    action = 'BUY';
    signalLabel = 'Intraday Buy';
    confidence = 'Low';
  } else if (techScore <= -2 && optionScore === 0) {
    action = 'SELL';
    signalLabel = 'Intraday Sell';
    confidence = 'Low';
  }

  const s1 = supports[0] ?? null;
  const r1 = resistances[0] ?? null;
  const summaryParts = [];
  if (ema9 != null && ema21 != null && spot != null) {
    summaryParts.push(`Spot ${spot} is ${spot > ema9 ? 'above' : 'below'} intraday 9 EMA (${ema9})${anchor.value ? ` and ${spot >= anchor.value ? 'above' : 'below'} ${anchor.label} (${anchor.value})` : ''}`);
  }
  if (optionAnalysis.available) {
    summaryParts.push(`live chain PCR ${rawPcr ?? '—'} (S1 ${s1?.strike ?? '—'} / R1 ${r1?.strike ?? '—'})`);
  }
  const summary = summaryParts.length
    ? `${summaryParts.join('; ')}. Research signal only.`
    : 'Waiting for intraday candles and option chain snapshot.';

  const factors = [
    {
      label: `Intraday EMA (9 / 21) & ${anchor.label}`,
      value: ema9 != null && ema21 != null ? `${ema9} / ${ema21}` : '—',
      detail: spot != null && ema9 != null
        ? `Spot is ${spot > ema9 ? 'above' : 'below'} 9 EMA; ${anchor.label} ${anchor.value ?? '—'} · open ${sessionOpen ?? '—'}.`
        : 'Waiting for intraday candles.',
      tone: techScore > 0 ? 'positive' : techScore < 0 ? 'negative' : 'neutral'
    },
    {
      label: 'Live OI Flow (Put / Call)',
      value: optionAnalysis.available ? `${putOiChange >= 0 ? '+' : ''}${putOiChange.toLocaleString('en-IN')} / ${callOiChange >= 0 ? '+' : ''}${callOiChange.toLocaleString('en-IN')}` : '—',
      detail: optionAnalysis.available
        ? `PCR ${rawPcr ?? '—'} · OI balance ${oiImbalance >= 0 ? '+' : ''}${round(oiImbalance * 100, 0)}% (${oiImbalance >= 0.15 ? 'Put writers active' : oiImbalance <= -0.15 ? 'Call writers active' : 'Balanced flow'}).`
        : 'Option chain unavailable.',
      tone: optionScore > 0 ? 'positive' : optionScore < 0 ? 'negative' : 'neutral'
    },
    {
      label: 'Intraday RSI (14)',
      value: rsi14 == null ? '—' : String(rsi14),
      detail: rsi14 != null && rsi14 > 70 ? 'Overbought intraday stretch; watch resistance.' : rsi14 != null && rsi14 < 30 ? 'Oversold intraday stretch; watch support.' : 'Healthy intraday momentum range.',
      tone: rsi14 != null && rsi14 >= 55 && rsi14 <= 70 ? 'positive' : rsi14 != null && rsi14 <= 40 ? 'negative' : 'neutral'
    }
  ];

  return {
    instrument,
    expiry: chain?.[0]?.expiry ?? expiry ?? null,
    candles: cleanCandles,
    quote: {
      lastPrice: spot,
      closePrice: previousClose,
      changePct,
      receivedAt: quote?.receivedAt ?? Date.now()
    },
    supports,
    resistances,
    optionMetrics: optionAnalysis.available ? {
      pcr: optionAnalysis.metrics.pcr,
      activePcr: optionAnalysis.metrics.activePcr,
      oiImbalance: optionAnalysis.metrics.oiImbalance,
      atmStrike: optionAnalysis.levels.atmStrike,
      maxPain: optionAnalysis.levels.maxPain,
      impliedMove: optionAnalysis.metrics.impliedMove,
      impliedMovePercent: optionAnalysis.metrics.impliedMovePercent,
      ivSkew: optionAnalysis.metrics.ivSkew,
      atmCallIv: optionAnalysis.metrics.atmCallIv,
      atmPutIv: optionAnalysis.metrics.atmPutIv,
      putOiChange: optionAnalysis.metrics.putOiChange,
      callOiChange: optionAnalysis.metrics.callOiChange,
      headline: optionAnalysis.headline
    } : null,
    intradaySignal: {
      action,
      signalLabel,
      confidence,
      score: totalScore,
      techScore,
      optionScore,
      ema9,
      ema21,
      vwap: anchor.value,
      rsi14,
      sessionOpen,
      sessionHigh,
      sessionLow,
      summary,
      factors
    }
  };
}

function tradingSessionsToExpiry(expiry, nowMs = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expiry ?? ''))) return null;
  const todayIst = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(nowMs));
  if (expiry < todayIst) return null;
  if (expiry === todayIst) return 1;
  const start = Date.parse(`${todayIst}T00:00:00Z`);
  const end = Date.parse(`${expiry}T00:00:00Z`);
  let sessions = 0;
  for (let ms = start + 86_400_000; ms <= end; ms += 86_400_000) {
    const day = new Date(ms).getUTCDay();
    if (day !== 0 && day !== 6) sessions += 1;
  }
  return Math.max(1, sessions);
}

/**
 * Computes multi-horizon expected Nifty 50 1σ ranges:
 * 1) Weekly VIX baseline: Nifty ± (VIX / √52)%
 * 2) Daily 1D VIX: Nifty ± (VIX / √252)%
 * 3) Expiry Market-Implied: Nifty ± 0.85 × ATM Straddle
 * 4) DTE Skew-Adjusted IV: Nifty * (1 - PutIV * √(T/252)%) to Nifty * (1 + CallIV * √(T/252)%)
 */
export function computeNiftyVixRange({
  niftyPrice,
  vixValue,
  vixPrevClose = null,
  vixReceivedAt = null,
  optionMetrics = null,
  expiry = null,
  nowMs = Date.now()
} = {}) {
  const nifty = finite(niftyPrice);
  const vix = finite(vixValue);
  const prev = finite(vixPrevClose);
  const vixChangePct = vix != null && prev != null && prev > 0 ? round(((vix - prev) / prev) * 100, 2) : null;
  const hasNifty = nifty != null && nifty > 0;
  const hasVix = vix != null && vix > 0;

  const straddle = finite(optionMetrics?.impliedMove);
  const straddle1SigmaPoints = straddle != null && straddle > 0 ? round(0.85 * straddle, 2) : null;
  const straddle1SigmaPct = straddle1SigmaPoints != null && hasNifty ? round((straddle1SigmaPoints / nifty) * 100, 2) : null;
  const straddleLower = straddle1SigmaPoints != null && hasNifty ? round(nifty - straddle1SigmaPoints, 2) : null;
  const straddleUpper = straddle1SigmaPoints != null && hasNifty ? round(nifty + straddle1SigmaPoints, 2) : null;

  const tradingDaysToExpiry = tradingSessionsToExpiry(expiry, nowMs);
  const putIv = finite(optionMetrics?.atmPutIv) > 0 ? finite(optionMetrics.atmPutIv) : (hasVix ? vix : null);
  const callIv = finite(optionMetrics?.atmCallIv) > 0 ? finite(optionMetrics.atmCallIv) : (hasVix ? vix : null);
  const scaleT = tradingDaysToExpiry != null ? Math.sqrt(tradingDaysToExpiry / 252) : null;
  const skewDownPct = hasNifty && scaleT != null && putIv != null ? round(putIv * scaleT, 2) : null;
  const skewUpPct = hasNifty && scaleT != null && callIv != null ? round(callIv * scaleT, 2) : null;
  const skewLower = skewDownPct != null && hasNifty ? round(nifty * (1 - (putIv * scaleT) / 100), 2) : null;
  const skewUpper = skewUpPct != null && hasNifty ? round(nifty * (1 + (callIv * scaleT) / 100), 2) : null;

  if (!hasNifty || !hasVix) {
    return {
      available: false,
      vix: round(vix, 2),
      vixPrevClose: round(prev, 2),
      vixChangePct,
      vixReceivedAt: vixReceivedAt ?? null,
      niftyPrice: round(nifty, 2),
      weeklyMovePct: null,
      weeklyMovePoints: null,
      lower: null,
      upper: null,
      dailyMovePct: null,
      dailyMovePoints: null,
      dailyLower: null,
      dailyUpper: null,
      straddle: round(straddle, 2),
      straddle1SigmaPoints,
      straddle1SigmaPct,
      straddleLower,
      straddleUpper,
      expiry: expiry ?? null,
      tradingDaysToExpiry,
      atmPutIv: putIv,
      atmCallIv: callIv,
      skewDownPct,
      skewUpPct,
      skewLower,
      skewUpper,
      formula: 'Nifty ± (India VIX / √52)%'
    };
  }
  const weeklyMovePct = vix / Math.sqrt(52);
  const weeklyMovePoints = (nifty * weeklyMovePct) / 100;
  const dailyMovePct = vix / Math.sqrt(252);
  const dailyMovePoints = (nifty * dailyMovePct) / 100;
  return {
    available: true,
    vix: round(vix, 2),
    vixPrevClose: round(prev, 2),
    vixChangePct,
    vixReceivedAt: vixReceivedAt ?? null,
    niftyPrice: round(nifty, 2),
    weeklyMovePct: round(weeklyMovePct, 2),
    weeklyMovePoints: round(weeklyMovePoints, 2),
    lower: round(nifty - weeklyMovePoints, 2),
    upper: round(nifty + weeklyMovePoints, 2),
    dailyMovePct: round(dailyMovePct, 2),
    dailyMovePoints: round(dailyMovePoints, 2),
    dailyLower: round(nifty - dailyMovePoints, 2),
    dailyUpper: round(nifty + dailyMovePoints, 2),
    straddle: round(straddle, 2),
    straddle1SigmaPoints,
    straddle1SigmaPct,
    straddleLower,
    straddleUpper,
    expiry: expiry ?? null,
    tradingDaysToExpiry,
    atmPutIv: putIv,
    atmCallIv: callIv,
    skewDownPct,
    skewUpPct,
    skewLower,
    skewUpper,
    formula: 'Nifty ± (India VIX / √52)%'
  };
}
