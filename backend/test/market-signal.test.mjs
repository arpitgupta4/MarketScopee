import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzePriceHistory, buildBtstSignal, buildCombinedSignal } from '../src/market-signal.mjs';

const candles = Array.from({ length: 22 }, (_, index) => ({ close: 100 + index }));

test('builds an explainable combined setup from daily candles and chain metrics', () => {
  const chart = analyzePriceHistory(candles);
  const signal = buildCombinedSignal({ available: true, headline: 'Bullish positioning bias', metrics: { pcr: 1.3, rows: 20 }, levels: { supportWall: { strike: 105, oi: 200 }, resistanceWall: { strike: 120, oi: 100 } } }, chart);
  assert.equal(chart.available, true); assert.equal(signal.available, true); assert.equal(signal.headline, 'Bullish setup');
  assert.equal(signal.confidence, 'Higher'); assert.match(signal.explanation, /research signal/);
});

test('withholds a combined signal when historical data is too short', () => {
  const signal = buildCombinedSignal({ available: true }, analyzePriceHistory([{ close: 100 }]));
  assert.equal(signal.available, false);
});

test('requires negative ATM call OI across multiple strikes for a call BTST trigger', () => {
  const btst = buildBtstSignal({ available: true, metrics: { spot: 123, pcr: 1.05, nearAtmCallOiChange: -230, nearAtmStrikes: [120, 125, 130], nearAtmNegativeCallOiStrikes: 2, nearAtmPositiveCallOiStrikes: 1 }, levels: { supportWall: { strike: 115 }, resistanceWall: { strike: 130 } } });
  assert.equal(btst.headline, 'CALL watch');
  assert.equal(btst.checks, 3);
  assert.equal(btst.confidence, 'High');
  assert.match(btst.reasons[0].text, /2\/3/);
  assert.equal(btst.metrics.callOiBreadth, 2);
});

test('caps conviction when bullish price presses into rising overhead call OI wall and exposes continuous rankScore', () => {
  const ohlcCandles = Array.from({ length: 30 }, (_, index) => {
    const close = 100 + index;
    return { open: close - 0.5, high: close + 1.5, low: close - 1.5, close, volume: 250_000 };
  });
  const chart = analyzePriceHistory(ohlcCandles);
  assert.ok(chart.atr14 > 0);
  assert.ok(chart.ema20 < chart.lastClose);
  const blocked = buildCombinedSignal({
    available: true,
    headline: 'Bullish positioning bias',
    metrics: { spot: 129.8, pcr: 1.35, optionScore: 2, oiImbalance: 0.4, callOiChange: 50_000, rows: 24 },
    levels: { supportWall: { strike: 120, oi: 500_000 }, resistanceWall: { strike: 130, oi: 350_000 } }
  }, chart);
  assert.equal(blocked.headline, 'Bullish setup');
  assert.equal(blocked.confidence, 'Moderate');
  assert.ok(blocked.rankScore > 0);
  assert.equal(blocked.factors[2].value, 'Near OI wall');
});

test('clamps brief counter-trend dips above 50-day EMA to mixed neutral bias', () => {
  const uptrendThenDip = [
    ...Array.from({ length: 60 }, (_, i) => ({ close: 100 + i * 1.5 })),
    { close: 184 }, { close: 180 }, { close: 176 }, { close: 173 },
    { close: 170 }, { close: 168 }, { close: 166 }, { close: 165 }
  ];
  const chart = analyzePriceHistory(uptrendThenDip);
  assert.ok(chart.ema50 != null && chart.lastClose > chart.ema50);
  assert.equal(chart.structuralTrend, 'UP');
  assert.ok(chart.rawScore <= -2);
  assert.equal(chart.counterTrend, true);
  assert.equal(chart.score, -1);
  assert.equal(chart.bias, 'Mixed / neutral setup');
});

test('downgrades counter-regime Bearish setup shorts to Low confidence when benchmark is bullish', () => {
  const bearishCandles = Array.from({ length: 25 }, (_, i) => ({ close: 200 - i * 1.5 }));
  const chart = analyzePriceHistory(bearishCandles);
  const benchmark = analyzePriceHistory(Array.from({ length: 30 }, (_, i) => ({ close: 22000 + i * 90 })));
  const signal = buildCombinedSignal({
    available: true,
    headline: 'Mildly bearish positioning',
    metrics: { spot: 164, pcr: 0.82, optionScore: -1, oiImbalance: -0.15, rows: 24 },
    levels: { supportWall: { strike: 150, oi: 200_000 }, resistanceWall: { strike: 175, oi: 350_000 } }
  }, chart, benchmark);
  assert.equal(signal.headline, 'Bearish setup');
  assert.equal(signal.confidence, 'Low');
  assert.match(signal.explanation, /structural uptrend/i);
});
