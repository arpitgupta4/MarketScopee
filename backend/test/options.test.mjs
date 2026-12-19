import assert from 'node:assert/strict';
import test from 'node:test';
import { validateExpiry } from '../src/options.mjs';
import { UpstoxClient } from '../src/upstox.mjs';

test('accepts documented absolute and relative option expiries', () => {
  assert.equal(validateExpiry('2026-12-31'), '2026-12-31');
  assert.equal(validateExpiry('current_week'), 'current_week');
  assert.throws(() => validateExpiry('tomorrow'), { message: /expiry must be/ });
  assert.throws(() => validateExpiry(null, { required: true }), { message: /expiry is required/ });
});

test('uses documented option endpoints with encoded query parameters', async () => {
  const requested = [];
  const client = new UpstoxClient({
    analyticsToken: 'test-token',
    fetchImpl: async (url) => {
      requested.push(String(url));
      return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 });
    }
  });
  await client.getOptionContracts('NSE_EQ|INE466L01038', 'current_month');
  await client.getPutCallOptionChain('NSE_EQ|INE466L01038', '2026-12-31');
  assert.match(requested[0], /\/v2\/option\/contract\?instrument_key=NSE_EQ%7CINE466L01038&expiry_date=current_month$/);
  assert.match(requested[1], /\/v2\/option\/chain\?instrument_key=NSE_EQ%7CINE466L01038&expiry_date=2026-12-31$/);
});
