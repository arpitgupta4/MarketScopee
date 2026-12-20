import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeCashBtst,
  analyzeCashMomentumSnapshot,
  buildCashMomentumLevels,
  MIN_CASH_SCORE,
  selectCashSignalPortfolio
} from '../src/cash-btst.mjs';

function makeBar(dayIdx, { open, high, low, close, volume = 2_000_000 }) {
  const date = new Date(Date.UTC(2026, 6, 1) + dayIdx * 86_400_000);
  return {
    timestamp: date.toISOString(),
    open: Number(open.toFixed(2)),
    high: Number(high.toFixed(2)),
    low: Number(low.toFixed(2)),
    close: Number(close.toFixed(2)),
    volume
  };
}

// Smooth uptrend at ~175–230 (~₹35+ Cr 20D avg turnover >= ₹10 Cr)
function makeUptrendHistory(len = 65, startClose = 175, slope = 0.72) {
  return Array.from({ length: len }, (_, i) => {
    const dip = i % 3 === 0 ? -2.2 : i % 3 === 1 ? -0.4 : 1.2;
    const close = startClose + i * slope + dip;
    return makeBar(i, {
      open: close - 1.2,
      high: close + 3.8,
      low: close - 3.8,
      close,
      volume: 1_800_000
    });
  });
}

test('1. Swing — Base Breakout triggers on <=14% 15D base, prev5 vol < avg20, Close > HH15, RVOL >= 1.5x & stop <= 7% (LL5/Low)', () => {
  const base = makeUptrendHistory(50, 175, 0.75);
  const anchor = base.at(-1).close;
  // 15-session base: ~11.5% wide (passes <= 14% threshold), last 5 days have lower volume than 20D avg and tight LL5 <= 7%
  const baseBars = Array.from({ length: 15 }, (_, k) => makeBar(50 + k, {
    open: anchor - 0.5,
    high: k < 10 ? anchor + 8.0 : anchor + 4.0,
    low: k < 10 ? anchor - 15.0 : anchor - 2.5,
    close: anchor + (k % 2 === 0 ? 0.5 : -0.5),
    volume: k >= 10 ? 1_050_000 : 1_850_000
  }));
  const candles = [...base, ...baseBars];
  const level = buildCashMomentumLevels(candles);
  assert.ok(level.baseRange15Pct > 10 && level.baseRange15Pct <= 14, `Expected 10% < base <= 14%, got ${level.baseRange15Pct}`);

  const breakClose = Number((level.priorFifteenHigh + 2.2).toFixed(2));
  const res = analyzeCashMomentumSnapshot({
    symbol: 'SWINGCO',
    displayName: 'Swing Co',
    businessTheme: 'Chemicals',
    businessSpecialization: 'Specialty',
    instrumentKey: 'NSE_EQ|SWINGCO',
    level,
    quote: {
      last_price: breakClose,
      volume: 2_800_000, // >= 1.5x avgVol20 (~1.6M)
      ohlc: { open: breakClose - 3.0, high: breakClose + 0.4, low: breakClose - 3.2, close: level.previousClose }
    },
    benchmarkReturns: { daily: 0.2, five: 0.5, twenty: 1.5, sixty: 4.0, sixtyThree: 4.0, aboveEma50: true }
  });

  assert.equal(res.eligible, true);
  assert.equal(res.strategyKey, 'SWING');
  assert.equal(res.signal, 'Swing — Base Breakout');
  assert.ok(res.candidates.find((c) => c.strategyKey === 'SWING').metricsExtra.riskPct <= 7);

  // If LL5 stop is > 7% below entry, Swing is skipped cleanly
  const wideCandles = candles.slice();
  wideCandles[wideCandles.length - 2] = { ...wideCandles.at(-2), low: breakClose * 0.91 };
  const wideLevel = buildCashMomentumLevels(wideCandles);
  const wideRes = analyzeCashMomentumSnapshot({
    symbol: 'WIDECO',
    displayName: 'Wide Co',
    instrumentKey: 'NSE_EQ|WIDECO',
    level: wideLevel,
    quote: {
      last_price: breakClose,
      volume: 2_800_000,
      ohlc: { open: breakClose - 2.0, high: breakClose + 0.3, low: breakClose - 2.5, close: wideLevel.previousClose }
    },
    benchmarkReturns: { daily: 0.2, five: 0.5, twenty: 1.5, sixty: 4.0, sixtyThree: 4.0, aboveEma50: true }
  });
  assert.ok(!wideRes.candidates.some((c) => c.strategyKey === 'SWING'), 'Swing must skip if LL5/Low stop > 7% below entry');

  // Weak upper-wick / red close breakout (< 65% CLV or Close <= Open) is rejected by SWING
  const wickRes = analyzeCashMomentumSnapshot({
    symbol: 'WICKCO',
    displayName: 'Wick Co',
    instrumentKey: 'NSE_EQ|WICKCO',
    level,
    quote: {
      last_price: breakClose,
      volume: 2_800_000,
      ohlc: { open: breakClose + 0.5, high: breakClose + 4.0, low: breakClose - 1.0, close: level.previousClose }
    }
  });
  assert.ok(!wickRes.candidates.some((c) => c.strategyKey === 'SWING'), 'Swing must reject faded upper-wick / red closes');
});

