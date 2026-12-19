/**
 * Pure mathematical and technical indicator primitives for MarketScope daily swing strategies.
 * Uses Wilder's smoothing for ATR/RSI, SMA-seeded EMA, and zero external dependencies.
 */

export function finite(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function round(value, digits = 2) {
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
}

export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function clip01(value) {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0;
}

export function mean(values) {
  let sum = 0;
  let count = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

export function median(values) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length & 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function stddev(values) {
  const avg = mean(values);
  if (avg == null) return null;
  let sq = 0;
  let count = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      const d = v - avg;
      sq += d * d;
      count += 1;
    }
  }
  return count > 0 ? Math.sqrt(sq / count) : null;
}

export function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const mult = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    ema = values[i] * mult + ema * (1 - mult);
    out[i] = ema;
  }
  return out;
}

export function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function rsiSeries(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function atrSeries(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  const trs = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i += 1) {
    const prevC = candles[i - 1].close;
    trs[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevC),
      Math.abs(candles[i].low - prevC)
    );
  }
  let atr = 0;
  for (let i = 1; i <= period; i += 1) atr += trs[i];
  atr /= period;
  out[period] = atr;
  for (let i = period + 1; i < candles.length; i += 1) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function macdAtEnd(closes) {
  if (closes.length < 35) return null;
  const e12 = emaSeries(closes, 12);
  const e26 = emaSeries(closes, 26);
  const line = [];
  for (let i = 0; i < closes.length; i += 1) {
    if (e12[i] != null && e26[i] != null) line.push(e12[i] - e26[i]);
  }
  if (line.length < 11) return null;
  const sigSeries = emaSeries(line, 9);
  const currLine = line.at(-1);
  const prevLine = line.at(-2);
  const currSig = sigSeries.at(-1);
  const prevSig = sigSeries.at(-2);
  const prev2Line = line.at(-3);
  const prev2Sig = sigSeries.at(-3);
  if (currSig == null || prevSig == null) return null;
  return {
    line: round(currLine, 3),
    signal: round(currSig, 3),
    hist: round(currLine - currSig, 3),
    prevHist: round(prevLine - prevSig, 3),
    prev2Hist: prev2Sig == null ? null : round(prev2Line - prev2Sig, 3)
  };
}

export function bollingerSeries(closes, period = 20, mult = 2) {
  const sma = smaSeries(closes, period);
  return closes.map((_, i) => {
    if (sma[i] == null || i < period - 1) return null;
    const sd = stddev(closes.slice(i - period + 1, i + 1));
    if (sd == null || sma[i] <= 0) return null;
    const upper = sma[i] + mult * sd;
    const lower = sma[i] - mult * sd;
    const bbw = ((upper - lower) / sma[i]) * 100;
    return { mid: sma[i], upper, lower, bbw };
  });
}

export function keltnerSeries(candles, ema20Arr, atr20Arr, mult = 1.5) {
  return candles.map((_, i) => {
    const mid = ema20Arr[i];
    const atr = atr20Arr[i];
    if (mid == null || atr == null) return null;
    return { mid, upper: mid + mult * atr, lower: mid - mult * atr };
  });
}

export function returnN(closes, n) {
  if (closes.length <= n) return null;
  const base = closes[closes.length - 1 - n];
  const cur = closes[closes.length - 1];
  return base > 0 ? ((cur - base) / base) * 100 : null;
}

export function directionalEfficiency(closes, n) {
  if (closes.length <= n) return null;
  const slice = closes.slice(-n - 1);
  let path = 0;
  for (let i = 1; i < slice.length; i += 1) path += Math.abs(slice[i] - slice[i - 1]);
  if (path <= 0) return 0;
  return (slice.at(-1) - slice[0]) / path;
}

