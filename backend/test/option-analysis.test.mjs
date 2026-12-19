import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeOptionChain } from '../src/option-analysis.mjs';

const row = (strike, callOi, putOi, callLtp, putLtp, callIv = 20, putIv = 22) => ({
  expiry: '2026-12-31', strike_price: strike, underlying_spot_price: 100,
  call_options: { market_data: { oi: callOi, prev_oi: callOi - 10, volume: 50, ltp: callLtp }, option_greeks: { iv: callIv } },
  put_options: { market_data: { oi: putOi, prev_oi: putOi - 20, volume: 40, ltp: putLtp }, option_greeks: { iv: putIv } }
});

test('derives explainable option-chain positioning metrics', () => {
  const result = analyzeOptionChain([row(90, 100, 400, 12, 2), row(100, 200, 300, 6, 5), row(110, 500, 100, 2, 13)]);
  assert.equal(result.available, true); assert.equal(result.metrics.pcr, 1); assert.equal(result.levels.supportWall.strike, 90);
  assert.equal(result.levels.resistanceWall.strike, 110); assert.equal(result.levels.atmStrike, 100);
  assert.equal(result.metrics.impliedMove, 11); assert.equal(result.metrics.ivSkew, 2); assert.match(result.explanation, /not a price target/);
});

test('handles an empty option chain safely', () => { const result = analyzeOptionChain([]); assert.equal(result.available, false); assert.equal(result.signals.length, 0); });

test('computes sign-safe OI imbalance during call short-covering and filters deep-OTM walls', () => {
  const mkRow = (strike, callOi, callPrev, putOi, putPrev, callLtp = 10, putLtp = 10) => ({
    expiry: '2026-12-31', strike_price: strike, underlying_spot_price: 1000,
    call_options: { market_data: { oi: callOi, prev_oi: callPrev, volume: 100, ltp: callLtp }, option_greeks: { iv: 15 } },
    put_options: { market_data: { oi: putOi, prev_oi: putPrev, volume: 120, ltp: putLtp }, option_greeks: { iv: 16 } }
  });
  const chain = [
    mkRow(800, 100, 100, 50_000, 50_000),   // deep OTM lottery put > 10% away
    mkRow(950, 500, 500, 12_000, 8_000),
    mkRow(980, 1_000, 1_400, 8_000, 5_000),
    mkRow(1000, 2_000, 3_500, 7_000, 4_000, 25, 24),
    mkRow(1020, 4_000, 5_500, 2_000, 1_500),
    mkRow(1050, 9_000, 9_500, 500, 500),
    mkRow(1250, 80_000, 80_000, 100, 100)   // deep OTM lottery call > 10% away
  ];
  const result = analyzeOptionChain(chain);
  assert.equal(result.levels.supportWall.strike, 950);
  assert.equal(result.levels.resistanceWall.strike, 1050);
  assert.ok(result.metrics.oiImbalance > 0.7);
  assert.ok(result.metrics.optionScore >= 2);
  assert.equal(result.headline, 'Bullish positioning bias');
  assert.equal(result.levels.expectedUpper, 1049);
  assert.equal(result.levels.expectedLower, 951);
});