test('2. BTST — Strong Close triggers on >=3% gain, RVOL >= 1.5x, top 25% close (CLV >= 75%) and rejects weak <3% pokes', () => {
  const candles = makeUptrendHistory(65);
  // Make earlier 15D range wide (> 10%) so SWING doesn't trigger and BTST owns it directly
  candles[52] = { ...candles[52], low: candles[52].close * 0.85, high: candles[52].close * 1.10 };
  const level = buildCashMomentumLevels(candles);
  const weakPoke = analyzeCashMomentumSnapshot({
    symbol: 'WEAKBTST',
    displayName: 'Weak BTST',
    instrumentKey: 'NSE_EQ|WEAKBTST',
    level,
    sessionFraction: 1,
    quote: {
      last_price: Number((level.priorTenHigh + 0.5).toFixed(2)), // > HH10 but < 3% daily thrust
      volume: 3_100_000,
      ohlc: { open: level.previousClose, high: level.priorTenHigh + 0.6, low: level.previousClose - 0.5, close: level.previousClose }
    },
    benchmarkReturns: { daily: 0.2, five: -0.5, twenty: 1.0, sixty: 4.0, sixtyThree: 4.0, aboveEma50: true }
  });
  assert.ok(!weakPoke.candidates.some((c) => c.strategyKey === 'BTST'), 'Weak <3% gain must not trigger BTST');

  const entryClose = Number((level.previousClose * 1.036).toFixed(2));
  const result = analyzeCashMomentumSnapshot({
    symbol: 'BTSTCO',
    displayName: 'BTST Co',
    businessTheme: 'Defence',
    businessSpecialization: 'Electronics',
    instrumentKey: 'NSE_EQ|BTSTCO',
    level,
    sessionFraction: 1,
    quote: {
      last_price: entryClose,
      volume: 3_100_000, // 1.72x avgVol20 >= 1.5x
      ohlc: { open: entryClose - 3.0, high: entryClose + 0.2, low: entryClose - 3.4, close: level.previousClose }
    },
    benchmarkReturns: { daily: 0.2, five: -0.5, twenty: 1.0, sixty: 4.0, sixtyThree: 4.0, aboveEma50: true }
  });

  assert.equal(result.eligible, true);
  assert.equal(result.strategyKey, 'BTST');
  assert.equal(result.signal, 'BTST — Strong Close');
  assert.ok(result.metrics.closePosition >= 75);
  assert.ok(result.rankScore >= MIN_CASH_SCORE);
});

