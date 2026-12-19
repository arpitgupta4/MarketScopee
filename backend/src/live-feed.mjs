import UpstoxClient from 'upstox-js-sdk';

export function parseMarketDataMessage(message) {
  if (Buffer.isBuffer(message)) return JSON.parse(message.toString('utf8'));
  if (typeof message === 'string') return JSON.parse(message);
  if (message && typeof message === 'object') return message;
  return null;
}

export function quotesFromMarketDataMessage(message) {
  const payload = parseMarketDataMessage(message);
  const feeds = payload?.feeds;
  if (!feeds || typeof feeds !== 'object') return [];

  return Object.entries(feeds).flatMap(([instrumentKey, feed]) => {
    const ltpc = feed?.ltpc ?? feed?.fullFeed?.marketFF?.ltpc ?? feed?.fullFeed?.indexFF?.ltpc;
    if (!ltpc || !Number.isFinite(Number(ltpc.ltp))) return [];
    const details = feed?.fullFeed?.marketFF?.eFeedDetails;
    return [{
      instrumentKey,
      lastPrice: Number(ltpc.ltp),
      closePrice: Number.isFinite(Number(ltpc.cp)) ? Number(ltpc.cp) : null,
      lastTradedQuantity: ltpc.ltq ?? null,
      cumulativeVolume: details?.vtt ?? null
    }];
  });
}

function serializableError(error) {
  return error instanceof Error ? error.message : String(error);
}

export function guardStreamerReconnect(streamer) {
  if (!streamer) return streamer;
  let disarmed = false;
  let inFlight = null;
  const ensure = () => {
    if (streamer.streamer && typeof streamer.streamer.clearSubscriptions !== 'function') {
      streamer.streamer.clearSubscriptions = () => {};
    }
  };
  if (typeof streamer.connect === 'function') {
    const originalConnect = streamer.connect.bind(streamer);
    streamer.connect = async (...args) => {
      if (disarmed) return undefined;
      if (inFlight) return inFlight;
      inFlight = Promise.resolve().then(() => originalConnect(...args)).finally(() => {
        inFlight = null;
        ensure();
      });
      return inFlight;
    };
  }
  if (typeof streamer.autoReconnect === 'function') {
    const originalAutoReconnect = streamer.autoReconnect.bind(streamer);
    streamer.autoReconnect = (enable, ...rest) => {
      disarmed = !enable;
      return originalAutoReconnect(enable, ...rest);
    };
  }
  if (typeof streamer.on === 'function') {
    streamer.on('autoReconnectStopped', () => { disarmed = true; });
  }
  ensure();
  return streamer;
}

export function createLiveFnoFeed({ analyticsToken, store, staticInstrumentKeys = [], logger = console }) {
  const status = {
    enabled: false,
    configured: Boolean(analyticsToken),
    segment: 'FNO',
    mode: 'ltpc',
    state: 'idle',
    subscribedInstrumentCount: 0,
    receivedMessageCount: 0,
    ingestedQuoteCount: 0,
    connectedAt: null,
    lastMessageAt: null,
    lastError: null
  };
  let streamer = null;

  function snapshot() { return { ...status }; }

  function start() {
    if (!analyticsToken) {
      status.state = 'unconfigured';
      return snapshot();
    }

    const instrumentKeys = [...new Set([...staticInstrumentKeys, ...store.listMapped('FNO', 5_000).map(({ instrument_key: key }) => key)])];
    status.subscribedInstrumentCount = instrumentKeys.length;
    if (!instrumentKeys.length) {
      status.state = 'awaiting_instruments';
      return snapshot();
    }

    const client = UpstoxClient.ApiClient.instance;
    client.authentications.OAUTH2.accessToken = analyticsToken;
    streamer = guardStreamerReconnect(new UpstoxClient.MarketDataStreamerV3(instrumentKeys, 'ltpc'));
    streamer.autoReconnect(true, 5, 12);
    status.enabled = true;
    status.state = 'connecting';

    streamer.on('open', () => {
      status.state = 'connected';
      status.connectedAt = Date.now();
      status.lastError = null;
      logger.info(`Upstox F&O LTPC stream connected for ${instrumentKeys.length} approved instruments.`);
    });
    streamer.on('message', (message) => {
      const receivedAt = Date.now();
      try {
        const quotes = quotesFromMarketDataMessage(message);
        status.receivedMessageCount += 1;
        status.lastMessageAt = receivedAt;
        for (const quote of quotes) store.ingestQuote({ ...quote, receivedAt });
        status.ingestedQuoteCount += quotes.length;
      } catch (error) {
        status.lastError = `Feed message ignored: ${serializableError(error)}`;
        logger.warn(status.lastError);
      }
    });
    streamer.on('reconnecting', (attempt) => {
      status.state = 'reconnecting';
      logger.warn(`Upstox F&O LTPC stream ${attempt}.`);
    });
    let handledStop = false;
    streamer.on('autoReconnectStopped', (reason) => {
      if (handledStop) return;
      handledStop = true;
      status.state = 'stopped';
      status.lastError = String(reason);
      logger.error(`Upstox F&O LTPC stream stopped: ${reason}`);
      // Force _enableAutoReconnect = false inside upstox-js-sdk so orphaned close timers exit cleanly.
      try { streamer?.autoReconnect?.(false); } catch {}
    });
    streamer.on('close', () => {
      if (status.state !== 'stopped') status.state = 'disconnected';
    });
    streamer.on('error', (error) => {
      status.lastError = serializableError(error);
      logger.error(`Upstox F&O LTPC stream error: ${status.lastError}`);
    });
    Promise.resolve(streamer.connect()).catch((error) => {
      status.state = 'error';
      status.lastError = serializableError(error);
      logger.error(`Upstox F&O LTPC stream could not start: ${status.lastError}`);
    });
    return snapshot();
  }

  function stop() {
    status.state = 'stopped';
    if (streamer) {
      streamer.autoReconnect(false);
      streamer.disconnect();
      streamer = null;
    }
  }

  return { start, stop, status: snapshot };
}
