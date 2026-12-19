import assert from 'node:assert/strict';
import test from 'node:test';
import { compactSignalRecord } from '../src/signal-scanner.mjs';

test('keeps only compact scanner summary fields', () => {
  const record = compactSignalRecord({ symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', isIndex: false }, { headline: 'Bullish positioning bias', metrics: { spot: 100, pcr: 1.2, expiry: '2026-12-31', rows: 20 }, levels: { supportWall: { strike: 95 }, resistanceWall: { strike: 105 } } }, { bias: 'Bullish setup' }, { headline: 'Bullish setup', confidence: 'Higher', score: 4 }, 1);
  assert.deepEqual(record, { symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', isIndex: false, signal: 'Bullish setup', confidence: 'Higher', score: 4, chartBias: 'Bullish setup', optionBias: 'Bullish positioning bias', spot: 100, pcr: 1.2, supportStrike: 95, resistanceStrike: 105, expiry: '2026-12-31', chainRows: 20, scannedAt: 1 });
});