test('3. Pullback Buy — EMA Dip & Retest detects 3-8% off HH10 to <=1.015*EMA20, light vol, >prevHigh & >Open, stop <= 7%', () => {
  const base = makeUptrendHistory(57, 175, 0.78);
  const peakClose = base.at(-1).close + 3.0;
  // Peak + 3-day controlled pullback (~4.6% off HH10) dipping <= 1.015 * EMA20 on dry volume
  const peakBar = makeBar(57, { open: peakClose - 1.5, high: peakClose + 4.5, low: peakClose - 1.8, close: peakClose, volume: 2_200_000 });
  const pullBars = [
    makeBar(58, { open: peakClose - 0.5, high: peakClose + 0.3, low: peakClose - 3.5, close: peakClose - 3.0, volume: 1_050_000 }),
    makeBar(59, { open: peakClose - 2.9, high: peakClose - 2.0, low: peakClose - 7.4, close: peakClose - 6.0, volume: 950_000 }),
    makeBar(60, { open: peakClose - 5.8, high: peakClose - 3.2, low: peakClose - 7.6, close: peakClose - 4.0, volume: 1_000_000 })
  ];
  const candles = [...base, peakBar, ...pullBars];
  const level = buildCashMomentumLevels(candles);
  const triggerClose = Number((level.previousHigh + 1.6).toFixed(2));

  const res = analyzeCashMomentumSnapshot({
    symbol: 'TRENDCO',
    displayName: 'Trend Co',
    businessTheme: 'IT',
    businessSpecialization: 'ER&D',
    instrumentKey: 'NSE_EQ|TRENDCO',
    level,
    quote: {
      last_price: triggerClose,
      volume: 1_500_000, // keeps 5D pullback avg volume < 20D avg volume and avoids BTST >=1.5x trigger
      ohlc: { open: level.previousClose + 0.2, high: triggerClose + 0.4, low: level.previousClose - 0.2, close: level.previousClose }
    },
    benchmarkReturns: { daily: 0.1, five: 0.5, twenty: 2.0, sixty: 4.0, sixtyThree: 4.0, aboveEma50: true }
  });

  assert.equal(res.eligible, true);
  assert.ok(res.candidates.some((c) => c.strategyKey === 'TREND'), 'Expected Pullback Buy — EMA Dip & Retest candidate');
  assert.equal(res.strategyKey, 'TREND');
  assert.equal(res.signal, 'Pullback Buy — EMA Dip & Retest');
});

