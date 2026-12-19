import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeCashIntradayQuote, analyzeFiveMinuteCandles, enrichCandidateWithFiveMinute, scanCashIntradayUniverse } from '../src/cash-intraday.mjs';

test('detects Fresh HOD Breakout pinning at day high above VWAP with high RVOL', () => {
  const result = analyzeCashIntradayQuote({
    symbol: 'HODCO',
    displayName: 'HOD Co Ltd',
    instrumentKey: 'NSE_EQ|HODCO',
    businessTheme: 'Defence',
    quote: {
      last_price: 210.5,
      prev_close_price: 202,
      average_price: 206.5,
      volume: 800_000,
      total_buy_quantity: 120_000,
      total_sell_quantity: 80_000,
      ohlc: { open: 203, high: 210.8, low: 202.5, close: 210.5 }
    },
    level: { medianVolume: 400_000, medianTurnover: 80_000_000, previousClose: 202 },
    benchmarkChange: 0.4,
    sessionFraction: 0.7
  });

  assert.equal(result.eligible, true);
  assert.equal(result.side, 'LONG');
  assert.equal(result.strategyKey, 'HOD_BREAKOUT');
  assert.equal(result.strategy, 'Fresh HOD Breakout');
  assert.equal(result.score, 5);
});

test('detects Sudden Pump when price bursts vs previous tick or explodes on >=2.5x RVOL', () => {
  const now = Date.now();
  const burst = analyzeCashIntradayQuote({
    symbol: 'PUMPCO',
    displayName: 'Pump Co Ltd',
    instrumentKey: 'NSE_EQ|PUMPCO',
    quote: {
      last_price: 530,
      prev_close_price: 500,
      average_price: 516,
      volume: 500_000,
      ohlc: { open: 505, high: 532, low: 504, close: 530 }
    },
    prevQuote: { lastPrice: 522, receivedAt: now - 20_000 },
    level: { medianVolume: 200_000, medianTurnover: 100_000_000 },
    benchmarkChange: 0.2,
    sessionFraction: 0.7,
    nowMs: now
  });

  assert.equal(burst.eligible, true);
  assert.equal(burst.strategyKey, 'SUDDEN_PUMP');
  assert.ok(burst.metrics.tickMovePct >= 1.5);
});

test('detects Fresh LOD Breakdown Intraday Short pinning at day low', () => {
  const result = analyzeCashIntradayQuote({
    symbol: 'SHORTCO',
    displayName: 'Short Co Ltd',
    instrumentKey: 'NSE_EQ|SHORTCO',
    quote: {
      last_price: 385.5,
      prev_close_price: 400,
      average_price: 392.5,
      volume: 650_000,
      ohlc: { open: 398, high: 399, low: 385, close: 385.5 }
    },
    level: { medianVolume: 300_000, medianTurnover: 120_000_000, previousClose: 400 },
    benchmarkChange: 0.2,
    sessionFraction: 0.7
  });

  assert.equal(result.eligible, true);
  assert.equal(result.side, 'SHORT');
  assert.equal(result.strategyKey, 'LOD_BREAKDOWN');
  assert.ok(result.metrics.stopRef > result.metrics.ltp);
});

test('caps scanCashIntradayUniverse strictly to top N (25 max) elite setups', () => {
  const universe = [];
  const quotesByKey = new Map();
  const levelsByKey = new Map();
  for (let i = 0; i < 40; i += 1) {
    const sym = `TOP${i + 1}`;
    const key = `NSE_EQ|${sym}`;
    universe.push({ symbol: sym, instrument_key: key });
    const ltp = 520 + i * 0.25;
    quotesByKey.set(key, { last_price: ltp, prev_close_price: 500, average_price: 510, volume: 250_000 + i * 10_000, ohlc: { open: 502, high: ltp + 0.3, low: 501, close: ltp } });
    levelsByKey.set(key, { medianVolume: 120_000, medianTurnover: 60_000_000 });
  }
  const summary = scanCashIntradayUniverse({ universe, quotesByKey, levelsByKey, benchmarkChange: 0.3, sessionFraction: 0.7, limit: 25 });
  assert.equal(summary.evaluated, 40);
  assert.equal(summary.totalEligibleLongs, 40);
  assert.equal(summary.rows.length, 25);
});

test('computes 5-minute ORB, EMA9/20, RSI, VolSpike, and upgrades active 5m pump candidates', () => {
  const candles5m = Array.from({ length: 24 }, (_, idx) => {
    const close = idx < 21 ? 100 + idx * 0.15 : 103.5 + (idx - 21) * 0.8;
    return {
      timestamp: `2026-12-18T09:${String(15 + idx * 5).padStart(2, '0')}:00+05:30`,
      open: close - 0.3,
      high: close + 0.25,
      low: close - 0.4,
      close,
      volume: idx === 0 ? 90_000 : idx >= 22 ? 60_000 : 12_000
    };
  });
  const five = analyzeFiveMinuteCandles(candles5m, { ltp: 105.1, vwap: 102.5, side: 'LONG' });
  assert.equal(five.available, true);
  assert.equal(five.orbState, 'ABOVE_ORB');
  assert.equal(five.trend5m, 'UPTREND');
  assert.ok(five.volSpike5m >= 4);
  assert.ok(five.target1 > 105.1 && five.target2 > five.target1);

  const enriched = enrichCandidateWithFiveMinute({
    eligible: true,
    symbol: 'FIVEUP',
    side: 'LONG',
    strategyKey: 'HOD_BREAKOUT',
    strategy: 'Fresh HOD Breakout',
    signal: 'Fresh HOD Breakout',
    score: 5,
    rankScore: 120,
    reason: 'At Day High',
    metrics: { ltp: 105.1, vwap: 102.5, stopRef: 101 }
  }, candles5m);
  assert.equal(enriched.strategyKey, 'SUDDEN_PUMP');
  assert.equal(enriched.metrics.orbState, 'ABOVE_ORB');
  assert.equal(enriched.metrics.bars5m.length, 24);
});
