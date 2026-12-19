import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createNewsScanner } from '../src/news-scanner.mjs';
import { openStore } from '../src/storage.mjs';

async function waitForComplete(scanner) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const status = scanner.status();
    if (status.status === 'complete') return status;
    if (status.status === 'failed') throw new Error(status.lastError);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('News scanner did not finish in time.');
}

test('collects and stores seven-day news across every mapped NSE equity key', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-news-scanner-'));
  const store = openStore(join(folder, 'scanner.sqlite'));
  store.importAllowlist([
    { symbol: 'ONE', displayName: 'One Ltd', sector: 'Test', industry: 'Test', segment: 'CASH' },
    { symbol: 'TWO', displayName: 'Two Ltd', sector: 'Test', industry: 'Test', segment: 'FNO' }
  ], 'news-revision');
  store.saveMapping({ symbol: 'ONE', instrumentKey: 'NSE_EQ|INE000A00001', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.saveMapping({ symbol: 'TWO', instrumentKey: 'NSE_EQ|INE000A00002', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  const calls = [];
  const scanner = createNewsScanner({ store, upstox: { getNews: async (keys, options) => {
    calls.push({ keys, options });
    return { data: { 'NSE_EQ|INE000A00001': [{ heading: 'One update', summary: 'Summary', article_link: 'https://example.test/one', published_time: 100 }] }, metadata: { page: { total_pages: 1 } } };
  } } });
  scanner.start();
  const status = await waitForComplete(scanner);
  assert.deepEqual(calls, [{ keys: ['NSE_EQ|INE000A00001', 'NSE_EQ|INE000A00002'], options: { pageNumber: 1, pageSize: 100 } }]);
  assert.equal(status.completedInstruments, 2);
  assert.equal(status.articles, 1);
  assert.equal(store.latestNews()[0]?.symbol, 'ONE');
  store.close();
  rmSync(folder, { recursive: true, force: true });
});
