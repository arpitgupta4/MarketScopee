import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeHistoricalCandles, validateHistoryRequest } from '../src/history.mjs';

test('limits historical data requests to a maximum of one month', () => {
  assert.deepEqual(validateHistoryRequest({ unit: 'minutes', interval: '15', from: '2026-11-03', to: '2026-12-04' }), { unit: 'minutes', interval: '15', from: '2026-11-03', to: '2026-12-04' });
  assert.throws(() => validateHistoryRequest({ unit: 'minutes', interval: '15', from: '2026-11-02', to: '2026-12-04' }), { message: /latest one month/ });
  assert.throws(() => validateHistoryRequest({ unit: 'minutes', interval: '30' }), { message: /not supported/ });
});

test('normalizes Upstox historical candles into chronological objects', () => {
  assert.deepEqual(normalizeHistoricalCandles([['2026-12-02T00:00:00+05:30', 2, 4, 1, 3, 9, 0], ['2026-12-01T00:00:00+05:30', 1, 3, 0, 2, 8, 0]]), [
    { timestamp: '2026-12-01T00:00:00+05:30', open: 1, high: 3, low: 0, close: 2, volume: 8, openInterest: 0 },
    { timestamp: '2026-12-02T00:00:00+05:30', open: 2, high: 4, low: 1, close: 3, volume: 9, openInterest: 0 }
  ]);
});
