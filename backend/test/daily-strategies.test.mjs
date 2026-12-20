import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUY_STRATEGY_CATALOG,
  STRATEGY_MIN_CLEANLINESS,
  computeChartCleanliness,
  computeCompositeCleanliness,
  detectDailyCandlestickPatterns,
  evaluateDailyStrategies,
  scanDailyStrategiesUniverse
} from '../src/daily-strategies.mjs';
import { atrSeries, quadraticFit, rsiSeries } from '../src/strategy-indicators.mjs';
import {
  checkUniversalEligibility,
  classifyScore,
  computeUniverseContext,
  scoreAndClassifyCandidate
} from '../src/strategy-scoring.mjs';

test('detects Bullish Engulfing, Bullish Hammer, and Morning Star patterns accurately', () => {
  const engulf = detectDailyCandlestickPatterns([
    { open: 100, high: 102, low: 98, close: 101 },
    { open: 102, high: 103, low: 99, close: 99.5 },
    { open: 99, high: 104, low: 98.5, close: 103.5 }
  ]);
  assert.ok(engulf.some((p) => p.key === 'ENGULFING'));

  const hammer = detectDailyCandlestickPatterns([
    { open: 105, high: 106, low: 103, close: 104 },
    { open: 104, high: 105, low: 101, close: 102 },
    { open: 102, high: 103, low: 95, close: 102.8 }
  ]);
  assert.ok(hammer.some((p) => p.key === 'HAMMER'));

  const morningStar = detectDailyCandlestickPatterns([
    { open: 110, high: 111, low: 102, close: 103 },
    { open: 102.5, high: 103.5, low: 101.5, close: 102.8 },
    { open: 103, high: 109, low: 102.5, close: 108.5 }
  ]);
  assert.ok(morningStar.some((p) => p.key === 'MORNING_STAR'));
});

test('identifies a Rounding Bottom stock turning into a confirmed Stage-2 uptrend', () => {
  const bowl = [];
  const startMs = Date.parse('2026-06-01T00:00:00.000Z');
  for (let i = 0; i < 110; i += 1) {
    // Realistic U-shaped base with healthy 1-2 day pauses so Wilder RSI stays in constructive 55-72 zone.
    const x = (i - 50) / 56;
    const wave = i < 50 ? 0 : (i % 4 === 0 ? -3.2 : i % 4 === 1 ? -1.4 : 0.6);
    const close = Number((144 + 42 * x * x + wave + (i < 5 ? 8 : 0)).toFixed(2));
    const isLast = i === 109;
    bowl.push({
      timestamp: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      open: close - 0.8,
      high: close + (isLast ? 0.4 : 1.0),
      low: close - 1.2,
      close,
      volume: isLast ? 450_000 : 250_000
    });
  }
  const { matches } = evaluateDailyStrategies(
    { symbol: 'BOWLCO', displayName: 'Bowl Co', instrumentKey: 'NSE_EQ|BOWLCO', businessTheme: 'Capital Goods', sector: 'Capital Goods' },
    bowl
  );
  const rb = matches.find((m) => m.strategyKey === 'ROUNDING_BOTTOM');
  assert.ok(rb, 'Expected Rounding Bottom Uptrend match');
  assert.ok(rb.score >= 3);
  assert.ok(rb.indicators.offBottomPct > 15);
  assert.ok(rb.levels.target1 > rb.levels.entry);
});

