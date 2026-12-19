import assert from 'node:assert/strict';
import test from 'node:test';
import { guardStreamerReconnect, quotesFromMarketDataMessage } from '../src/live-feed.mjs';

test('extracts only valid LTPC quotes from a V3 market message', () => {
  const message = Buffer.from(JSON.stringify({
    type: 'live_feed',
    feeds: {
      'NSE_EQ|INE002A01018': { ltpc: { ltp: 1582.4, cp: 1571.6, ltq: '5' } },
      'NSE_EQ|NO_PRICE': { ltpc: {} }
    }
  }));
  assert.deepEqual(quotesFromMarketDataMessage(message), [{
    instrumentKey: 'NSE_EQ|INE002A01018',
    lastPrice: 1582.4,
    closePrice: 1571.6,
    lastTradedQuantity: '5',
    cumulativeVolume: null
  }]);
});

test('ignores market-info messages that have no instrument feed', () => {
  assert.deepEqual(quotesFromMarketDataMessage(JSON.stringify({ type: 'market_info', marketInfo: {} })), []);
});

test('guards MarketDataStreamerV3 against missing clearSubscriptions on reconnect exhaustion', async () => {
  const fakeStreamer = {
    streamer: null,
    async connect() {
      this.streamer = {};
      throw new Error('ENOTFOUND');
    }
  };
  guardStreamerReconnect(fakeStreamer);
  await assert.rejects(() => fakeStreamer.connect(), { message: 'ENOTFOUND' });
  assert.equal(typeof fakeStreamer.streamer.clearSubscriptions, 'function');
  assert.doesNotThrow(() => fakeStreamer.streamer.clearSubscriptions());
});
