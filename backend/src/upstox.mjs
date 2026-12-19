import { gunzipSync } from 'node:zlib';

const nseInstrumentMasterUrl = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
// The documented Standard API limits are 50/sec, 500/minute, and 2,000 per
// 30 minutes. We deliberately retain a little headroom for manual research
// calls and upstream boundary timing, while sharing one limiter across every
// REST method on this local Upstox client.
export class StandardApiRateLimiter {
  constructor({ perSecond = 20, perMinute = 450, perThirtyMinutes = 1_900, minSpacingMs = 50, now = () => Date.now(), sleepFn = sleep } = {}) {
    this.limits = [{ count: perSecond, milliseconds: 1_000 }, { count: perMinute, milliseconds: 60_000 }, { count: perThirtyMinutes, milliseconds: 1_800_000 }];
    this.minSpacingMs = minSpacingMs;
    this.now = now;
    this.sleepFn = sleepFn;
    this.timestamps = [];
    this.nextAllowedAt = 0;
    this.cooldownUntil = 0;
    this.tail = Promise.resolve();
  }

  acquire() {
    const reservation = this.tail.then(() => this.reserve());
    this.tail = reservation.then(() => undefined, () => undefined);
    return reservation;
  }

  backoff(milliseconds = 60_000) {
    this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + Math.max(0, milliseconds));
  }

  async reserve() {
    while (true) {
      const current = this.now();
      const longestWindow = this.limits.at(-1).milliseconds;
      this.timestamps = this.timestamps.filter((timestamp) => timestamp > current - longestWindow);
      let next = Math.max(current, this.nextAllowedAt, this.cooldownUntil);
      for (const limit of this.limits) {
        const inWindow = this.timestamps.filter((timestamp) => timestamp > current - limit.milliseconds);
        if (inWindow.length >= limit.count) next = Math.max(next, inWindow[0] + limit.milliseconds);
      }
      if (next <= current) {
        this.timestamps.push(current);
        this.nextAllowedAt = current + this.minSpacingMs;
        return;
      }
      await this.sleepFn(next - current);
    }
  }
}
export class UpstoxApiError extends Error {
  constructor(status, errors) {
    super(errors?.[0]?.message ?? `Upstox API request failed with HTTP ${status}`);
    this.name = 'UpstoxApiError';
    this.status = status;
    this.errors = errors ?? [];
  }
}

