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

function mean(values) {
  const valid = values.filter(Number.isFinite);
  if (!valid.length) return null;
  return valid.reduce((sum, v) => sum + v, 0) / valid.length;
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

const istClockFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function parseIstMinutes(timestamp) {
  if (!timestamp) return null;
  const str = String(timestamp);
  if (/\+05:30$/.test(str) && str.length >= 16) {
    const hh = Number(str.slice(11, 13));
    const mm = Number(str.slice(14, 16));
    if (Number.isFinite(hh) && Number.isFinite(mm)) return hh * 60 + mm;
  }
  const ms = Date.parse(str);
  if (!Number.isFinite(ms)) return null;
  const [hh, mm] = istClockFmt.format(new Date(ms)).split(':').map(Number);
  return Number.isFinite(hh) && Number.isFinite(mm) ? hh * 60 + mm : null;
}

function formatIstHm(minutes) {
  if (minutes == null || !Number.isFinite(minutes)) return null;
  const hh = Math.floor(minutes / 60) % 24;
  const mm = minutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export const INTRADAY_MIN_PRICE = Number(process.env.CASH_INTRADAY_MIN_PRICE ?? 100);
export const INTRADAY_MIN_DAILY_TURNOVER = Number(process.env.CASH_INTRADAY_MIN_TURNOVER ?? 1_000_000_000); // ₹100 Cr
export const INTRADAY_MIN_ADR_PCT = Number(process.env.CASH_INTRADAY_MIN_ADR_PCT ?? 2.8);
export const INTRADAY_MAX_STOP_PCT = 1.5;

/**
 * Computes sector breadth (% of stocks trading above VWAP and avg intraday % change per businessTheme).
 */
export function computeSectorIntradayStrength(universe = [], quotesByKey = new Map()) {
  const buckets = new Map();
  for (const stock of universe) {
    const key = stock.instrument_key ?? stock.instrumentKey;
    const theme = String(stock.business_theme ?? stock.businessTheme ?? stock.sector ?? '').trim();
    if (!key || !theme) continue;
    const q = quotesByKey.get(key);
    const ltp = finite(q?.last_price ?? q?.lastPrice);
    const vwap = finite(q?.average_price);
    const prev = finite(q?.prev_close_price ?? q?.cp ?? q?.ohlc?.close);
    if (!(ltp > 0)) continue;
    const bucket = buckets.get(theme) ?? { total: 0, aboveVwap: 0, changes: [] };
    bucket.total += 1;
    if (vwap > 0 && ltp > vwap) bucket.aboveVwap += 1;
    if (prev > 0) bucket.changes.push(((ltp - prev) / prev) * 100);
    buckets.set(theme, bucket);
  }
  const result = new Map();
  for (const [theme, b] of buckets.entries()) {
    const aboveVwapPct = b.total > 0 ? round((b.aboveVwap / b.total) * 100, 1) : 0;
    const avgChange = round(mean(b.changes), 2) ?? 0;
    result.set(theme, {
      theme,
      total: b.total,
      aboveVwap: b.aboveVwap,
      aboveVwapPct,
      avgChange,
      strong: b.total >= 2 && aboveVwapPct >= 55 && avgChange > 0
    });
  }
  return result;
}

/**
 * Analyzes 5-minute intraday OHLCV candles specifically for the 15-min Opening Range Breakout (09:15–09:30 ORB),
 * 09:30–10:45 IST entry window with >=2x volume + >VWAP, trailing 5m low, and 45-min +0.75% progress.
 */
export function analyzeFiveMinuteCandles(candles = [], { ltp = null, vwap = null } = {}) {
  const valid = (candles ?? [])
    .filter((c) => finite(c?.close) > 0 && finite(c?.open) > 0 && finite(c?.high) > 0 && finite(c?.low) > 0)
    .slice()
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  if (valid.length < 3) {
    return { available: false, barCount: valid.length, bars5m: [] };
  }

  let cumPV = 0;
  let cumVol = 0;
  const enrichedBars = valid.map((c, idx) => {
    const vol = Math.max(finite(c.volume) ?? 0, 0);
    const typ = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
    cumPV += typ * vol;
    cumVol += vol;
    const istMin = parseIstMinutes(c.timestamp);
    return {
      idx,
      istMin,
      t: istMin != null ? formatIstHm(istMin) : (String(c.timestamp).slice(11, 16) || String(c.timestamp)),
      o: round(Number(c.open)),
      h: round(Number(c.high)),
      l: round(Number(c.low)),
      c: round(Number(c.close)),
      v: vol,
      vwap: cumVol > 0 ? round(cumPV / cumVol) : round(typ)
    };
  });

  // Opening range = 09:15–09:30 IST (candles starting 09:15, 09:20, 09:25) or first 3 valid candles
  const morningOrb = enrichedBars.filter((b) => b.istMin != null && b.istMin >= 555 && b.istMin < 570);
  const orbSlice = morningOrb.length >= 2 ? morningOrb : enrichedBars.slice(0, Math.min(3, enrichedBars.length));
  const orbHigh = Math.max(...orbSlice.map((b) => b.h));
  const orbLow = Math.min(...orbSlice.map((b) => b.l));
  const orbEndIdx = orbSlice.at(-1)?.idx ?? 2;

  const closes = enrichedBars.map((b) => b.c);
  const lastBar = enrichedBars.at(-1);
  const currentPrice = finite(ltp) ?? lastBar.c;
  const liveVwap = finite(vwap) ?? lastBar.vwap ?? currentPrice;

  const orbState = currentPrice > orbHigh
    ? 'ABOVE_ORB'
    : currentPrice < orbLow
      ? 'BELOW_ORB'
      : 'INSIDE_ORB';

  const ema9 = computeEma(closes, 9);
  const ema20 = computeEma(closes, 20);
  const rsi5m = computeRsi(closes, 14);
  const trend5m = ema9 != null && ema20 != null
    ? (currentPrice > ema9 && ema9 > ema20 ? 'UPTREND' : currentPrice < ema9 && ema9 < ema20 ? 'DOWNTREND' : 'MIXED')
    : 'MIXED';

  // Detect 15m ORB breakout bars in the 09:30–10:45 IST window (570 <= istMin < 645) vs late breakouts.
  let windowBreakout = null;
  let lateBreakout = null;
  const hasIstClock = enrichedBars.some((b) => b.istMin != null && b.istMin >= 555 && b.istMin <= 930);

  for (let i = orbEndIdx + 1; i < enrichedBars.length; i += 1) {
    const bar = enrichedBars[i];
    // Baseline 5m volume from prior settled bars after the opening 09:15 bar
    const priorVols = enrichedBars.slice(Math.min(1, i), i).map((b) => b.v).filter((v) => v > 0);
    const baseline = priorVols.length ? median(priorVols) : (i > 0 ? enrichedBars[i - 1].v : 0);
    const spike = baseline > 0 ? bar.v / baseline : null;
    const isBreak = bar.c > orbHigh && bar.c > bar.vwap && (spike == null || spike >= 2.0);
    if (!isBreak) continue;

    const inTimeWindow = hasIstClock && bar.istMin != null
      ? (bar.istMin >= 570 && bar.istMin < 645)
      : (bar.idx <= 17);
    if (inTimeWindow && !windowBreakout) {
      windowBreakout = { bar, spike: round(spike) };
    } else if (!inTimeWindow && !windowBreakout && !lateBreakout) {
      lateBreakout = { bar, spike: round(spike) };
    }
  }

  const allBaselineSlice = enrichedBars.length > 4 ? enrichedBars.slice(1, -1) : enrichedBars.slice(0, -1);
  const allBaselineVol = median(allBaselineSlice.map((b) => b.v).filter((v) => v > 0));
  const lastVolSpike = allBaselineVol > 0 ? Math.max(...enrichedBars.slice(-2).map((b) => b.v)) / allBaselineVol : null;
  const orbBreakoutVolSpike = windowBreakout?.spike ?? round(lastVolSpike);

  const ret15m = pctChange(currentPrice, enrichedBars[Math.max(0, enrichedBars.length - 3)].o);
  const ret5m = pctChange(currentPrice, lastBar.o);

  const entryPrice = windowBreakout?.bar.c ?? currentPrice;
  const stopCandidates = [orbLow, liveVwap].filter((v) => v > 0 && v < entryPrice);
  const stopLoss = round(stopCandidates.length ? Math.max(...stopCandidates) : orbLow, 2);
  const stopSource = stopLoss === round(liveVwap, 2) && liveVwap > orbLow ? 'VWAP' : 'ORB Low';
  const riskPct = entryPrice > 0 && stopLoss != null ? round(((entryPrice - stopLoss) / entryPrice) * 100, 2) : null;
  const riskValid = riskPct != null && riskPct > 0 && riskPct <= INTRADAY_MAX_STOP_PCT;

  const target1 = round(entryPrice * 1.02, 2);  // +2.0% (1/3)
  const target2 = round(entryPrice * 1.035, 2); // +3.5% (1/3)
  const timeStopTarget = round(entryPrice * 1.0075, 2); // +0.75% within 45 min
  const trailStop5m = enrichedBars.length >= 2 ? round(enrichedBars[enrichedBars.length - 2].l, 2) : round(orbLow, 2);

  // Check 45-min progress rule (+0.75% within 45 min = 9 bars after breakout)
  let timeStopStalled = false;
  if (windowBreakout) {
    const startIdx = windowBreakout.bar.idx + 1;
    const afterBars = enrichedBars.slice(startIdx, startIdx + 9);
    if (afterBars.length >= 9) {
      const maxHighAfter = Math.max(...afterBars.map((b) => b.h));
      if (maxHighAfter < timeStopTarget) timeStopStalled = true;
    }
  }

  return {
    available: true,
    barCount: enrichedBars.length,
    orbHigh: round(orbHigh),
    orbLow: round(orbLow),
    orbState,
    orbBreakoutTriggered: Boolean(windowBreakout),
    orbBreakoutTime: windowBreakout?.bar.t ?? null,
    orbBreakoutPrice: windowBreakout?.bar.c ?? null,
    orbBreakoutVolSpike,
    lateBreakoutOnly: Boolean(lateBreakout && !windowBreakout),
    lateBreakoutTime: lateBreakout?.bar.t ?? null,
    ema9: round(ema9),
    ema20: round(ema20),
    rsi5m: round(rsi5m, 1),
    trend5m,
    volSpike5m: round(orbBreakoutVolSpike ?? lastVolSpike),
    ret5m: round(ret5m),
    ret15m: round(ret15m),
    stop5m: stopLoss,
    stopSource,
    trailStop5m,
    target1,
    target2,
    timeStopTarget,
    timeStopStalled,
    riskPct,
    riskValid,
    bars5m: enrichedBars.slice(-40).map(({ t, o, h, l, c, v, vwap: bv }) => ({ t, o, h, l, c, v, vwap: bv }))
  };
}

/**
 * Stage 1: Screens live bulk quotes against Step 1 (price, ₹100 Cr turnover, >=2.8% ADR, Stage-2 uptrend,
 * 0.5–4% gap-up open) and Step 2 (above VWAP, outperforming Nifty, sector/news/52W readiness).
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
  marketAboveVwap = true,
  sectorStat = null,
  newsInfo = null,
  high252 = null,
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

  const gapPct = pctChange(open, prevClose);
  const changePct = pctChange(ltp, prevClose);
  const openChangePct = pctChange(ltp, open);
  const vwapSpreadPct = pctChange(ltp, vwap);
  const effectiveFraction = Number.isFinite(sessionFraction) && sessionFraction > 0 && sessionFraction < 1
    ? Math.max(sessionFraction, 0.08)
    : 1;
  const projectedVolume = volume / effectiveFraction;
  const avgVol20 = finite(level?.avgVol20 ?? level?.medianVolume);
  const volumeRatio = avgVol20 && avgVol20 > 0 ? projectedVolume / avgVol20 : null;
  const tradedValue = volume * (vwap || ltp);
  const turnover20 = Math.max(finite(level?.avgTurnover20) ?? 0, finite(level?.medianTurnover) ?? 0) || null;

  // Step 1 pre-open / universe conditions
  const priceOk = ltp >= INTRADAY_MIN_PRICE && open >= INTRADAY_MIN_PRICE;
  const liquidityOk = turnover20 != null
    ? turnover20 >= INTRADAY_MIN_DAILY_TURNOVER
    : tradedValue >= 200_000_000;

  const bars = level?.recentBars ?? [];
  const adrFromBars = bars.length
    ? mean(bars.slice(-20).map((b) => ((b.l ?? b.low) > 0 ? (((b.h ?? b.high) - (b.l ?? b.low)) / (b.l ?? b.low)) * 100 : null)))
    : null;
  const atrPct = level?.atr14 && prevClose > 0 ? (level.atr14 / prevClose) * 100 : null;
  const typicalAdrPct = finite(level?.avgDailyRangePct) ?? adrFromBars ?? (atrPct != null ? atrPct * 1.15 : null);
  const volatileMoverOk = typicalAdrPct != null ? typicalAdrPct >= INTRADAY_MIN_ADR_PCT : dayRangePct >= 2.5;

  const uptrendOk = level?.ema50 != null ? ltp > level.ema50 : (changePct ?? 0) > 0;
  const gapOk = gapPct != null && gapPct >= 0.5 && gapPct <= 4.0;
  const aboveVwapOk = vwapSpreadPct != null && vwapSpreadPct > 0;
  const relativeChange = benchmarkChange != null && changePct != null ? changePct - benchmarkChange : null;
  const outperformingNifty = relativeChange == null || relativeChange > 0;

  const prevLast = finite(prevQuote?.lastPrice ?? prevQuote?.last_price);
  const prevAgeMs = prevQuote?.receivedAt ? nowMs - Number(prevQuote.receivedAt) : null;
  const recentPrev = prevLast != null && prevLast > 0 && (prevAgeMs == null || (prevAgeMs > 0 && prevAgeMs <= 25 * 60_000));
  const tickMovePct = recentPrev ? pctChange(ltp, prevLast) : null;

  // Step 6: 5-point discipline components (pre-5m; 5m breakout volume upgrades heavyEarlyVol in Stage 2)
  const resolvedHigh252 = finite(high252 ?? level?.high252 ?? level?.priorTwentyHigh);
  const near52wPct = resolvedHigh252 && resolvedHigh252 > 0 ? (ltp / resolvedHigh252) * 100 : null;
  const prevHigh = finite(level?.previousHigh);

  const hasNews = Boolean(newsInfo?.heading);
  const gapAbovePrevHigh = prevHigh != null ? open > prevHigh : false;
  const sectorStrong = Boolean(sectorStat?.strong);
  const heavyEarlyVol = (volumeRatio ?? 0) >= 2.0;
  const near52wHigh = near52wPct != null && near52wPct >= 90;

  const disciplineChecks = [
    { key: 'news', pass: hasNews, label: 'News catalyst' },
    { key: 'gapHold', pass: gapAbovePrevHigh, label: 'Gap > prev high' },
    { key: 'sector', pass: sectorStrong, label: 'Strong sector' },
    { key: 'volume', pass: heavyEarlyVol, label: 'Heavy volume' },
    { key: 'high52w', pass: near52wHigh, label: 'Near 52W high' }
  ];
  const score = disciplineChecks.filter((c) => c.pass).length;

  const eligible = priceOk && liquidityOk && volatileMoverOk && uptrendOk && gapOk && aboveVwapOk && outperformingNifty;
  if (!eligible) {
    return {
      eligible: false,
      symbol,
      instrumentKey,
      changePct: round(changePct),
      signal: 'Filtered out',
      score,
      rankScore: 0
    };
  }

  const turnoverCr = (turnover20 ?? tradedValue) / 10_000_000;
  const tradedValueCr = tradedValue / 10_000_000;
  const rankScore = round(
    score * 16
    + Math.min((volumeRatio ?? 1.2) * 4.5, 20)
    + Math.min((relativeChange ?? 0) * 2.5, 12)
    + Math.min((typicalAdrPct ?? dayRangePct) * 1.5, 9)
    + (marketAboveVwap ? 4 : 0),
    2
  );

  const stopRef = round(Math.max(effectiveLow, Math.min(vwap ?? ltp, open)), 2);
  const riskPct = ltp > 0 && stopRef != null ? round(((ltp - stopRef) / ltp) * 100, 2) : null;
  const activeTags = disciplineChecks.filter((c) => c.pass).map((c) => c.label);

  return {
    eligible: true,
    symbol,
    displayName,
    instrumentKey,
    businessTheme,
    businessSpecialization,
    side: 'LONG',
    strategyKey: 'ORB_15M',
    strategy: '15m ORB Breakout',
    signal: '15m ORB Breakout',
    tier: score >= 4 ? 'TRADE_READY' : 'WATCHLIST',
    confidence: score >= 4 ? 'Higher' : 'Moderate',
    score,
    rankScore,
    reason: activeTags.length ? activeTags.join(' · ') : `Gap +${round(gapPct, 1)}% · > VWAP`,
    newsHeadline: newsInfo?.heading ?? null,
    disciplineChecks,
    metrics: {
      ltp: round(ltp),
      open: round(open),
      high: round(effectiveHigh),
      low: round(effectiveLow),
      prevClose: round(prevClose),
      prevHigh: round(prevHigh),
      vwap: round(vwap),
      stopRef,
      stopSource: 'VWAP/Low',
      target1: round(ltp * 1.02, 2),
      target2: round(ltp * 1.035, 2),
      riskPct,
      gapPct: round(gapPct),
      changePct: round(changePct),
      openChangePct: round(openChangePct),
      vwapSpreadPct: round(vwapSpreadPct),
      tickMovePct: round(tickMovePct),
      rangePosition: round(rangePosition, 1),
      dayRangePct: round(dayRangePct),
      adrPct: round(typicalAdrPct),
      volumeRatio: round(volumeRatio),
      avgTurnoverCrores: round(turnoverCr),
      tradedValueCrores: round(tradedValueCr),
      relativeChange: round(relativeChange),
      high252: round(resolvedHigh252),
      near52wPct: round(near52wPct, 1),
      sectorAboveVwapPct: sectorStat?.aboveVwapPct ?? null,
      sectorStrong,
      marketAboveVwap,
      hasNews,
      gapAbovePrevHigh,
      orbBreakoutTriggered: false
    }
  };
}

/**
 * Stage 2: Validates 5-minute 15m ORB breakout rules (09:30–10:45 window, >=2x 5m volume, >VWAP, SL <= 1.5%),
 * updates the 5-pt discipline score, and calculates exact piece-wise profit targets & trailing 5m low.
 */
export function enrichCandidateWithFiveMinute(candidate, candles5m = []) {
  if (!candidate?.eligible) return candidate;
  const f = analyzeFiveMinuteCandles(candles5m, {
    ltp: candidate.metrics?.ltp,
    vwap: candidate.metrics?.vwap
  });
  if (!f.available) return candidate;

  // Reject late breakouts that only triggered after 10:45 IST, or stops exceeding 1.5%
  if (f.lateBreakoutOnly) {
    return { ...candidate, eligible: false, signal: 'Late breakout (>10:45 IST)', rankScore: 0 };
  }
  if (f.orbBreakoutTriggered && f.riskValid === false) {
    return { ...candidate, eligible: false, signal: 'Stop distance > 1.5%', rankScore: 0 };
  }

  const m = candidate.metrics ?? {};
  const heavyEarlyVol = (f.orbBreakoutVolSpike ?? f.volSpike5m ?? 0) >= 2.5 || (m.volumeRatio ?? 0) >= 2.5;
  const updatedChecks = (candidate.disciplineChecks ?? []).map((c) => (
    c.key === 'volume' ? { ...c, pass: c.pass || heavyEarlyVol } : c
  ));
  const score = updatedChecks.length ? updatedChecks.filter((c) => c.pass).length : (candidate.score ?? 0);
  const tradeReady = score >= 4 && f.orbBreakoutTriggered && f.riskValid && (m.vwapSpreadPct ?? 0) > 0;

  let bonus = 0;
  if (f.orbBreakoutTriggered) bonus += 18;
  if (f.orbState === 'ABOVE_ORB') bonus += 6;
  if (f.trend5m === 'UPTREND') bonus += 4;
  if (f.timeStopStalled) bonus -= 8;
  if (tradeReady) bonus += 15;

  const activeTags = updatedChecks.filter((c) => c.pass).map((c) => c.label);

  return {
    ...candidate,
    strategyKey: 'ORB_15M',
    strategy: '15m ORB Breakout',
    signal: f.orbBreakoutTriggered ? '15m ORB Breakout' : 'ORB Forming',
    tier: tradeReady ? 'TRADE_READY' : 'WATCHLIST',
    confidence: tradeReady ? 'Higher' : 'Moderate',
    score,
    disciplineChecks: updatedChecks,
    rankScore: round((candidate.rankScore ?? 0) + bonus + (score - (candidate.score ?? 0)) * 16, 2),
    reason: activeTags.length ? activeTags.join(' · ') : candidate.reason,
    metrics: {
      ...m,
      heavyEarlyVol,
      stopRef: f.stop5m ?? m.stopRef,
      stopSource: f.stopSource ?? m.stopSource,
      trailStop5m: f.trailStop5m,
      target1: f.target1 ?? m.target1,
      target2: f.target2 ?? m.target2,
      timeStopTarget: f.timeStopTarget,
      timeStopStalled: f.timeStopStalled,
      riskPct: f.riskPct ?? m.riskPct,
      riskValid: f.riskValid,
      orbHigh: f.orbHigh,
      orbLow: f.orbLow,
      orbState: f.orbState,
      orbBreakoutTriggered: f.orbBreakoutTriggered,
      orbBreakoutTime: f.orbBreakoutTime,
      orbBreakoutPrice: f.orbBreakoutPrice,
      orbBreakoutVolSpike: f.orbBreakoutVolSpike,
      ema9_5m: f.ema9,
      ema20_5m: f.ema20,
      rsi5m: f.rsi5m,
      trend5m: f.trend5m,
      volSpike5m: f.volSpike5m,
      ret5m: f.ret5m,
      ret15m: f.ret15m,
      barCount5m: f.barCount,
      bars5m: f.bars5m
    }
  };
}

/**
 * Ranks and selects the top Stage-1 15m ORB candidates (`limit` max) ready for 5-min candle verification.
 */
export function scanCashIntradayUniverse({
  universe = [],
  quotesByKey = new Map(),
  prevQuotesByKey = new Map(),
  levelsByKey = new Map(),
  newsByKey = new Map(),
  high252ByKey = new Map(),
  benchmarkChange = null,
  marketAboveVwap = true,
  sessionFraction = 1,
  limit = 35,
  scannedAt = Date.now()
}) {
  const sectorStats = computeSectorIntradayStrength(universe, quotesByKey);
  let evaluated = 0;
  let advancing = 0;
  let declining = 0;
  const longs = [];

  for (const stock of universe) {
    const key = stock.instrument_key ?? stock.instrumentKey;
    if (!key) continue;
    const quote = quotesByKey.get(key);
    if (!quote) continue;
    evaluated += 1;
    const theme = String(stock.business_theme ?? stock.businessTheme ?? stock.sector ?? '').trim();
    const analysis = analyzeCashIntradayQuote({
      symbol: stock.symbol,
      displayName: stock.display_name ?? stock.displayName ?? stock.symbol,
      instrumentKey: key,
      businessTheme: theme,
      businessSpecialization: stock.business_specialization ?? stock.businessSpecialization ?? '',
      quote,
      prevQuote: prevQuotesByKey.get(key) ?? null,
      level: levelsByKey.get(key) ?? null,
      benchmarkChange,
      marketAboveVwap,
      sectorStat: theme ? (sectorStats.get(theme) ?? null) : null,
      newsInfo: newsByKey.get(key) ?? null,
      high252: high252ByKey.get(key) ?? null,
      sessionFraction,
      nowMs: scannedAt
    });
    if ((analysis.changePct ?? analysis.metrics?.changePct ?? 0) > 0) advancing += 1;
    else if ((analysis.changePct ?? analysis.metrics?.changePct ?? 0) < 0) declining += 1;
    if (!analysis.eligible) continue;
    longs.push({ ...analysis, scannedAt });
  }

  const byRank = (left, right) => (right.score ?? 0) - (left.score ?? 0)
    || (right.rankScore ?? 0) - (left.rankScore ?? 0)
    || (right.metrics?.tradedValueCrores ?? 0) - (left.metrics?.tradedValueCrores ?? 0);
  longs.sort(byRank);

  const combined = longs.slice(0, limit);
  const strongSectors = [...sectorStats.values()].filter((s) => s.strong).length;

  return {
    scannedAt,
    evaluated,
    advancing,
    declining,
    benchmarkChange: round(benchmarkChange),
    marketAboveVwap,
    strongSectors,
    sessionFraction: round(sessionFraction, 3),
    totalEligibleLongs: longs.length,
    totalEligibleShorts: 0,
    longCount: combined.length,
    shortCount: 0,
    tradeReadyCount: combined.filter((r) => r.tier === 'TRADE_READY').length,
    strategyCounts: {
      ORB_15M: combined.length
    },
    rows: combined
  };
}