test('Common filters reject <₹50, <₹10 Cr avg turnover, >1.10x EMA20 / >=8% gain, non-Stage-2 (<EMA200), and results without Nifty coupling', () => {
  const candles = makeUptrendHistory(65);
  const level = buildCashMomentumLevels(candles);

  // 1. Overextended >= 8% 1D gain or > 1.10x EMA20
  const chased = analyzeCashMomentumSnapshot({
    symbol: 'CHASECO',
    displayName: 'Chase Co',
    instrumentKey: 'NSE_EQ|CHASECO',
    level,
    quote: {
      last_price: level.previousClose * 1.09,
      volume: 3_200_000,
      ohlc: { open: level.previousClose * 1.01, high: level.previousClose * 1.095, low: level.previousClose, close: level.previousClose }
    },
    benchmarkReturns: { daily: 0.1, five: 0.5, twenty: 1.0, sixtyThree: 2.0, aboveEma50: true }
  });
  assert.equal(chased.eligible, false);
  assert.equal(chased.signal, 'Risk-filtered');
  assert.ok(chased.riskFlags.some((f) => f.includes('1.10') || f.includes('8%')));

  // 2. Low liquidity < ₹10 Cr avg turnover
  const lowLiqCandles = makeUptrendHistory(65).map((b) => ({ ...b, volume: 250_000 }));
  const lowLiqRes = analyzeCashBtst({
    symbol: 'ILLIQ',
    displayName: 'Illiq',
    instrumentKey: 'NSE_EQ|ILLIQ',
    candles: lowLiqCandles,
    benchmarkReturns: { daily: 0, five: 0, twenty: 0, sixtyThree: 0, aboveEma50: true }
  });
  assert.equal(lowLiqRes.eligible, false);
  assert.ok(lowLiqRes.riskFlags.some((f) => f.includes('₹10 Cr')));

  // 3. Weak Nifty (< 50DMA) does not block Cash Signal entries
  const riskOffRes = analyzeCashMomentumSnapshot({
    symbol: 'RISKOFF', displayName: 'Risk Off Co', instrumentKey: 'NSE_EQ|RISKOFF', level,
    quote: { last_price: level.previousClose * 1.036, volume: 3_100_000, ohlc: { open: level.previousClose, high: level.previousClose * 1.038, low: level.previousClose - 0.5 } },
    benchmarkReturns: { daily: -1.0, five: -2.0, twenty: -3.0, sixty: 2.0, sixtyThree: 2.0, aboveEma50: false }
  });
  assert.equal(riskOffRes.eligible, true);
  assert.ok(!riskOffRes.riskFlags.some((f) => f.includes('50DMA') || f.includes('Nifty')));

  // 4. Nifty outperforming 63D return does not block Cash Signal entries
  const lagRes = analyzeCashMomentumSnapshot({
    symbol: 'LAGCO', displayName: 'Lag Co', instrumentKey: 'NSE_EQ|LAGCO', level,
    quote: { last_price: level.previousClose * 1.035, volume: 3_100_000, ohlc: { open: level.previousClose, high: level.previousClose * 1.038, low: level.previousClose } },
    benchmarkReturns: { daily: 0.2, five: 0, twenty: 2.0, sixty: 24.0, sixtyThree: 26.0, aboveEma50: true }
  });
  assert.equal(lagRes.eligible, true);
  assert.ok(!lagRes.riskFlags.some((f) => f.includes('RS63')));

  // 4b. Pullback with choppy <50 cleanliness is filtered out
  const choppyPull = Array.from({ length: 65 }, (_, i) => {
    const spike = i % 4 === 0 ? -18 : i % 4 === 2 ? 19 : 0;
    const close = 175 + i * 0.72 + spike;
    return makeBar(i, { open: close - 2, high: close + 9, low: close - 9, close, volume: i >= 60 ? 1_000_000 : 2_200_000 });
  });
  const choppyLvl = buildCashMomentumLevels(choppyPull);
  const choppyRes = analyzeCashMomentumSnapshot({
    symbol: 'CHOPPB', displayName: 'Choppy PB', instrumentKey: 'NSE_EQ|CHOPPB', level: choppyLvl,
    quote: { last_price: choppyLvl.previousHigh + 1, volume: 1_100_000, ohlc: { open: choppyLvl.previousClose, high: choppyLvl.previousHigh + 1.5, low: choppyLvl.previousClose - 0.5 } },
    benchmarkReturns: { daily: 0.1, five: 0.5, twenty: 1.0, sixty: 4.0, sixtyThree: 4.0, aboveEma50: true }
  });
  assert.ok(!choppyRes.candidates.some((c) => c.strategyKey === 'TREND'), 'Choppy pullback below Cleanliness 50 must not trigger');

  // 5. Non-Stage-2 (< EMA200 on 220 bars)
  const stage4Candles = Array.from({ length: 220 }, (_, i) => {
    const close = i < 150 ? 400 - i * 0.8 : 280 + (i - 150) * 0.3;
    return makeBar(i, { open: close - 1, high: close + 6, low: close - 6, close, volume: 2_000_000 });
  });
  const stage4Lvl = buildCashMomentumLevels(stage4Candles);
  const stage4Res = analyzeCashMomentumSnapshot({
    symbol: 'STAGE4', displayName: 'Stage 4 Co', instrumentKey: 'NSE_EQ|STAGE4', level: stage4Lvl,
    quote: { last_price: stage4Lvl.priorTenHigh + 2, volume: 3_500_000, ohlc: { open: stage4Lvl.previousClose, high: stage4Lvl.priorTenHigh + 2.5, low: stage4Lvl.previousClose } },
    benchmarkReturns: { daily: 0.1, five: -1.0, twenty: -2.0, sixty: -5.0, sixtyThree: -5.0, aboveEma50: true }
  });
  assert.equal(stage4Res.eligible, false);
  assert.ok(stage4Res.riskFlags.some((f) => f.includes('EMA200')));

  // 6. Upcoming results exclusion
  const blocked = analyzeCashMomentumSnapshot({
    symbol: 'EARNCO', displayName: 'Earn Co', instrumentKey: 'NSE_EQ|EARNCO', level,
    earningsExclusionSymbols: new Set(['EARNCO']),
    quote: { last_price: level.priorTenHigh + 1.0, volume: 3_100_000, ohlc: { open: level.previousClose, high: level.priorTenHigh + 1.2, low: level.previousClose } },
    benchmarkReturns: { daily: 0, five: 0, twenty: 0, sixtyThree: 0, aboveEma50: true }
  });
  assert.equal(blocked.eligible, false);
  assert.ok(blocked.riskFlags.some((f) => f.includes('results')));
});