export class UpstoxClient {
  constructor({ analyticsToken, fetchImpl = fetch, rateLimiter = new StandardApiRateLimiter(), requestTimeoutMs = 20_000 }) {
    this.analyticsToken = analyticsToken;
    this.fetchImpl = fetchImpl;
    this.rateLimiter = rateLimiter;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  updateToken(newToken) {
    this.analyticsToken = String(newToken ?? '').trim();
  }

  assertConfigured() {
    if (!this.analyticsToken) throw new Error('UPSTOX_ANALYTICS_TOKEN is not configured.');
  }

  async requestEnvelope(path) {
    this.assertConfigured();
    await this.rateLimiter.acquire();
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(this.requestTimeoutMs) : undefined;
    const response = await this.fetchImpl(`https://api.upstox.com${path}`, {
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${this.analyticsToken}` },
      ...(signal ? { signal } : {})
    });
    const payload = await response.json().catch(() => ({ status: 'error', errors: [{ message: 'Upstox returned a non-JSON response.' }] }));
    if (response.status === 429) {
      const retryAfterSeconds = Number(response.headers.get('retry-after'));
      this.rateLimiter.backoff(Number.isFinite(retryAfterSeconds) ? retryAfterSeconds * 1_000 : 60_000);
    }
    if (!response.ok || payload.status === 'error') throw new UpstoxApiError(response.status, payload.errors);
    return payload;
  }

  async request(path) {
    return (await this.requestEnvelope(path)).data;
  }

  async searchNseEquity(symbol) {
    const query = new URLSearchParams({ query: symbol, exchanges: 'NSE', segments: 'EQ', page_number: '1', records: '30' });
    const instruments = await this.request(`/v2/instruments/search?${query}`);
    return instruments.find((instrument) => instrument.trading_symbol === symbol && instrument.segment === 'NSE_EQ' && instrument.instrument_type === 'EQ') ?? null;
  }

  async getNseEquityInstrumentMap() {
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(Math.max(this.requestTimeoutMs, 45_000)) : undefined;
    const response = await this.fetchImpl(nseInstrumentMasterUrl, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    if (!response.ok) throw new UpstoxApiError(response.status, [{ message: 'Unable to download the Upstox NSE instrument master.' }]);
    const source = Buffer.from(await response.arrayBuffer());
    let text;
    try { text = gunzipSync(source).toString('utf8'); } catch { text = source.toString('utf8'); }
    const payload = JSON.parse(text);
    const rows = Array.isArray(payload) ? payload : payload.data ?? [];
    const instruments = new Map();
    for (const row of rows) {
      const symbol = String(row.trading_symbol ?? row.tradingsymbol ?? row.symbol ?? '').trim().toUpperCase();
      const segment = String(row.segment ?? '').toUpperCase();
      const type = String(row.instrument_type ?? row.instrumentType ?? '').toUpperCase();
      if (symbol && segment === 'NSE_EQ' && type === 'EQ' && row.instrument_key) instruments.set(symbol, row);
    }
    return instruments;
  }

  async getAllNseExchangeTokens() {
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(Math.max(this.requestTimeoutMs, 45_000)) : undefined;
    const response = await this.fetchImpl(nseInstrumentMasterUrl, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    if (!response.ok) throw new UpstoxApiError(response.status, [{ message: 'Unable to download the Upstox NSE instrument master.' }]);
    const source = Buffer.from(await response.arrayBuffer());
    let text;
    try { text = gunzipSync(source).toString('utf8'); } catch { text = source.toString('utf8'); }
    const payload = JSON.parse(text);
    const rows = Array.isArray(payload) ? payload : payload.data ?? [];
    const tokens = [];
    for (const row of rows) {
      if (String(row.segment ?? '').toUpperCase() === 'NSE_EQ' && row.exchange_token) {
        tokens.push({
          symbol: String(row.trading_symbol ?? row.tradingsymbol ?? row.symbol ?? '').trim().toUpperCase(),
          instrumentKey: row.instrument_key ?? null,
          exchangeToken: String(row.exchange_token)
        });
      }
    }
    return tokens;
  }

  async getLtp(instrumentKeys) {
    const result = {};
    for (let index = 0; index < instrumentKeys.length; index += 500) {
      const keys = instrumentKeys.slice(index, index + 500);
      const query = new URLSearchParams({ instrument_key: keys.join(',') });
      Object.assign(result, await this.request(`/v3/market-quote/ltp?${query}`));
    }
    return result;
  }

  async getFullQuotes(instrumentKeys) {
    const result = {};
    const keys = [...new Set(instrumentKeys ?? [])].filter(Boolean);
    for (let index = 0; index < keys.length; index += 500) {
      const batch = keys.slice(index, index + 500);
      const query = new URLSearchParams({ instrument_key: batch.join(',') });
      Object.assign(result, await this.request(`/v3/market-quote/quotes?${query}`));
    }
    return result;
  }

  async getOptionContracts(instrumentKey, expiryDate = null) {
    const query = new URLSearchParams({ instrument_key: instrumentKey });
    if (expiryDate) query.set('expiry_date', expiryDate);
    return this.request(`/v2/option/contract?${query}`);
  }

  async getPutCallOptionChain(instrumentKey, expiryDate) {
    const query = new URLSearchParams({ instrument_key: instrumentKey, expiry_date: expiryDate });
    return this.request(`/v2/option/chain?${query}`);
  }

  async getHistoricalCandles({ instrumentKey, unit, interval, to, from }) {
    const path = ['/v3/historical-candle', encodeURIComponent(instrumentKey), unit, interval, to, from].join('/');
    return this.request(path);
  }

  async getIntradayCandles({ instrumentKey, unit = 'minutes', interval = '5' }) {
    const path = ['/v3/historical-candle/intraday', encodeURIComponent(instrumentKey), unit, String(interval)].join('/');
    return this.request(path);
  }

  async getFundamental(isin, resource, parameters = {}) {
    const allowedResources = new Set(['profile', 'balance-sheet', 'cash-flow', 'income-statement', 'share-holdings', 'key-ratios', 'corporate-actions', 'competitors']);
    if (!/^[A-Z0-9]{12}$/.test(String(isin)) || !allowedResources.has(resource)) {
      throw new Error('Invalid fundamentals request.');
    }
    const query = new URLSearchParams(Object.entries(parameters).filter(([, value]) => value != null && value !== '').map(([key, value]) => [key, String(value)]));
    return this.request(`/v2/fundamentals/${encodeURIComponent(isin)}/${resource}${query.size ? `?${query}` : ''}`);
  }

  async getNews(instrumentKeys, { pageNumber = 1, pageSize = 100 } = {}) {
    const keys = [...new Set(instrumentKeys ?? [])].filter(Boolean);
    if (!keys.length || keys.length > 30 || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 100 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new Error('News requests need 1–30 instrument keys and page values between 1 and 100.');
    }
    const query = new URLSearchParams({ category: 'instrument_keys', instrument_keys: keys.join(','), page_number: String(pageNumber), page_size: String(pageSize) });
    return this.requestEnvelope(`/v2/news?${query}`);
  }

  async getFiiActivity({ from, interval = '1D' } = {}) {
    const query = new URLSearchParams({ data_type: 'NSE_EQ|CASH', interval });
    if (from) query.set('from', from);
    return this.request(`/v2/market/fii?${query}`);
  }

  async getDiiActivity({ from, interval = '1D' } = {}) {
    const query = new URLSearchParams({ data_type: 'NSE_EQ|CASH', interval });
    if (from) query.set('from', from);
    return this.request(`/v2/market/dii?${query}`);
  }
}
