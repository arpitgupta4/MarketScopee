import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openStore } from '../src/storage.mjs';

test('lists unique classification field values, adds a stock, and deletes all of its data across every table', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-stock-mgmt-'));
  const store = openStore(join(folder, 'mgmt.sqlite'));
  store.importAllowlist([
    {
      symbol: 'ONE',
      displayName: 'One Ltd',
      sector: 'Capital Goods',
      industry: 'Aerospace',
      basicIndustry: 'Defense',
      businessTheme: 'Defence',
      businessSpecialization: 'Radar Systems',
      ownership: 'Private',
      segment: 'CASH'
    }
  ], 'rev-1');

  const added = store.addStock({
    symbol: 'NEWCO',
    displayName: 'New Co Ltd',
    sector: 'IT',
    industry: 'Software',
    basicIndustry: 'Enterprise SaaS',
    businessTheme: 'Cloud',
    businessSpecialization: 'Analytics',
    ownership: 'Private',
    segment: 'FNO'
  });
  assert.equal(added.symbol, 'NEWCO');
  assert.equal(added.segment, 'FNO');

  const fields = store.uniqueClassificationFields();
  assert.deepEqual(fields.sector, ['Capital Goods', 'IT']);
  assert.deepEqual(fields.ownership, ['Private']);

  store.saveMapping({
    symbol: 'NEWCO',
    instrumentKey: 'NSE_EQ|INE999A01011',
    upstoxSegment: 'NSE_EQ',
    exchange: 'NSE',
    instrumentType: 'EQ',
    verifiedAt: 1
  });
  store.ingestQuote({ instrumentKey: 'NSE_EQ|INE999A01011', lastPrice: 500, closePrice: 495, lastTradedQuantity: 10, cumulativeVolume: 1000, receivedAt: 120_000 });
  store.saveDailyHistory('NSE_EQ|INE999A01011', [{ timestamp: '2026-12-10', open: 490, high: 505, low: 488, close: 500, volume: 10000 }], 200);
  store.saveCashMomentumLevel({ instrumentKey: 'NSE_EQ|INE999A01011', historyDate: '2026-12-10', level: { available: true, previousClose: 495 } });
  store.saveCashSignal({
    symbol: 'NEWCO', displayName: 'New Co Ltd', instrumentKey: 'NSE_EQ|INE999A01011',
    businessTheme: 'Cloud', businessSpecialization: 'Analytics', signal: 'Momentum now', confidence: 'Higher', score: 5,
    metrics: { close: 500, dailyChange: 1, volumeRatio: 1.5, closePosition: 90, breakoutLevel: 498, medianTurnover: 20_000_000 },
    reason: 'Breakout', scannedAt: 200
  });
  store.saveSignal({
    symbol: 'NEWCO', displayName: 'New Co Ltd', instrumentKey: 'NSE_EQ|INE999A01011', isIndex: false,
    signal: 'Bullish setup', confidence: 'Higher', score: 4, chartBias: 'Bullish setup', optionBias: 'Bullish',
    spot: 500, pcr: 1.2, supportStrike: 480, resistanceStrike: 520, expiry: '2026-12-31', chainRows: 20, scannedAt: 200
  });
  store.saveBtst({
    available: true, symbol: 'NEWCO', displayName: 'New Co Ltd', instrumentKey: 'NSE_EQ|INE999A01011', isIndex: false,
    headline: 'CALL watch', confidence: 'High', checks: 3, metrics: { spot: 500, pcr: 1.2, support: 480, resistance: 520, callOiBreadth: 3 },
    chainRows: 20, reasons: [{ pass: true, text: 'Call unwinding' }], scannedAt: 200
  });
  store.saveNewsArticles([{
    instrumentKey: 'NSE_EQ|INE999A01011', articleLink: 'https://example.test/newco', heading: 'NewCo update', summary: 'Summary', thumbnail: null, publishedAt: 200
  }], 200);

  const deletion = store.deleteStock('NEWCO');
  assert.equal(deletion.deleted, true);
  assert.equal(deletion.removedRows.allowlist, 1);
  assert.equal(deletion.removedRows.mappings, 1);
  assert.equal(deletion.removedRows.quotes, 1);
  assert.equal(deletion.removedRows.candles1m, 1);
  assert.equal(deletion.removedRows.dailyCandles, 1);
  assert.equal(deletion.removedRows.dailyHistoryState, 1);
  assert.equal(deletion.removedRows.cashMomentumLevels, 1);
  assert.equal(deletion.removedRows.cashSignals, 1);
  assert.equal(deletion.removedRows.signals, 1);
  assert.equal(deletion.removedRows.btst, 1);
  assert.equal(deletion.removedRows.news, 1);

  assert.equal(store.findCashUniverseSymbol('NEWCO'), undefined);
  assert.equal(store.dailyCandles('NSE_EQ|INE999A01011').length, 0);
  assert.equal(store.latestCashSignals().length, 0);
  assert.equal(store.latestSignals().length, 0);
  assert.equal(store.latestBtst().length, 0);
  assert.equal(store.latestNews().length, 0);
  assert.equal(store.findCashUniverseSymbol('ONE')?.symbol, 'ONE');

  const pinned = store.pinSymbol('ONE');
  assert.deepEqual(pinned.pins, ['ONE']);
  assert.equal(store.listPinnedWatchlist()[0].symbol, 'ONE');
  store.unpinSymbol('ONE');
  assert.equal(store.listPinnedSymbols().length, 0);

  store.pinSymbol('ONE');
  store.deleteStock('ONE');
  assert.equal(store.listPinnedSymbols().length, 0);

  store.close();
  rmSync(folder, { recursive: true, force: true });
});