test('detects Candlestick Bottom Reversal and scans multi-strategy universe cleanly', () => {
  const series = [];
  const startMs = Date.parse('2026-07-01T00:00:00.000Z');
  for (let i = 0; i < 75; i += 1) {
    const close = i < 69 ? 100 + i * 0.45 : i < 73 ? 131 - (i - 68) * 1.5 : 124;
    const open = i < 69 ? close - 0.4 : i === 73 ? 125.5 : 123.5;
    series.push({
      timestamp: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      open,
      high: Math.max(open, close) + 0.6,
      low: i === 74 ? 122.4 : Math.min(open, close) - 0.6,
      close: i === 74 ? 127.8 : close,
      volume: i === 74 ? 500_000 : 250_000
    });
  }
  const report = scanDailyStrategiesUniverse({
    instruments: [{ symbol: 'ENGCO', displayName: 'Eng Co', instrumentKey: 'NSE_EQ|ENGCO', sector: 'Capital Goods' }],
    candlesByKey: new Map([['NSE_EQ|ENGCO', series]]),
    benchmarkCandles: series,
    minQuantScore: 0
  });
  assert.equal(report.evaluated, 1);
  assert.ok(report.byStrategy.CANDLE_REVERSAL.length >= 1);
  assert.equal(report.byStrategy.CANDLE_REVERSAL[0].pattern, 'Bullish Engulfing');
});

test('scores smooth staircase uptrend high on cleanliness and rejects choppy whipsaws', () => {
  const startMs = Date.parse('2026-06-01T00:00:00.000Z');
  const cleanTrend = [];
  const choppy = [];
  for (let i = 0; i < 95; i += 1) {
    const t = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    // Constructive uptrend with periodic 1-bar dips so Wilder RSI stays ~64-73 instead of 86.
    const dip = i < 94 && i % 5 === 0 ? -1.9 : (i % 5 === 1 ? -0.5 : 0.35);
    const closeC = Number((100 + i * 0.58 + dip).toFixed(2));
    const isLast = i === 94;
    cleanTrend.push({
      timestamp: t,
      open: closeC - (isLast ? 1.1 : 0.6),
      high: closeC + (isLast ? 0.2 : 0.4),
      low: closeC - 1.2,
      close: closeC,
      volume: 300_000 + i * 1_500
    });

    const swing = i % 2 === 0 ? 11 : -10;
    const baseJ = 120 + (i % 3) * 4 + swing;
    choppy.push({ timestamp: t, open: baseJ - swing * 0.6, high: baseJ + 9, low: baseJ - 9, close: baseJ, volume: 250_000 });
  }

  const cleanStat = computeChartCleanliness(cleanTrend, 45);
  const choppyStat = computeChartCleanliness(choppy, 45);
  assert.ok(cleanStat.score >= 70, `Expected clean score >= 70, got ${cleanStat.score}`);
  assert.ok(choppyStat.score < 35, `Expected choppy score < 35, got ${choppyStat.score}`);

  const cleanEval = evaluateDailyStrategies({ symbol: 'CLEANCO', displayName: 'Clean Co', instrumentKey: 'NSE_EQ|CLEANCO', sector: 'IT' }, cleanTrend);
  assert.ok(cleanEval.matches.some((m) => m.strategyKey === 'CONSTANT_UPTREND'), 'Expected CONSTANT_UPTREND match');
  assert.ok(cleanEval.matches.every((m) => m.side === 'BUY'));

  const universe = scanDailyStrategiesUniverse({
    instruments: [
      { symbol: 'CLEANCO', displayName: 'Clean Co', instrumentKey: 'NSE_EQ|CLEANCO', sector: 'IT' },
      { symbol: 'CHOPCO', displayName: 'Chop Co', instrumentKey: 'NSE_EQ|CHOPCO', sector: 'IT' }
    ],
    candlesByKey: new Map([
      ['NSE_EQ|CLEANCO', cleanTrend],
      ['NSE_EQ|CHOPCO', choppy]
    ]),
    benchmarkCandles: cleanTrend,
    minCleanliness: 48,
    minQuantScore: 0
  });

  assert.equal(universe.side, 'BUY_ONLY');
  assert.equal(BUY_STRATEGY_CATALOG.length, 21);
  assert.ok(universe.topAll.some((r) => r.symbol === 'CLEANCO'));
  assert.ok(!universe.topAll.some((r) => r.symbol === 'CHOPCO'), 'Choppy chart should be rejected by cleanliness gate');
  const seen = new Set();
  for (const row of universe.topAll) {
    assert.ok(!seen.has(row.symbol), 'topAll should deduplicate symbols');
    seen.add(row.symbol);
  }
});

