import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFiiDiiScanner, mergeCashActivity } from '../src/fii-dii-scanner.mjs';
import { openStore } from '../src/storage.mjs';

const date = (value) => Date.parse(`${value}T00:00:00Z`);

async function complete(scanner) {
  for (let count = 0; count < 40; count += 1) {
    const status = scanner.status();
    if (status.status === 'complete') return status;
    if (status.status === 'failed') throw new Error(status.lastError);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('FII/DII scanner did not finish in time.');
}

test('merges FII and DII NSE cash records by trading date', () => {
  const rows = mergeCashActivity(
    { 'NSE_EQ|CASH': [{ time_stamp: date('2026-04-01'), buy_amount: 12_000_000, sell_amount: 10_000_000 }] },
    { 'NSE_EQ|CASH': [{ time_stamp: date('2026-04-01'), buy_amount: 8_000_000, sell_amount: 9_000_000 }] }
  );
  assert.deepEqual(rows, [{ tradingDate: '2026-04-01', fiiBuyCrore: 1.2, fiiSellCrore: 1, diiBuyCrore: 0.8, diiSellCrore: 0.9 }]);
});

test('backfills rolling windows then stores only the next uncovered session', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-fii-dii-scanner-'));
  const store = openStore(join(folder, 'activity.sqlite'));
  const calls = [];
  const activity = (dates, buy, sell) => ({ 'NSE_EQ|CASH': dates.map((value) => ({ time_stamp: date(value), buy_amount: buy, sell_amount: sell })) });
  const datesForCursor = (from) => from === '2026-04-03' ? ['2026-04-01', '2026-04-02'] : ['2026-04-01', '2026-04-02', '2026-04-03'];
  const upstox = {
    getFiiActivity: async ({ from }) => { calls.push(`fii:${from}`); return activity(datesForCursor(from), 20_000_000, 10_000_000); },
    getDiiActivity: async ({ from }) => { calls.push(`dii:${from}`); return activity(datesForCursor(from), 11_000_000, 10_000_000); }
  };
  const scanner = createFiiDiiScanner({ store, upstox, now: () => date('2026-04-02') });
  scanner.start(); await complete(scanner);
  assert.deepEqual(calls, ['fii:2026-04-03', 'dii:2026-04-03']);
  assert.equal(store.fiiDiiSyncState().historyComplete, true);
  const next = createFiiDiiScanner({ store, upstox, now: () => date('2026-04-03') });
  next.start(); await complete(next);
  assert.deepEqual(calls.slice(2), ['fii:2026-04-04', 'dii:2026-04-04']);
  assert.equal(store.fiiDiiActivity().length, 3);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});
