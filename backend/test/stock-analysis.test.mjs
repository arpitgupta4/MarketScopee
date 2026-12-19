import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeStock } from '../src/stock-analysis.mjs';

function makeCandles(count, start = 100, step = 1) {
  const base = new Date('2026-08-01T00:00:00.000Z').getTime();
  return Array.from({ length: count }, (_, index) => {
    const close = start + index * step;
    return {
      timestamp: new Date(base + index * 86_400_000).toISOString().slice(0, 10),
      open: close - 1,
      high: close + 2,
      low: close - 2,
      close,
      volume: 250_000
    };
  });
}

function makePullbackBreakoutCandles(count = 65) {
  const base = new Date('2026-08-01T00:00:00.000Z').getTime();
  return Array.from({ length: count }, (_, index) => {
    const wave = index % 3 === 0 ? -1.5 : 1.2;
    const close = Number((100 + index * 0.4 + wave).toFixed(2));
    return {
      timestamp: new Date(base + index * 86_400_000).toISOString().slice(0, 10),
      open: close - 0.5,
      high: close + 1.5,
      low: close - 1.5,
      close,
      volume: 250_000
    };
  });
}

test('produces a BUY signal with levels for a liquid bullish stock breakout', () => {
  const candles = makePullbackBreakoutCandles(65);
  const last = candles.at(-1).close;
  const result = analyzeStock({
    instrument: { symbol: 'TESTCASH', displayName: 'Test Cash Ltd', segment: 'CASH' },
    quote: { last_price: last + 3.5, prev_close_price: last, volume: 420_000, ohlc: { open: last, high: last + 3.8, low: last - 0.4, close: last } },
    candles
  });
  assert.equal(result.action, 'BUY');
  assert.equal(result.isFno, false);
  assert.equal(result.optionAnalysis, null);
  assert.ok(result.levels.ema20 < result.levels.spot);
  assert.ok(result.factors.length >= 3);
});

test('holds at WAIT when a bullish move is overextended', () => {
  const candles = makeCandles(65, 100, 1);
  const result = analyzeStock({
    instrument: { symbol: 'STRETCH', displayName: 'Stretched Ltd', segment: 'CASH' },
    quote: { last_price: 168, prev_close_price: 164, volume: 420_000, ohlc: { open: 164, high: 168.5, low: 163.5, close: 164 } },
    candles
  });
  assert.equal(result.action, 'WAIT');
});

test('produces a SELL signal when trend and option chain are both bearish for an F&O stock', () => {
  const candles = makeCandles(65, 250, -1.2);
  const chain = [
    { expiry: '2026-12-31', strike_price: 160, underlying_spot_price: 170, call_options: { market_data: { oi: 100, prev_oi: 90, ltp: 14 }, option_greeks: { iv: 20 } }, put_options: { market_data: { oi: 250, prev_oi: 240, ltp: 3 }, option_greeks: { iv: 22 } } },
    { expiry: '2026-12-31', strike_price: 170, underlying_spot_price: 170, call_options: { market_data: { oi: 600, prev_oi: 400, ltp: 6 }, option_greeks: { iv: 21 } }, put_options: { market_data: { oi: 200, prev_oi: 190, ltp: 7 }, option_greeks: { iv: 23 } } },
    { expiry: '2026-12-31', strike_price: 180, underlying_spot_price: 170, call_options: { market_data: { oi: 900, prev_oi: 700, ltp: 2 }, option_greeks: { iv: 22 } }, put_options: { market_data: { oi: 100, prev_oi: 100, ltp: 14 }, option_greeks: { iv: 24 } } }
  ];
  const result = analyzeStock({
    instrument: { symbol: 'TESTFNO', displayName: 'Test FnO Ltd', segment: 'FNO' },
    quote: { last_price: 170, prev_close_price: 173, volume: 350_000, ohlc: { open: 173, high: 173.5, low: 169.5, close: 173 } },
    candles,
    chain
  });
  assert.equal(result.action, 'SELL');
  assert.equal(result.isFno, true);
  assert.equal(result.optionAnalysis.available, true);
  assert.equal(result.levels.resistance, 180);
});

test('holds at WAIT when a bullish F&O stock presses right against an active call OI wall', () => {
  const candles = makePullbackBreakoutCandles(65);
  const last = candles.at(-1).close;
  const spot = Number((last + 1.5).toFixed(2));
  const wallStrike = Number((spot + 0.2).toFixed(2));
  const chain = [
    { expiry: '2026-12-31', strike_price: spot - 5, underlying_spot_price: spot, call_options: { market_data: { oi: 100, prev_oi: 150, ltp: 8 }, option_greeks: { iv: 20 } }, put_options: { market_data: { oi: 900, prev_oi: 600, ltp: 1.5 }, option_greeks: { iv: 21 } } },
    { expiry: '2026-12-31', strike_price: spot, underlying_spot_price: spot, call_options: { market_data: { oi: 300, prev_oi: 350, ltp: 4 }, option_greeks: { iv: 20 } }, put_options: { market_data: { oi: 600, prev_oi: 400, ltp: 3.5 }, option_greeks: { iv: 21 } } },
    { expiry: '2026-12-31', strike_price: wallStrike, underlying_spot_price: spot, call_options: { market_data: { oi: 700, prev_oi: 400, ltp: 3 }, option_greeks: { iv: 20 } }, put_options: { market_data: { oi: 100, prev_oi: 100, ltp: 4 }, option_greeks: { iv: 21 } } }
  ];
  const result = analyzeStock({
    instrument: { symbol: 'WALLED', displayName: 'Walled FnO Ltd', segment: 'FNO' },
    quote: { last_price: spot, prev_close_price: last, volume: 420_000, ohlc: { open: last, high: spot + 0.3, low: last - 0.2, close: last } },
    candles,
    chain
  });
  assert.equal(result.action, 'WAIT');
  assert.equal(result.signalLabel, 'Wait · At call OI wall');
});