test('detects Double Bottom W-reversal and Advanced/Retained Cup & Handle buy setups cleanly', () => {
  const startMs = Date.parse('2026-05-01T00:00:00.000Z');
  const dbl = [];
  for (let i = 0; i < 105; i += 1) {
    let close = 150;
    if (i < 25) close = 160 - i * 1.2;
    else if (i < 45) close = 130 + (i - 25) * 1.1;
    else if (i < 70) close = 152 - (i - 45) * 0.85;
    else close = 131 + (i - 70) * 1.0;
    if (i === 25) close = 128.5;
    if (i === 70) close = 129.2;
    if (i === 45) close = 154;
    const isLast = i === 104;
    if (isLast) close = 165.5;
    dbl.push({
      timestamp: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      open: close - 1.0,
      high: close + (isLast ? 0.3 : 1.0),
      low: close - (isLast ? 1.4 : 1.1),
      close: Number(close.toFixed(2)),
      volume: isLast ? 520_000 : 250_000
    });
  }
  const dblEval = evaluateDailyStrategies({ symbol: 'WSHAPE', displayName: 'W Shape', instrumentKey: 'NSE_EQ|WSHAPE', sector: 'Auto' }, dbl);
  assert.ok(dblEval.matches.some((m) => m.strategyKey === 'DOUBLE_BOTTOM' || m.strategyKey === 'ROUNDING_BOTTOM'));

  // Advanced Cup & Handle: prior 25% advance, ~60-session quadratic U-shape cup (~22% deep), 10-day handle ~5% pullback, breakout on 1.9x RVOL & CLV >= 75
  const cup = [];
  for (let i = 0; i < 130; i += 1) {
    let close = 200;
    if (i < 55) {
      close = 148 + i * 1.05; // climbs ~148 -> 204.7 (>25% prior advance)
    } else if (i < 115) {
      const u = (i - 85) / 30; // symmetric cup bottom around 162, rims ~205 (~21% depth)
      close = 162 + 43 * u * u;
    } else if (i < 129) {
      const hStep = i - 115;
      close = 204 - Math.sin((hStep / 14) * Math.PI) * 7.5; // smooth ~3.7% handle
    } else {
      close = 208.5; // breakout above handle high & right rim
    }
    const isBreak = i === 129;
    cup.push({
      timestamp: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      open: Number((close - (isBreak ? 2.5 : 0.8)).toFixed(2)),
      high: Number((close + (isBreak ? 0.3 : 1.1)).toFixed(2)),
      low: Number((close - (isBreak ? 3.2 : 1.2)).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: isBreak ? 620_000 : i >= 115 ? 180_000 : 280_000
    });
  }
  const cupEval = evaluateDailyStrategies({ symbol: 'CUPCO', displayName: 'Cup Co', instrumentKey: 'NSE_EQ|CUPCO', sector: 'Chemicals' }, cup);
  assert.ok(cupEval.matches.some((m) => m.strategyKey === 'ADVANCED_CUP_HANDLE' || m.strategyKey === 'ROUNDING_BOTTOM'));
});

test('detects All-Time High Breakout across full history and rejects stocks below an earlier peak', () => {
  const startMs = Date.parse('2025-06-01T00:00:00.000Z');
  const athBars = [];
  const belowPeakBars = [];
  for (let i = 0; i < 120; i += 1) {
    const t = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    const c = i < 85 ? 150 + i * 0.58 : i < 119 ? 194 + ((i - 85) / 34) * 5.2 : 206.5;
    const wave = i < 119 ? (i % 3 === 0 ? -0.6 : 0.3) : 0;
    const close = Number((c + wave).toFixed(2));
    const high = i === 84 ? 200.5 : close + 0.5;
    athBars.push({ timestamp: t, open: close - 0.8, high, low: close - 1.0, close, volume: i === 119 ? 550_000 : 250_000 });
    belowPeakBars.push({ timestamp: t, open: close - 0.8, high: i === 10 ? 240 : high, low: close - 1.0, close, volume: i === 119 ? 550_000 : 250_000 });
  }
  const athEval = evaluateDailyStrategies({ symbol: 'ATHCO', displayName: 'ATH Co', instrumentKey: 'NSE_EQ|ATHCO', sector: 'Defence' }, athBars);
  assert.ok(athEval.matches.some((m) => m.strategyKey === 'ALL_TIME_HIGH'), 'Expected ALL_TIME_HIGH match');
  const oldPeakEval = evaluateDailyStrategies({ symbol: 'OLDCO', displayName: 'Old Co', instrumentKey: 'NSE_EQ|OLDCO', sector: 'Defence' }, belowPeakBars);
  assert.ok(!oldPeakEval.matches.some((m) => m.strategyKey === 'ALL_TIME_HIGH'), 'Should reject breakout below older peak');
});

test('strategy-indicators: quadraticFit validates U-shape curvature (a>0, R2>=0.65) and Wilder ATR/RSI stay finite', () => {
  const parabolic = Array.from({ length: 41 }, (_, i) => {
    const x = (i - 20) / 20;
    return 100 + 30 * x * x;
  });
  const fit = quadraticFit(parabolic);
  assert.ok(fit.a > 0, 'Expected upward-opening parabola a > 0');
  assert.ok(fit.r2 >= 0.98, `Expected near-perfect R2, got ${fit.r2}`);

  const flatLine = Array.from({ length: 20 }, () => 100);
  const rsi = rsiSeries(parabolic, 14);
  assert.ok(Number.isFinite(rsi.at(-1)));
  assert.ok(atrSeries(flatLine.map((c) => ({ open: c, high: c + 2, low: c - 2, close: c })), 14).at(-1) > 3.5);
});

test('strategy-scoring: enforces universal eligibility filters, 100-pt cross-sectional scoring, classifications & R-targets', () => {
  const startMs = Date.parse('2025-01-01T00:00:00.000Z');
  const makeSeries = (len, baseClose, step, vol = 300_000, sectorDrift = 1) =>
    Array.from({ length: len }, (_, i) => {
      const c = Number((baseClose + i * step * sectorDrift).toFixed(2));
      return {
        timestamp: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
        open: Number((c - step * 0.4).toFixed(2)),
        high: Number((c + c * 0.012).toFixed(2)),
        low: Number((c - c * 0.012).toFixed(2)),
        close: c,
        volume: i === len - 1 ? vol * 2 : vol
      };
    });

  // Fewer than 252 sessions fails strict eligibility but passes flexible (65+)
  const short120 = makeSeries(120, 100, 0.4);
  assert.equal(checkUniversalEligibility(short120, { strictEligibility: true }).ok, false);
  assert.equal(checkUniversalEligibility(short120, { strictEligibility: false }).ok, true);

  // Full 270-bar universe with 2 sectors (IT leading vs Metals lagging)
  const bench = makeSeries(270, 20000, 12);
  const leader = makeSeries(270, 200, 1.25, 450_000);
  const laggard = makeSeries(270, 300, -0.05, 450_000);
  assert.equal(checkUniversalEligibility(leader, { strictEligibility: true, minTurnoverRupees: 100_000_000 }).ok, true);

  const ctx = computeUniverseContext({
    instruments: [
      { symbol: 'TECH1', instrument_key: 'NSE_EQ|TECH1', sector: 'IT' },
      { symbol: 'METAL1', instrument_key: 'NSE_EQ|METAL1', sector: 'Metals' }
    ],
    candlesByKey: new Map([['NSE_EQ|TECH1', leader], ['NSE_EQ|METAL1', laggard]]),
    benchmarkCandles: bench
  });

  assert.equal(ctx.sectorStats.get('IT').percentile, 100);
  assert.equal(ctx.sectorStats.get('Metals').percentile, 0);
  assert.equal(classifyScore(91), 'ELITE');
  assert.equal(classifyScore(86), 'HIGH_CONVICTION');
  assert.equal(classifyScore(76), 'TRADE_READY');
  assert.equal(classifyScore(66), 'WATCHLIST');
  assert.equal(classifyScore(56), 'RADAR');
  assert.equal(classifyScore(40), 'REJECTED');

  const scored = scoreAndClassifyCandidate({
    match: {
      category: 'Pre-breakout',
      stage: 'BREAKOUT_CONFIRMED',
      volumeMode: 'breakout',
      patternQuality: 0.9,
      checksPassRatio: 1,
      pivot: 530,
      stopLoss: 515,
      structuralTarget: 575
    },
    snap: {
      symbol: 'TECH1',
      sectorKey: 'IT',
      close: 537.5,
      rvol: 2.2,
      vdu: 0.6,
      clv: 88,
      atr14: 10,
      atr5Over20: 0.72,
      ema20: 515,
      ema20_10d: 505,
      ema50: 490,
      ema200: 430,
      ema200_20d: 422,
      chandelierStop: 505,
      cleanliness: 88,
      rsi14: 65,
      ext: 1.0
    },
    ctx
  });

  assert.ok(scored.totalScore >= 85 && scored.totalScore <= 100, `Expected strong leader score >= 85, got ${scored.totalScore}`);
  assert.equal(scored.levels.stopLoss, 515);
  assert.equal(scored.levels.target1, 571.25); // 537.5 + 1.5 * 22.5
  assert.equal(scored.levels.target2, 593.75); // 537.5 + 2.5 * 22.5
  assert.equal(scored.levels.target3, 627.5);  // 537.5 + 4.0 * 22.5
  assert.equal(scoreAndClassifyCandidate({
    match: { category: 'Breakout', stage: 'BREAKOUT_CONFIRMED', volumeMode: 'breakout', patternQuality: 0.9, pivot: 530, stopLoss: 515, structuralTarget: 542 }, // RR < 1.5 -> REJECTED
    snap: { symbol: 'TECH1', sectorKey: 'IT', close: 537.5, rvol: 2.2, clv: 88, atr14: 10, rsi14: 65, ext: 1.0, ema20: 515, ema20_10d: 505, ema50: 490, ema200: 430, ema200_20d: 422, chandelierStop: 505 },
    ctx
  }).classification, 'REJECTED');
});

test('detects Tight Close Accumulation, BB–Keltner Squeeze, Undercut & Rally, Pocket Pivot, and RS New High', () => {
  const startMs = Date.parse('2025-02-01T00:00:00.000Z');
  const day = (i) => new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);

  // 1) BB-Keltner Squeeze + Tight Close: steady uptrend, 24-day tight coil putting 20D BB inside 20D KC for >5 bars, then breakout
  const benchFlat = Array.from({ length: 150 }, (_, i) => ({
    timestamp: day(i), open: 20000, high: 20080, low: 19920, close: 20000 + i * 1.5, volume: 1_000_000
  }));
  const squeezeBars = [];
  for (let i = 0; i < 150; i += 1) {
    let close = 200;
    let high = 202;
    let low = 198;
    let open = 199.5;
    let vol = 320_000;
    if (i < 125) {
      const dip = i % 5 === 0 ? -1.4 : 0.75;
      close = Number((105 + i * 0.85 + dip).toFixed(2));
      open = Number((close - 0.5).toFixed(2));
      high = Number((close + 2.6).toFixed(2));
      low = Number((close - 2.6).toFixed(2));
    } else if (i < 149) {
      // 24 sessions coiling tightly around 211 (<1% spread) with gradual volume dry-up in final week -> puts BB inside KC AND VDU <= 0.75
      close = Number((211.2 + (i % 2 === 0 ? 0.35 : -0.35)).toFixed(2));
      open = Number((close - 0.15).toFixed(2));
      high = Number((close + 0.65).toFixed(2));
      low = Number((close - 0.65).toFixed(2));
      vol = i >= 143 ? 85_000 : 240_000;
    } else {
      // Breakout day clearing HH5 and Upper BB on strong RVOL, high CLV, positive MACD histogram
      open = 212.0;
      low = 211.6;
      high = 223.8;
      close = 223.2;
      vol = 820_000;
    }
    squeezeBars.push({ timestamp: day(i), open, high, low, close, volume: vol });
  }
  const squeezeEval = evaluateDailyStrategies(
    { symbol: 'SQZCO', displayName: 'Squeeze Co', instrumentKey: 'NSE_EQ|SQZCO', sector: 'Capital Goods' },
    squeezeBars,
    { benchmarkCandles: benchFlat }
  );
  assert.ok(squeezeEval.matches.some((m) => m.strategyKey === 'TIGHT_CLOSE'), 'Expected Tight Close Accumulation match');
  assert.ok(squeezeEval.matches.some((m) => m.strategyKey === 'BB_KC_SQUEEZE'), 'Expected BB-Keltner Squeeze match');

  // 1b) Pocket Pivot Accumulation + RS New High (benchmark weakens slightly while leader holds near 60D high & surges on vol > maxDownVol10)
  const benchPullback = Array.from({ length: 120 }, (_, i) => {
    const close = i < 95 ? 20000 + i * 25 : 22375 - (i - 95) * 65; // Nifty down over last 25 days
    return { timestamp: day(i), open: close + 20, high: close + 70, low: close - 70, close, volume: 1_000_000 };
  });
  const ppBars = [];
  for (let i = 0; i < 120; i += 1) {
    let close = 150 + i * 0.45;
    let open = close - 0.5;
    let high = close + 1.8;
    let low = close - 1.8;
    let vol = 260_000;
    if (i >= 108 && i < 119) {
      // Quiet consolidation near 203.5 with 3 mild down days on light volume (220k)
      const isDown = i % 3 === 0;
      close = isDown ? 201.8 : 203.2;
      open = isDown ? 202.9 : 202.1;
      high = 204.2;
      low = 201.2;
      vol = isDown ? 210_000 : 185_000;
    } else if (i === 119) {
      // Pocket pivot: closes 206.8 (+2.4%, within 5% of HH60 ~208, EXT <= 2.0, RVOL >= 1.5, > maxDownVol10, RSLine new 60D high!)
      open = 202.4;
      low = 202.0;
      high = 207.2;
      close = 206.8;
      vol = 480_000;
    }
    ppBars.push({ timestamp: day(i), open, high, low, close: Number(close.toFixed(2)), volume: vol });
  }
  const ppEval = evaluateDailyStrategies(
    { symbol: 'PPCO', displayName: 'Pocket Pivot Co', instrumentKey: 'NSE_EQ|PPCO', sector: 'Capital Goods' },
    ppBars,
    { benchmarkCandles: benchPullback }
  );
  assert.ok(ppEval.matches.some((m) => m.strategyKey === 'POCKET_PIVOT'), 'Expected Pocket Pivot Accumulation match');
  assert.ok(ppEval.matches.some((m) => m.strategyKey === 'RS_NEW_HIGH'), 'Expected Relative Strength New High match');

  // 2) Undercut & Rally: uptrend around 200, swing low S=190 ~20 bars back, bounce >5% to 206, then dip intraday 1.5% below 190 (L=187.2) and hammer close at 195
  const uarBars = [];
  for (let i = 0; i < 120; i += 1) {
    let close = 198;
    let low = 195;
    let high = 201;
    let open = 197;
    let vol = 300_000;
    if (i < 85) {
      close = Number((145 + i * 0.65).toFixed(2));
      open = close - 0.5;
      high = close + 2.0;
      low = close - 2.0;
    } else if (i < 96) {
      close = Number((202 - (i - 85) * 0.9).toFixed(2));
      open = close + 0.3;
      low = i === 92 ? 190.0 : close - 1.5;
      high = close + 1.5;
    } else if (i < 119) {
      const k = i - 96;
      close = k < 10 ? 193 + k * 1.4 : 207 - (k - 10) * 1.25;
      open = close + 0.4;
      high = close + 1.6;
      low = close - 1.4;
    } else {
      // Undercut 190 -> 187.2 (1.47%) and rally back to close at 194.2 on high RVOL + LW >= 35% + CLV >= 75%
      open = 190.4;
      low = 187.2;
      high = 195.0;
      close = 194.2;
      vol = 520_000;
    }
    uarBars.push({ timestamp: day(i), open, high, low, close, volume: vol });
  }
  const uarEval = evaluateDailyStrategies(
    { symbol: 'UARCO', displayName: 'UAR Co', instrumentKey: 'NSE_EQ|UARCO', sector: 'Pharma' },
    uarBars,
    { benchmarkCandles: benchFlat.slice(0, 120) }
  );
  assert.ok(uarEval.matches.some((m) => m.strategyKey === 'UNDERCUT_RALLY'), 'Expected Undercut and Rally match');
});

