import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openStore, toPaise } from '../src/storage.mjs';
import { parseClassifications } from '../src/csv.mjs';

test('accepts title-cased classification headers from the completed source', () => {
  const rows = parseClassifications('Sr.,Stock Name,Symbol,Sector,Industry,Basic Industry,Business Theme,Business Specialization,Ownership,FnO\n1,Example Ltd,EXAMPLE,Financials,Banks,Banks,Finance,Retail Bank,Private,Yes\n');
  assert.deepEqual(rows, [{ displayName: 'Example Ltd', symbol: 'EXAMPLE', sector: 'Financials', industry: 'Banks', basicIndustry: 'Banks', businessTheme: 'Finance', businessSpecialization: 'Retail Bank', ownership: 'Private', segment: 'FNO' }]);
});

test('searches the Cash universe across theme and specialization without removing F&O mappings', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-cash-'));
  const store = openStore(join(folder, 'cash.sqlite'));
  store.importAllowlist([
    { symbol: 'FNO', displayName: 'F&O Ltd', sector: 'Test', industry: 'Test', segment: 'FNO' },
    { symbol: 'DRONE', displayName: 'Drone Maker Ltd', sector: 'Capital Goods', industry: 'Aerospace', basicIndustry: 'Defense', businessTheme: 'Defence; Aerospace', businessSpecialization: 'Drones & UAV', ownership: 'Private', segment: 'CASH' },
    { symbol: 'RAIL', displayName: 'Rail Systems Ltd', sector: 'Capital Goods', industry: 'Electrical Equipment', basicIndustry: 'Equipment', businessTheme: 'Railways', businessSpecialization: 'Railway Signalling', ownership: 'Private', segment: 'CASH' }
  ], 'cash-revision');
  store.saveMapping({ symbol: 'FNO', instrumentKey: 'NSE_EQ|FNO', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.importAllowlist([
    { symbol: 'FNO', displayName: 'F&O Ltd', sector: 'Test', industry: 'Test', segment: 'FNO' },
    { symbol: 'DRONE', displayName: 'Drone Maker Ltd', sector: 'Capital Goods', industry: 'Aerospace', basicIndustry: 'Defense', businessTheme: 'Defence; Aerospace', businessSpecialization: 'Drones & UAV', ownership: 'Private', segment: 'CASH' },
    { symbol: 'RAIL', displayName: 'Rail Systems Ltd', sector: 'Capital Goods', industry: 'Electrical Equipment', basicIndustry: 'Equipment', businessTheme: 'Railways', businessSpecialization: 'Railway Signalling', ownership: 'Private', segment: 'CASH' }
  ], 'cash-revision-2');
  assert.equal(store.findMappedBySymbol('FNO', 'FNO').instrument_key, 'NSE_EQ|FNO');
  assert.deepEqual(store.searchCash('drone').map((row) => row.symbol), ['DRONE']);
  assert.deepEqual(store.searchCash('railways').map((row) => row.symbol), ['RAIL']);
  assert.deepEqual(store.searchCash('fno').map((row) => row.symbol), ['FNO']);
  assert.equal(store.searchCash('fno')[0].segment, 'FNO');
  assert.deepEqual(store.searchCashSymbols('dr').map((row) => row.symbol), ['DRONE']);
  assert.deepEqual(store.searchCashSymbols('maker').map((row) => row.symbol), ['DRONE']);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('stores only the latest quote and one compact candle per minute', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-store-'));
  const store = openStore(join(folder, 'quotes.sqlite'));
  assert.equal(toPaise(303.9), 30390);
  store.importAllowlist([{ symbol: 'TEST', displayName: 'Test Ltd', sector: 'Test', industry: 'Test', segment: 'FNO' }], 'test-revision');
  store.saveMapping({ symbol: 'TEST', instrumentKey: 'NSE_EQ|TEST', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.ingestQuote({ instrumentKey: 'NSE_EQ|TEST', lastPrice: 100.1, closePrice: 99.5, lastTradedQuantity: 4, cumulativeVolume: 10, receivedAt: 120_000 });
  store.ingestQuote({ instrumentKey: 'NSE_EQ|TEST', lastPrice: 102.25, closePrice: 99.5, lastTradedQuantity: 3, cumulativeVolume: 14, receivedAt: 130_000 });
  store.ingestQuote({ instrumentKey: 'NSE_EQ:TEST', lastPrice: 102.25, closePrice: 99.5, lastTradedQuantity: 3, cumulativeVolume: 14, receivedAt: 130_000 });
  assert.equal(store.pruneUnmappedQuotes(), 1);
  assert.deepEqual(store.latestQuotes('FNO'), [{ symbol: 'TEST', instrumentKey: 'NSE_EQ|TEST', lastPrice: 102.25, closePrice: 99.5, lastTradedQuantity: 3, cumulativeVolume: 14, receivedAt: 130_000 }]);
  assert.deepEqual(store.candlesForSymbol('FNO', 'TEST', 0), [{ bucketStart: 120_000, open: 100.1, high: 102.25, low: 100.1, close: 102.25, cumulativeVolume: 14, sampleCount: 2 }]);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('keeps compact seven-day news rows keyed by instrument and article link', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-news-'));
  const store = openStore(join(folder, 'news.sqlite'));
  store.importAllowlist([{ symbol: 'NEWS', displayName: 'News Ltd', sector: 'Test', industry: 'Test', segment: 'CASH' }], 'news-revision');
  store.saveMapping({ symbol: 'NEWS', instrumentKey: 'NSE_EQ|INE000A00001', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.saveNewsArticles([{ instrumentKey: 'NSE_EQ|INE000A00001', articleLink: 'https://example.test/news', heading: 'News headline', summary: 'Market summary', thumbnail: null, publishedAt: 10 }], 20);
  assert.deepEqual(store.newsInstruments(), ['NSE_EQ|INE000A00001']);
  assert.deepEqual(store.latestNews(), [{ instrumentKey: 'NSE_EQ|INE000A00001', articleLink: 'https://example.test/news', heading: 'News headline', summary: 'Market summary', thumbnail: null, publishedAt: 10, fetchedAt: 20, symbol: 'NEWS', displayName: 'News Ltd', segment: 'CASH' }]);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('stores FII and DII cash activity as compact crore values and calculates nets on read', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-fii-dii-'));
  const store = openStore(join(folder, 'activity.sqlite'));
  store.saveFiiDiiActivity([{ tradingDate: '2026-04-01', fiiBuyCrore: 1234.567, fiiSellCrore: 1300.123, diiBuyCrore: 900.5, diiSellCrore: 850.25 }], 99);
  assert.equal(store.latestFiiDiiActivityDate(), '2026-04-01');
  assert.deepEqual(store.fiiDiiActivity(), [{ tradingDate: '2026-04-01', fiiBuy: 1234.57, fiiSell: 1300.12, diiBuy: 900.5, diiSell: 850.25, fiiNet: -65.55, diiNet: 50.25, fetchedAt: 99 }]);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('stores only compact ranked signal fields', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-signals-'));
  const store = openStore(join(folder, 'signals.sqlite'));
  store.saveSignal({ symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', isIndex: false, signal: 'Bullish setup', confidence: 'Higher', score: 4, chartBias: 'Bullish setup', optionBias: 'Bullish positioning bias', spot: 100.25, pcr: 1.2, supportStrike: 95, resistanceStrike: 105, expiry: '2026-12-31', chainRows: 20, scannedAt: 1 });
  assert.deepEqual(store.latestSignals(), [{ symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', isIndex: false, signal: 'Bullish setup', confidence: 'Higher', score: 4, chartBias: 'Bullish setup', optionBias: 'Bullish positioning bias', spot: 100.25, pcr: 1.2, supportStrike: 95, resistanceStrike: 105, expiry: '2026-12-31', chainRows: 20, scannedAt: 1 }]);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('stores only eligible compact BTST option watches', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-btst-'));
  const store = openStore(join(folder, 'btst.sqlite'));
  store.saveBtst({ available: true, symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', isIndex: false, headline: 'CALL watch', confidence: 'High', checks: 3, metrics: { spot: 100.25, pcr: 1.1, support: 95, resistance: 105, callOiBreadth: 2 }, chainRows: 20, reasons: [{ pass: true, text: 'ATM call OI unwinding' }], scannedAt: 1 });
  store.saveBtst({ symbol: 'SKIP', displayName: 'Skip Ltd', instrumentKey: 'NSE_EQ|SKIP', isIndex: false, headline: 'No setup', confidence: 'Low', checks: 0, metrics: {}, chainRows: 20, reasons: [], scannedAt: 1 });
  assert.deepEqual(store.latestBtst(), [{ symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', isIndex: false, signal: 'CALL watch', confidence: 'High', checks: 3, oiBreadth: 2, spot: 100.25, pcr: 1.1, supportStrike: 95, resistanceStrike: 105, chainRows: 20, reason: 'ATM call OI unwinding', scannedAt: 1 }]);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('caches compact daily history and ranked Cash BTST rows', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-cash-signals-'));
  const store = openStore(join(folder, 'cash-signals.sqlite'));
  store.importAllowlist([{ symbol: 'CASH', displayName: 'Cash Signal Ltd', sector: 'Test', industry: 'Test', businessTheme: 'Railways', businessSpecialization: 'Signalling', segment: 'CASH' }], 'cash-signal-revision');
  store.saveMapping({ symbol: 'CASH', instrumentKey: 'NSE_EQ|CASH', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.saveDailyHistory('NSE_EQ|CASH', [
    { timestamp: '2026-12-07T00:00:00+05:30', open: 100.01, high: 103.5, low: 99.75, close: 102.25, volume: 123_456 },
    { timestamp: '2026-12-08T00:00:00+05:30', open: 102.5, high: 105, low: 101.5, close: 104.5, volume: 234_567 }
  ], 9);
  assert.deepEqual(store.dailyHistoryState('NSE_EQ|CASH'), { refreshedAt: 9, candleCount: 2 });
  assert.deepEqual(store.dailyCandles('NSE_EQ|CASH'), [
    { timestamp: '2026-12-07', open: 100.01, high: 103.5, low: 99.75, close: 102.25, volume: 123_456 },
    { timestamp: '2026-12-08', open: 102.5, high: 105, low: 101.5, close: 104.5, volume: 234_567 }
  ]);
  store.saveCashSignal({
    symbol: 'CASH', displayName: 'Cash Signal Ltd', instrumentKey: 'NSE_EQ|CASH', businessTheme: 'Railways', businessSpecialization: 'Signalling',
    signal: 'BTST research candidate', confidence: 'Higher', score: 4,
    metrics: { close: 104.5, dailyChange: 2.2, volumeRatio: 1.45, closePosition: 86, breakoutLevel: 103.5, medianTurnover: 12_300_000, themeBreadth: 67, fiveDayReturn: 4.1, tenDayReturn: 6.8, compression: 58 },
    reason: 'Close quality · Fresh breakout', scannedAt: 10
  });
  assert.deepEqual(store.latestCashSignals(), [{
    symbol: 'CASH', displayName: 'Cash Signal Ltd', instrumentKey: 'NSE_EQ|CASH', businessTheme: 'Railways', businessSpecialization: 'Signalling',
    signal: 'BTST research candidate', confidence: 'Higher', score: 4,
    close: 104.5, dailyChange: 2.2, volumeRatio: 1.45, closePosition: 86, breakoutLevel: 103.5, medianTurnover: 12_300_000, themeBreadth: 67, fiveDayReturn: 4.1, tenDayReturn: 6.8, compression: 58,
    reason: 'Close quality · Fresh breakout', scannedAt: 10
  }]);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('flags stale FnO signals when market data is newer than the last FnO scan', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-freshness-'));
  const store = openStore(join(folder, 'fresh.sqlite'));
  store.importAllowlist([{ symbol: 'CASH', displayName: 'Cash Ltd', sector: 'T', industry: 'T', segment: 'CASH' }], 'rev-fresh');
  store.saveDailyHistory('NSE_EQ|CASH', [{ timestamp: '2026-12-10', open: 100, high: 102, low: 99, close: 101, volume: 1000 }], Date.parse('2026-12-10T10:00:00Z'));
  const dec10 = Date.parse('2026-12-10T10:00:00Z');
  const dec08 = Date.parse('2026-12-08T10:00:00Z');
  store.saveCashSignal({
    symbol: 'CASH', displayName: 'Cash Ltd', instrumentKey: 'NSE_EQ|CASH', businessTheme: '', businessSpecialization: '',
    signal: 'Momentum now', confidence: 'Higher', score: 5, metrics: { close: 101 }, reason: 'Breakout', scannedAt: dec10
  });
  store.saveSignal({
    symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', isIndex: false,
    signal: 'Bullish setup', confidence: 'Higher', score: 4, chartBias: 'Bullish', optionBias: 'Bullish',
    spot: 100, pcr: 1.2, supportStrike: 95, resistanceStrike: 105, expiry: '2026-12-31', chainRows: 20, scannedAt: dec08
  });
  const freshness = store.signalFreshness(dec10);
  assert.equal(freshness.dataDate, '2026-12-10');
  assert.equal(freshness.cashStale, false);
  assert.equal(freshness.fnoStale, true);
  assert.equal(freshness.fnoNeedsRefresh, true);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});
