import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeRangesToFetch, createCashSignalScanner } from '../src/cash-signal-scanner.mjs';
import { openStore } from '../src/storage.mjs';

function historicalPayload(isIndex = false) {
  const start = new Date('2026-08-01T00:00:00.000Z');
  return {
    candles: Array.from({ length: 65 }, (_, index) => {
      if (isIndex) {
        // Constructive Nifty > 50EMA trend (~24000 -> 24750) while CASH achieves stronger RS5 & RS60 >= +5%
        const c = Number((24000 + index * 12).toFixed(2));
        const timestamp = new Date(start.getTime() + index * 86_400_000).toISOString();
        return [timestamp, c, c + 40, c - 40, c, 10_000_000, 0];
      }
      const dip = index % 3 === 0 ? -2.2 : index % 3 === 1 ? -0.4 : 1.2;
      const close = Number((175 + index * 0.72 + dip).toFixed(2));
      const timestamp = new Date(start.getTime() + index * 86_400_000).toISOString();
      return [timestamp, close - 1.2, close + 3.8, close - 3.8, close, 1_800_000, 0];
    })
  };
}

async function waitForComplete(scanner) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const status = scanner.status();
    if (status.status === 'complete') return status;
    if (status.status === 'failed') throw new Error(status.lastError);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Cash scanner did not finish in time.');
}