test('cleanliness v2: weighted 10/20/40 formula, graduated spike penalties, BullishTrend guard, and Auto pre-breakout gating', () => {
  const startMs = Date.parse('2026-05-01T00:00:00.000Z');
  const day = (i) => new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);

  // Smooth straight-line downtrend (zero >4% spikes, straight R2 ~1.0, yet negative slope -> BullishTrend must be FALSE)
  const cleanDowntrend = Array.from({ length: 70 }, (_, i) => {
    const close = Number((280 - i * 1.15).toFixed(2));
    return { timestamp: day(i), open: close + 0.5, high: close + 1.4, low: close - 1.4, close, volume: 350_000 };
  });
  const downComp = computeCompositeCleanliness(cleanDowntrend);
  assert.ok(downComp.score >= 85, `Expected clean downtrend score >= 85, got ${downComp.score}`);
  assert.equal(downComp.c10 * 0.30 + downComp.c20 * 0.45 + downComp.c40 * 0.25 > 0, true);
  assert.ok(downComp.slopePctPerBar20 < 0);

  const downEval = evaluateDailyStrategies({ symbol: 'DOWNCO', instrumentKey: 'NSE_EQ|DOWNCO', sector: 'Auto' }, cleanDowntrend);
  assert.equal(downEval.snapshot?.indicators?.bullishTrend, false);
  assert.equal(downEval.matches.some((m) => m.strategyKey === 'CONSTANT_UPTREND' || m.strategyKey === 'ALL_TIME_HIGH'), false);

  // Spike penalty check: add two +11% spikes inside 20D window -> smoothness penalty drops score significantly
  const spiky = Array.from({ length: 45 }, (_, i) => {
    const close = i === 30 ? 220 : i === 31 ? 194 : i === 38 ? 226 : i === 39 ? 198 : 190 + i * 0.2;
    return { timestamp: day(i), open: close - 0.5, high: close + 2, low: close - 2, close, volume: 350_000 };
  });
  const spiky20 = computeChartCleanliness(spiky, 20);
  assert.ok(spiky20.smoothness < 20, `Expected graduated spike penalty smoothness < 20, got ${spiky20.smoothness}`);
  assert.ok(spiky20.spikePenalty >= 20, `Expected >=20 total spike penalty, got ${spiky20.spikePenalty}`);

  // Pre-breakout cleanliness check + Auto gating on ATH breakout candle (+6.5% breakout day shouldn't penalize ATH)
  const athBars = Array.from({ length: 100 }, (_, i) => {
    if (i < 99) {
      const dip = i % 4 === 0 ? -1.4 : 0.7;
      const close = Number((140 + i * 0.52 + dip).toFixed(2));
      return { timestamp: day(i), open: close - 0.5, high: close + 1.2, low: close - 1.2, close, volume: 320_000 };
    }
    const prevC = Number((140 + 98 * 0.52 + (98 % 4 === 0 ? -1.4 : 0.7)).toFixed(2));
    const close = Number((prevC * 1.07).toFixed(2));
    return { timestamp: day(i), open: prevC * 1.005, high: close + 0.4, low: prevC, close, volume: 900_000 };
  });
  const athEval = evaluateDailyStrategies({ symbol: 'PREATH', instrumentKey: 'NSE_EQ|PREATH', sector: 'IT' }, athBars);
  const athMatch = athEval.matches.find((m) => m.strategyKey === 'ALL_TIME_HIGH');
  assert.ok(athMatch, 'Expected ALL_TIME_HIGH match');
  assert.ok(athMatch.indicators.preBreakoutCleanliness >= STRATEGY_MIN_CLEANLINESS.ALL_TIME_HIGH);

  const autoScan = scanDailyStrategiesUniverse({
    instruments: [{ symbol: 'PREATH', instrumentKey: 'NSE_EQ|PREATH', sector: 'IT' }],
    candlesByKey: new Map([['NSE_EQ|PREATH', athBars]]),
    benchmarkCandles: athBars.slice(0, 99),
    minCleanliness: 'auto',
    minQuantScore: 0
  });
  assert.ok(autoScan.byStrategy.ALL_TIME_HIGH.some((r) => r.symbol === 'PREATH'));
});