test('selectCashSignalPortfolio enforces overlap priority Swing > BTST > Pullback and deduplicates symbols', () => {
  assert.deepEqual(selectCashSignalPortfolio([]), []);

  const mockPick = (symbol, strategyKey, rankScore, sector = 'IT') => ({
    eligible: true,
    symbol,
    displayName: symbol,
    instrumentKey: `NSE_EQ|${symbol}`,
    sector,
    businessTheme: sector,
    businessSpecialization: 'Sub',
    metrics: { close: 200, medianTurnover: 400_000_000, themeBreadth: null },
    candidates: [{
      strategyKey,
      signal: `${strategyKey} label`,
      holdingPeriod: '1D',
      classification: rankScore >= 90 ? 'ELITE' : 'HIGH_CONVICTION',
      confidence: 'Higher',
      score: 5,
      rankScore,
      entryPrice: 200,
      atr14: 4,
      reason: 'Valid',
      checks: ['ok'],
      metricsExtra: { breakoutLevel: 198 }
    }]
  });

  // DUP_SWING qualifies in BTST (99pt) + SWING (82pt) -> SWING wins due to priority Swing > BTST > Pullback.
  // DUP_BTST qualifies in TREND (95pt) + BTST (80pt) -> BTST wins due to priority Swing > BTST > Pullback.
  // LOW40 scores 40 (< MIN_CASH_SCORE 50 -> rejected).
  const portfolio = selectCashSignalPortfolio([
    mockPick('B1', 'BTST', 95, 'Pharma'),
    mockPick('B2', 'BTST', 92, 'Pharma'),
    {
      ...mockPick('DUP_SWING', 'BTST', 99, 'Defence'),
      candidates: [
        mockPick('DUP_SWING', 'BTST', 99, 'Defence').candidates[0],
        mockPick('DUP_SWING', 'SWING', 82, 'Defence').candidates[0]
      ]
    },
    {
      ...mockPick('DUP_BTST', 'TREND', 95, 'Auto'),
      candidates: [
        mockPick('DUP_BTST', 'TREND', 95, 'Auto').candidates[0],
        mockPick('DUP_BTST', 'BTST', 80, 'Auto').candidates[0]
      ]
    },
    mockPick('S1', 'SWING', 89, 'Chemicals'),
    mockPick('T1', 'TREND', 87, 'Consumer Services'),
    mockPick('LOW40', 'TREND', 40, 'Media')
  ]);

  assert.equal(portfolio.length, 6);
  assert.equal(new Set(portfolio.map((p) => p.symbol)).size, 6, 'No duplicate symbols allowed');
  assert.equal(portfolio.find((p) => p.symbol === 'DUP_SWING')?.strategyKey, 'SWING', 'Swing must win over BTST on overlap');
  assert.equal(portfolio.find((p) => p.symbol === 'DUP_BTST')?.strategyKey, 'BTST', 'BTST must win over Pullback on overlap');
  assert.ok(!portfolio.some((p) => p.symbol === 'LOW40'), 'Scores below MIN_CASH_SCORE must be filtered');
  assert.equal(portfolio.filter((p) => p.strategyKey === 'SWING').length, 2);
  assert.equal(portfolio.filter((p) => p.strategyKey === 'BTST').length, 3);
  assert.equal(portfolio.filter((p) => p.strategyKey === 'TREND').length, 1);
});