test('builds a compact daily cache before ranking Cash BTST signals', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-cash-scanner-'));
  const store = openStore(join(folder, 'scanner.sqlite'));
  store.importAllowlist([{ symbol: 'CASH', displayName: 'Cash Signal Ltd', sector: 'Test', industry: 'Test', businessTheme: 'Railways', businessSpecialization: 'Signalling', segment: 'CASH' }], 'scanner-revision');
  store.saveMapping({ symbol: 'CASH', instrumentKey: 'NSE_EQ|CASH', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  const scanner = createCashSignalScanner({
    store,
    upstox: {
      getHistoricalCandles: async ({ instrumentKey }) => historicalPayload(instrumentKey === 'NSE_INDEX|Nifty 50'),
      getFullQuotes: async () => ({
        'NSE_INDEX:Nifty 50': { instrument_token: 'NSE_INDEX|Nifty 50', last_price: 24780, ohlc: { open: 24750, high: 24800, low: 24720, close: 24768 } },
        'NSE_EQ:CASH': { instrument_token: 'NSE_EQ|CASH', last_price: 229.0, average_price: 223.8, volume: 4_800_000, last30MinRvol: 2.8, last30MinReturn: 1.9, ohlc: { open: 222.0, high: 229.2, low: 221.5, close: 221.8 } }
      })
    },
    benchmarkInstrumentKey: 'NSE_INDEX|Nifty 50'
  });
  scanner.start('history');
  await waitForComplete(scanner);
  scanner.start();
  const status = await waitForComplete(scanner);
  assert.equal(status.cached, 1);
  assert.equal(status.pendingHistory, 0);
  assert.equal(status.quoteBatches, 1);
  assert.equal(store.dailyHistoryState('NSE_EQ|CASH')?.candleCount, 65);
  assert.equal(store.dailyCandles('NSE_EQ|CASH').length, 65);
  assert.equal(store.cashMomentumLevel('NSE_EQ|CASH')?.level.available, true);
  assert.equal(store.latestCashSignals()[0]?.symbol, 'CASH');
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('bulk maps unmapped Cash symbols from the NSE instrument master before caching history', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-cash-master-'));
  const store = openStore(join(folder, 'master.sqlite'));
  store.importAllowlist([{ symbol: 'CASH', displayName: 'Cash Signal Ltd', sector: 'Test', industry: 'Test', businessTheme: 'Railways', businessSpecialization: 'Signalling', segment: 'CASH' }], 'master-revision');
  const scanner = createCashSignalScanner({
    store,
    upstox: {
      getNseEquityInstrumentMap: async () => new Map([['CASH', { instrument_key: 'NSE_EQ|CASH', segment: 'NSE_EQ', exchange: 'NSE', instrument_type: 'EQ' }]]),
      getHistoricalCandles: async ({ instrumentKey }) => historicalPayload(instrumentKey === 'NSE_INDEX|Nifty 50')
    },
    benchmarkInstrumentKey: 'NSE_INDEX|Nifty 50'
  });
  scanner.start('history');
  const status = await waitForComplete(scanner);
  assert.equal(status.mapped, 1);
  assert.equal(status.resolved, 1);
  assert.equal(status.unmatched, 0);
  assert.equal(store.findCashUniverseSymbol('CASH')?.instrument_key, 'NSE_EQ|CASH');
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('refreshes the whole Cash screen from bulk quotes without historical calls', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-cash-incremental-'));
  const store = openStore(join(folder, 'incremental.sqlite'));
  store.importAllowlist([{ symbol: 'CASH', displayName: 'Cash Signal Ltd', sector: 'Test', industry: 'Test', businessTheme: 'Railways', businessSpecialization: 'Signalling', segment: 'CASH' }], 'incremental-revision');
  store.saveMapping({ symbol: 'CASH', instrumentKey: 'NSE_EQ|CASH', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  const cachedCandles = historicalPayload().candles.map(([timestamp, open, high, low, close, volume]) => ({ timestamp, open, high, low, close, volume }));
  store.saveDailyHistory('NSE_EQ|CASH', cachedCandles);
  const historicalRequests = [];
  const quoteRequests = [];
  const scanner = createCashSignalScanner({
    store,
    upstox: {
      getHistoricalCandles: async (request) => { historicalRequests.push(request); return { candles: [] }; },
      getFullQuotes: async (keys) => {
        quoteRequests.push(keys);
        return { 'NSE_EQ:CASH': { instrument_token: 'NSE_EQ|CASH', last_price: 227.0, average_price: 224.2, volume: 3_200_000, ohlc: { open: 222.0, high: 227.4, low: 221.6, close: 221.8 } } };
      }
    },
    benchmarkInstrumentKey: 'NSE_INDEX|Nifty 50'
  });
  scanner.start();
  const status = await waitForComplete(scanner);
  assert.equal(status.levelsRebuilt, 1);
  assert.equal(status.quoteBatches, 1);
  assert.equal(historicalRequests.length, 0);
  assert.equal(quoteRequests.length, 1);
  assert.equal(quoteRequests[0].includes('NSE_INDEX|Nifty 50'), false);
  assert.ok(store.cashMomentumLevel('NSE_EQ|CASH')?.level.priorTenHigh > 220);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('keeps a covered Cash date range local without downloading it again', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-cash-covered-'));
  const store = openStore(join(folder, 'covered.sqlite'));
  const today = new Date().toISOString().slice(0, 10);
  const july = `${new Date().getUTCFullYear()}-07-01`;
  store.importAllowlist([{ symbol: 'CASH', displayName: 'Cash Signal Ltd', sector: 'Test', industry: 'Test', businessTheme: 'Railways', businessSpecialization: 'Signalling', segment: 'CASH' }], 'covered-revision');
  store.saveMapping({ symbol: 'CASH', instrumentKey: 'NSE_EQ|CASH', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.saveSetting('cash_history_start', july);
  store.saveDailyHistory('NSE_EQ|CASH', [{ timestamp: `${july}T00:00:00.000Z`, open: 100, high: 102, low: 99, close: 101, volume: 50_000 }, { timestamp: `${today}T00:00:00.000Z`, open: 101, high: 103, low: 100, close: 102, volume: 60_000 }]);
  const requests = [];
  const scanner = createCashSignalScanner({
    store,
    upstox: { getHistoricalCandles: async (request) => { requests.push(request); return { candles: [] }; } },
    benchmarkInstrumentKey: 'NSE_INDEX|Nifty 50'
  });
  scanner.start('history');
  const status = await waitForComplete(scanner);
  assert.equal(status.mode, 'history');
  assert.equal(status.fetched, 0);
  assert.equal(requests.length, 0);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('re-fetches today EOD candles after 15:45 IST even if pre-close refresh already ran today', () => {
  const coverage = { earliestDate: '2026-07-01', latestDate: '2026-12-17' };
  const preCloseMs = Date.parse('2026-12-18T10:15:00+05:30');
  const postCloseMs = Date.parse('2026-12-18T16:10:00+05:30');
  // Before market close on Dec 18, pre-close check is still treated as current
  assert.deepEqual(computeRangesToFetch(coverage, { refreshedAt: preCloseMs }, '2026-07-01', '2026-12-18', Date.parse('2026-12-18T13:00:00+05:30')), []);
  // After 15:45 IST close, pre-close check must NOT block fetching Dec 18 EOD candle
  assert.deepEqual(
    computeRangesToFetch(coverage, { refreshedAt: preCloseMs }, '2026-07-01', '2026-12-18', postCloseMs),
    [{ unit: 'days', interval: '1', from: '2026-12-18', to: '2026-12-18' }]
  );
  // Once checked after close recently, do not immediately spam within 10 minutes
  assert.deepEqual(computeRangesToFetch(coverage, { refreshedAt: postCloseMs - 60_000 }, '2026-07-01', '2026-12-18', postCloseMs), []);
});