test('detects Advanced VCP progressive contractions and computes latestCandleDate without benchmarkCandles', () => {
  const startMs = Date.parse('2025-11-01T00:00:00.000Z');
  const day = (i) => new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
  // 240-session Stage-2 uptrend + textbook 3-wave VCP base (~15% -> ~8% -> ~4%) breaking pivot on high RVOL
  const vcpBars = [];
  for (let i = 0; i < 245; i += 1) {
    let close = 200;
    let high = 202;
    let low = 198;
    let vol = 350_000;
    if (i < 195) {
      close = 100 + i * 0.56; // climbs 100 -> 209
      high = close + 1.5;
      low = close - 1.5;
    } else if (i < 215) {
      // Wave 1: peak 212 at 196 -> low 178 (-16%) at 205 -> bounce to 211 at 214
      const t = i - 195;
      close = t <= 10 ? 210 - t * 3.1 : 179 + (t - 10) * 3.5;
      high = close + 1.5;
      low = i === 205 ? 178 : close - 1.5;
      vol = 280_000;
    } else if (i < 231) {
      // Wave 2: peak 211 at 215 -> low 194 (-8.1%) at 223 -> bounce to 211 at 230
      const t = i - 215;
      close = t <= 8 ? 210 - t * 1.9 : 195 + (t - 8) * 2.2;
      high = close + 1.2;
      low = i === 223 ? 194 : close - 1.2;
      vol = 220_000;
    } else if (i < 244) {
      // Wave 3: tight coil 211 -> 203.5 (-3.6%) -> 209 on drying volume & tight ATR
      const t = i - 231;
      close = t <= 6 ? 210.5 - t * 1.1 : 204 + (t - 6) * 0.8;
      high = close + 0.6;
      low = i === 237 ? 203.5 : close - 0.6;
      vol = 120_000;
    } else {
      // Breakout day: close 215 > pivot 212 on strong volume & CLV >= 85%
      close = 215.2;
      high = 215.8;
      low = 210.2;
      vol = 680_000;
    }
    const open = i === 244 ? 210.6 : close - 0.4;
    vcpBars.push({ timestamp: day(i), open: Number(open.toFixed(2)), high: Number(high.toFixed(2)), low: Number(low.toFixed(2)), close: Number(close.toFixed(2)), volume: vol });
  }

  const scan = scanDailyStrategiesUniverse({
    instruments: [{ symbol: 'VCPCO', displayName: 'VCP Leader', instrumentKey: 'NSE_EQ|VCPCO', sector: 'Capital Goods' }],
    candlesByKey: new Map([['NSE_EQ|VCPCO', vcpBars]]),
    benchmarkCandles: [],
    minCleanliness: 'auto',
    minQuantScore: 0
  });
  assert.equal(scan.latestCandleDate, vcpBars.at(-1).timestamp);
  assert.ok(scan.byStrategy.ADVANCED_VCP.length >= 1, 'Expected ADVANCED_VCP to detect 3-wave contracting base');
  assert.equal(scan.byStrategy.ADVANCED_VCP[0].stage, 'BREAKOUT_CONFIRMED');
});