export function linearRegressionR2(closes, windowSize = 40) {
  const sample = closes.slice(-Math.min(windowSize, closes.length));
  const n = sample.length;
  if (n < 15) return { r2: 0, slopePctPerBar: 0 };
  const meanX = (n - 1) / 2;
  const meanY = mean(sample);
  if (!meanY || meanY <= 0) return { r2: 0, slopePctPerBar: 0 };
  let ssTot = 0;
  let ssCov = 0;
  let ssX = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = i - meanX;
    const dy = sample[i] - meanY;
    ssX += dx * dx;
    ssCov += dx * dy;
    ssTot += dy * dy;
  }
  const slope = ssX > 0 ? ssCov / ssX : 0;
  let ssRes = 0;
  for (let i = 0; i < n; i += 1) {
    const pred = meanY + slope * (i - meanX);
    const err = sample[i] - pred;
    ssRes += err * err;
  }
  const r2 = ssTot > 0 ? clamp(1 - ssRes / ssTot, 0, 1) : 0;
  return { r2: round(r2, 3), slopePctPerBar: round((slope / meanY) * 100, 3) };
}

/**
 * Fits y = a*x^2 + b*x + c over normalized x in [-1, 1] for U-shaped cup validation.
 */
export function quadraticFit(closes) {
  const n = closes.length;
  if (n < 12) return null;
  const avgY = mean(closes);
  if (!avgY || avgY <= 0) return null;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  let sy = 0;
  let sxy = 0;
  let sx2y = 0;
  const xs = [];
  const ys = [];
  for (let i = 0; i < n; i += 1) {
    const x = -1 + (2 * i) / (n - 1);
    const y = closes[i] / avgY;
    xs.push(x);
    ys.push(y);
    const x2 = x * x;
    s0 += 1;
    s1 += x;
    s2 += x2;
    s3 += x2 * x;
    s4 += x2 * x2;
    sy += y;
    sxy += x * y;
    sx2y += x2 * y;
  }
  // Solve 3x3 normal equations [s4 s3 s2; s3 s2 s1; s2 s1 s0] * [a; b; c] = [sx2y; sxy; sy]
  const m = [
    [s4, s3, s2, sx2y],
    [s3, s2, s1, sxy],
    [s2, s1, s0, sy]
  ];
  for (let col = 0; col < 3; col += 1) {
    let pivotRow = col;
    for (let r = col + 1; r < 3; r += 1) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivotRow][col])) pivotRow = r;
    }
    if (Math.abs(m[pivotRow][col]) < 1e-12) return null;
    if (pivotRow !== col) [m[col], m[pivotRow]] = [m[pivotRow], m[col]];
    const div = m[col][col];
    for (let j = col; j < 4; j += 1) m[col][j] /= div;
    for (let r = 0; r < 3; r += 1) {
      if (r === col) continue;
      const factor = m[r][col];
      for (let j = col; j < 4; j += 1) m[r][j] -= factor * m[col][j];
    }
  }
  const [a, b, c] = [m[0][3], m[1][3], m[2][3]];
  const meanY = sy / n;
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i += 1) {
    const x = xs[i];
    const pred = a * x * x + b * x + c;
    ssRes += (ys[i] - pred) ** 2;
    ssTot += (ys[i] - meanY) ** 2;
  }
  const r2 = ssTot > 0 ? clamp(1 - ssRes / ssTot, 0, 1) : 0;
  return { a: round(a, 4), b: round(b, 4), c: round(c, 4), r2: round(r2, 3) };
}

/**
 * Extracts confirmed fractal swing highs and swing lows using `radius` candles on either side.
 */
