import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { StandardApiRateLimiter, UpstoxClient } from '../src/upstox.mjs';

test('shares and enforces the documented rate-limit windows', async () => {
  let current = 0;
  const waits = [];
  const limiter = new StandardApiRateLimiter({
    perSecond: 2, perMinute: 3, perThirtyMinutes: 4, minSpacingMs: 0,
    now: () => current,
    sleepFn: async (milliseconds) => { waits.push(milliseconds); current += milliseconds; }
  });
  await limiter.acquire();
  await limiter.acquire();
  await limiter.acquire();
  await limiter.acquire();
  assert.deepEqual(waits, [1_000, 59_000]);
});

test('indexes the Upstox NSE instrument master without keeping non-equity rows', async () => {
  const payload = [
    { trading_symbol: 'CASH', segment: 'NSE_EQ', instrument_type: 'EQ', instrument_key: 'NSE_EQ|INE000A01010', exchange: 'NSE' },
    { trading_symbol: 'FUTURE', segment: 'NSE_FO', instrument_type: 'FUT', instrument_key: 'NSE_FO|1', exchange: 'NSE' },
    { trading_symbol: 'PREFERENCE', segment: 'NSE_EQ', instrument_type: 'PREF', instrument_key: 'NSE_EQ|INE000A04011', exchange: 'NSE' }
  ];
  const client = new UpstoxClient({
    analyticsToken: 'unused',
    fetchImpl: async (url) => new Response(gzipSync(JSON.stringify(payload)), { status: 200, headers: { 'Content-Type': 'application/gzip' } })
  });
  const master = await client.getNseEquityInstrumentMap();
  assert.equal(master.size, 1);
  assert.equal(master.get('CASH')?.instrument_key, 'NSE_EQ|INE000A01010');
});

test('uses three-or-fewer bulk full-quote calls for a Cash universe', async () => {
  const requested = [];
  const client = new UpstoxClient({ analyticsToken: 'token', fetchImpl: async (url) => {
    requested.push(url);
    return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200 });
  } });
  const keys = Array.from({ length: 1_001 }, (_, index) => `NSE_EQ|INE${String(index).padStart(9, '0')}`);
  await client.getFullQuotes(keys);
  assert.equal(requested.length, 3);
  assert.match(requested[0], /^https:\/\/api\.upstox\.com\/v3\/market-quote\/quotes\?instrument_key=/);
  assert.match(requested[2], /INE000001000$/);
});

test('uses the documented ISIN fundamentals endpoint with allowed query values', async () => {
  const requested = [];
  const client = new UpstoxClient({ analyticsToken: 'token', fetchImpl: async (url) => {
    requested.push(url);
    return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 });
  } });
  await client.getFundamental('INE002A01018', 'income-statement', { type: 'consolidated', time_period: 'yearly' });
  assert.equal(requested[0], 'https://api.upstox.com/v2/fundamentals/INE002A01018/income-statement?type=consolidated&time_period=yearly');
  await assert.rejects(client.getFundamental('invalid', 'unknown'));
});

test('groups news requests into the documented 30-key maximum and preserves pagination metadata', async () => {
  const requested = [];
  const client = new UpstoxClient({ analyticsToken: 'token', fetchImpl: async (url) => {
    requested.push(url);
    return new Response(JSON.stringify({ status: 'success', data: {}, metadata: { page: { total_pages: 2 } } }), { status: 200 });
  } });
  const response = await client.getNews(['NSE_EQ|INE002A01018', 'NSE_EQ|INE040H01021'], { pageNumber: 2, pageSize: 100 });
  assert.equal(response.metadata.page.total_pages, 2);
  assert.equal(requested[0], 'https://api.upstox.com/v2/news?category=instrument_keys&instrument_keys=NSE_EQ%7CINE002A01018%2CNSE_EQ%7CINE040H01021&page_number=2&page_size=100');
  await assert.rejects(client.getNews(Array.from({ length: 31 }, (_, index) => `NSE_EQ|${index}`)));
});

test('uses the documented cash-market FII and DII endpoints', async () => {
  const requested = [];
  const client = new UpstoxClient({ analyticsToken: 'token', fetchImpl: async (url) => {
    requested.push(url);
    return new Response(JSON.stringify({ status: 'success', data: { 'NSE_EQ|CASH': [] } }), { status: 200 });
  } });
  await client.getFiiActivity({ from: '2026-04-01' });
  await client.getDiiActivity({ from: '2026-04-01' });
  assert.deepEqual(requested, [
    'https://api.upstox.com/v2/market/fii?data_type=NSE_EQ%7CCASH&interval=1D&from=2026-04-01',
    'https://api.upstox.com/v2/market/dii?data_type=NSE_EQ%7CCASH&interval=1D&from=2026-04-01'
  ]);
});
