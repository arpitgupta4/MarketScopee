import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeIndexIntraday } from '../src/index-overview.mjs';

function makeIntradayCandles(count, start = 25500, step = 10) {
  const base = Date.parse('2026-12-11T09:15:00+05:30');
  return Array.from({ length: count }, (_, idx) => {
    const close = start + idx * step;
    return {
      timestamp: new Date(base + idx * 5 * 60_000).toISOString(),
      open: close - 4,
      high: close + 6,
      low: close - 6,
      close,
      volume: 0
    };
  });
}

test('extracts S1/S2 supports, R1/R2 resistances, and BUY intraday signal for bullish index flow', () => {
  const candles = makeIntradayCandles(20, 25500, 10);
  const spot = candles.at(-1).close;
  const chain = [
    { expiry: '2026-12-29', strike_price: 25500, underlying_spot_price: spot, call_options: { market_data: { oi: 1000, prev_oi: 1200, ltp: 250 }, option_greeks: { iv: 14 } }, put_options: { market_data: { oi: 9000, prev_oi: 5000, ltp: 40 }, option_greeks: { iv: 15 } } },
    { expiry: '2026-12-29', strike_price: 25600, underlying_spot_price: spot, call_options: { market_data: { oi: 1500, prev_oi: 2000, ltp: 180 }, option_greeks: { iv: 14 } }, put_options: { market_data: { oi: 12000, prev_oi: 7000, ltp: 65 }, option_greeks: { iv: 15 } } },
    { expiry: '2026-12-29', strike_price: 25700, underlying_spot_price: spot, call_options: { market_data: { oi: 3000, prev_oi: 4500, ltp: 110 }, option_greeks: { iv: 13 } }, put_options: { market_data: { oi: 8000, prev_oi: 5500, ltp: 115 }, option_greeks: { iv: 14 } } },
    { expiry: '2026-12-29', strike_price: 25800, underlying_spot_price: spot, call_options: { market_data: { oi: 11000, prev_oi: 11500, ltp: 55 }, option_greeks: { iv: 13 } }, put_options: { market_data: { oi: 2000, prev_oi: 1500, ltp: 190 }, option_greeks: { iv: 14 } } },
    { expiry: '2026-12-29', strike_price: 25900, underlying_spot_price: spot, call_options: { market_data: { oi: 8500, prev_oi: 8400, ltp: 25 }, option_greeks: { iv: 13 } }, put_options: { market_data: { oi: 500, prev_oi: 400, ltp: 270 }, option_greeks: { iv: 14 } } }
  ];
  const result = analyzeIndexIntraday({
    instrument: { symbol: 'NIFTY50', displayName: 'NIFTY 50', instrumentKey: 'NSE_INDEX|Nifty 50' },
    candles,
    quote: { lastPrice: spot, closePrice: 25550 },
    chain,
    expiry: '2026-12-29'
  });

  assert.equal(result.intradaySignal.action, 'BUY');
  assert.equal(result.supports[0].strike, 25600);
  assert.equal(result.supports[1].strike, 25500);
  assert.equal(result.resistances[0].strike, 25800);
  assert.equal(result.resistances[1].strike, 25900);
  assert.ok(result.intradaySignal.vwap > 0);
});

test('prefers active intraday OI corridor over far-OTM monthly strikes for S1/R1', () => {
  const spot = 25700;
  const candles = makeIntradayCandles(15, 25600, 7);
  const chain = [
    { expiry: '2026-12-29', strike_price: 24000, underlying_spot_price: spot, call_options: { market_data: { oi: 100, prev_oi: 100 } }, put_options: { market_data: { oi: 99_000, prev_oi: 99_000 } } },
    { expiry: '2026-12-29', strike_price: 25500, underlying_spot_price: spot, call_options: { market_data: { oi: 1000, prev_oi: 1000 } }, put_options: { market_data: { oi: 45_000, prev_oi: 30_000 } } },
    { expiry: '2026-12-29', strike_price: 25600, underlying_spot_price: spot, call_options: { market_data: { oi: 1000, prev_oi: 1000 } }, put_options: { market_data: { oi: 35_000, prev_oi: 25_000 } } },
    { expiry: '2026-12-29', strike_price: 25800, underlying_spot_price: spot, call_options: { market_data: { oi: 40_000, prev_oi: 35_000 } }, put_options: { market_data: { oi: 1000, prev_oi: 1000 } } },
    { expiry: '2026-12-29', strike_price: 25900, underlying_spot_price: spot, call_options: { market_data: { oi: 30_000, prev_oi: 28_000 } }, put_options: { market_data: { oi: 1000, prev_oi: 1000 } } },
    { expiry: '2026-12-29', strike_price: 27200, underlying_spot_price: spot, call_options: { market_data: { oi: 95_000, prev_oi: 95_000 } }, put_options: { market_data: { oi: 100, prev_oi: 100 } } }
  ];
  const result = analyzeIndexIntraday({
    instrument: { symbol: 'NIFTY50', displayName: 'NIFTY 50', instrumentKey: 'NSE_INDEX|Nifty 50' },
    candles,
    quote: { lastPrice: spot, closePrice: 25620 },
    chain,
    expiry: '2026-12-29'
  });
  assert.equal(result.supports[0].strike, 25500);
  assert.equal(result.supports[1].strike, 25600);
  assert.equal(result.resistances[0].strike, 25800);
  assert.equal(result.resistances[1].strike, 25900);
});