export function findSwings(candles, radius = 3) {
  const highs = [];
  const lows = [];
  const len = candles.length;
  for (let i = radius; i < len - radius; i += 1) {
    const h = candles[i].high;
    const l = candles[i].low;
    let isHigh = true;
    let isLow = true;
    for (let k = i - radius; k <= i + radius; k += 1) {
      if (k === i) continue;
      if (candles[k].high > h) isHigh = false;
      if (candles[k].low < l) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highs.push({ idx: i, price: h, close: candles[i].close });
    if (isLow) lows.push({ idx: i, price: l, close: candles[i].close });
  }
  return { highs, lows };
}

/**
 * Normalized graduated spike penalty (Section 3):
 * <=4%: 0, >4-6%: 2, >6-8%: 4, >8-10%: 7, >10%: 10.
 */
function spikePenaltyForMove(absPct) {
  if (absPct <= 4) return 0;
  if (absPct <= 6) return 2;
  if (absPct <= 8) return 4;
  if (absPct <= 10) return 7;
  return 10;
}

/**
 * Measures single-window chart cleanliness (Items 2, 3, 7):
 * C_n = 45 * R^2 + 35 * ER + max(0, 20 - totalSpikePenalty * (20 / lookbackDays))
 */
export function computeChartCleanliness(candles = [], windowSize = 20) {
  const sample = candles.slice(-Math.min(windowSize, candles.length));
  const n = sample.length;
  const minRequired = Math.min(8, Math.max(6, Math.floor(windowSize * 0.7)));
  if (n < minRequired) {
    return { r2: 0, slopePctPerBar: 0, efficiency: 0, smoothness: 0, spikePenalty: 0, jaggedCount: 0, score: 0 };
  }
  const closes = sample.map((c) => c.close);
  const { r2, slopePctPerBar } = linearRegressionR2(closes, n);

  let pathSum = 0;
  let totalSpikePenalty = 0;
  let jaggedCount = 0;
  for (let i = 1; i < n; i += 1) {
    const prevC = sample[i - 1].close;
    const diff = Math.abs(sample[i].close - prevC);
    pathSum += diff;
    if (prevC > 0) {
      const pct = (diff / prevC) * 100;
      totalSpikePenalty += spikePenaltyForMove(pct);
      if (pct > 8) jaggedCount += 1;
    }
  }
  const lookbackDays = Math.max(n - 1, 1);
  const netMove = Math.abs(sample[n - 1].close - sample[0].close);
  const efficiency = pathSum > 0 ? clamp(netMove / pathSum, 0, 1) : 0;
  const smoothness = Math.max(0, 20 - totalSpikePenalty * (20 / lookbackDays));
  const score = Math.round(clamp(r2 * 45 + efficiency * 35 + smoothness, 0, 100));
  return {
    r2,
    slopePctPerBar,
    efficiency: round(efficiency, 3),
    smoothness: round(smoothness, 2),
    spikePenalty: round(totalSpikePenalty, 1),
    jaggedCount,
    score
  };
}

/**
 * Weighted multi-horizon cleanliness for short/swing trading (Item 1 & Item 7):
 * FinalCleanliness = 0.30 * C_10 + 0.45 * C_20 + 0.25 * C_40
 */
export function computeCompositeCleanliness(candles = []) {
  const clean10 = computeChartCleanliness(candles, 10);
  const clean20 = computeChartCleanliness(candles, 20);
  const clean40 = computeChartCleanliness(candles, 40);
  const score = candles.length >= 20
    ? Math.round(clamp(clean10.score * 0.30 + clean20.score * 0.45 + clean40.score * 0.25, 0, 100))
    : clean10.score;
  return {
    score,
    c10: clean10.score,
    c20: clean20.score,
    c40: clean40.score,
    r2: clean20.r2,
    r2Long: clean40.r2,
    slopePctPerBar20: clean20.slopePctPerBar,
    efficiency: clean20.efficiency,
    efficiencyLong: clean40.efficiency,
    jaggedCount: clean40.jaggedCount,
    clean10,
    clean20,
    clean40
  };
}

/**
 * HH_n and LL_n over the previous `n` completed sessions excluding the signal candle.
 */
export function priorWindowExtremes(candles, n, excludeLast = 1) {
  const end = candles.length - excludeLast;
  const start = Math.max(0, end - n);
  if (end <= start) return { hh: null, ll: null, rcPct: null };
  let hh = -Infinity;
  let ll = Infinity;
  for (let i = start; i < end; i += 1) {
    if (candles[i].high > hh) hh = candles[i].high;
    if (candles[i].low < ll) ll = candles[i].low;
  }
  const rcPct = hh > 0 && ll < Infinity ? ((hh - ll) / hh) * 100 : null;
  return { hh, ll, rcPct };
}
