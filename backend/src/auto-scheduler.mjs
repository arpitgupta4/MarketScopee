const istPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

export const DEFAULT_AUTO_SCAN_CONFIG = {
  enabled: true,
  cashIntervalMinutes: 15,
  fnoIntervalMinutes: 30,
  syncFiiDiiAfterClose: true,
  browserAlerts: false
};

export function istScheduleClock(ms = Date.now()) {
  const parts = istPartsFormatter.formatToParts(new Date(ms));
  const part = (type) => parts.find((item) => item.type === type)?.value ?? '';
  const date = `${part('year')}-${part('month')}-${part('day')}`;
  const weekday = part('weekday');
  const hour = Number(part('hour'));
  const minute = Number(part('minute'));
  const minuteOfDay = hour * 60 + minute;
  const isTradingDay = !['Sat', 'Sun'].includes(weekday);
  const isMarketOpen = isTradingDay && minuteOfDay >= 9 * 60 + 15 && minuteOfDay <= 15 * 60 + 30;
  return {
    date,
    weekday,
    clock: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} IST`,
    minuteOfDay,
    isTradingDay,
    isMarketOpen
  };
}

export function sanitizeAutoScanConfig(input = {}, fallback = DEFAULT_AUTO_SCAN_CONFIG) {
  const allowedCash = [0, 5, 10, 15, 30, 60];
  const allowedFno = [0, 15, 30, 60];
  const cashRaw = Number(input.cashIntervalMinutes ?? fallback.cashIntervalMinutes);
  const fnoRaw = Number(input.fnoIntervalMinutes ?? fallback.fnoIntervalMinutes);
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : Boolean(fallback.enabled),
    cashIntervalMinutes: allowedCash.includes(cashRaw) ? cashRaw : fallback.cashIntervalMinutes,
    fnoIntervalMinutes: allowedFno.includes(fnoRaw) ? fnoRaw : fallback.fnoIntervalMinutes,
    syncFiiDiiAfterClose: typeof input.syncFiiDiiAfterClose === 'boolean' ? input.syncFiiDiiAfterClose : Boolean(fallback.syncFiiDiiAfterClose),
    browserAlerts: typeof input.browserAlerts === 'boolean' ? input.browserAlerts : Boolean(fallback.browserAlerts)
  };
}

/**
 * Coordinates automatic Cash/FnO scans during NSE market hours (09:15-15:30 IST, Mon-Fri)
 * plus a once-daily post-close snapshot and optional FII/DII sync.
 */
export function createAutoScheduler({
  loadConfig,
  saveConfig,
  hasToken = () => true,
  isCashBusy = () => false,
  isFnoBusy = () => false,
  runCashScan = async () => {},
  runFnoScan = async () => {},
  snapshotEod = async () => {},
  runDailyHistorySync = async () => {},
  runFiiDiiSync = async () => {},
  pollIntervalMs = 30_000
}) {
  let config = sanitizeAutoScanConfig(loadConfig?.() ?? {}, DEFAULT_AUTO_SCAN_CONFIG);
  let lastCashRunAt = null;
  let lastFnoRunAt = null;
  let lastEodSnapshotDate = null;
  let lastHistorySyncDate = null;
  let lastFiiSyncDate = null;
  let lastAction = null;
  let timer = null;

  function status(nowMs = Date.now()) {
    const ist = istScheduleClock(nowMs);
    const nextCashScanAt = config.enabled && ist.isMarketOpen && config.cashIntervalMinutes > 0
      ? (lastCashRunAt ? lastCashRunAt + config.cashIntervalMinutes * 60_000 : nowMs)
      : null;
    const nextFnoScanAt = config.enabled && ist.isMarketOpen && config.fnoIntervalMinutes > 0
      ? (lastFnoRunAt ? lastFnoRunAt + config.fnoIntervalMinutes * 60_000 : nowMs)
      : null;
    return {
      ...config,
      hasToken: Boolean(hasToken()),
      marketOpen: ist.isMarketOpen,
      isTradingDay: ist.isTradingDay,
      sessionDate: ist.date,
      istClock: ist.clock,
      lastCashRunAt,
      lastFnoRunAt,
      nextCashScanAt,
      nextFnoScanAt,
      lastEodSnapshotDate,
      lastHistorySyncDate,
      lastFiiSyncDate,
      lastAction
    };
  }

  function updateConfig(patch) {
    config = sanitizeAutoScanConfig({ ...config, ...patch }, config);
    saveConfig?.(config);
    return status();
  }

  async function tick(nowMs = Date.now()) {
    if (!config.enabled || !hasToken()) return { ran: [], ...status(nowMs) };
    const ist = istScheduleClock(nowMs);
    const ran = [];

    if (ist.isMarketOpen) {
      if (config.cashIntervalMinutes > 0 && !isCashBusy()) {
        const due = !lastCashRunAt || (nowMs - lastCashRunAt) >= config.cashIntervalMinutes * 60_000;
        if (due) {
          lastCashRunAt = nowMs;
          ran.push('cash');
          lastAction = `Auto-started Cash scan at ${ist.clock}`;
          await Promise.resolve(runCashScan());
        }
      }
      if (config.fnoIntervalMinutes > 0 && !isFnoBusy()) {
        const due = !lastFnoRunAt || (nowMs - lastFnoRunAt) >= config.fnoIntervalMinutes * 60_000;
        if (due) {
          lastFnoRunAt = nowMs;
          ran.push('fno');
          lastAction = `Auto-started FnO scan at ${ist.clock}`;
          await Promise.resolve(runFnoScan());
        }
      }
    } else if (ist.isTradingDay && ist.minuteOfDay >= 15 * 60 + 32) {
      if (lastEodSnapshotDate !== ist.date) {
        lastEodSnapshotDate = ist.date;
        ran.push('eod-snapshot');
        lastAction = `Captured EOD signal snapshot at ${ist.clock}`;
        await Promise.resolve(snapshotEod());
      }
      if (ist.minuteOfDay >= 15 * 60 + 45 && lastHistorySyncDate !== ist.date) {
        lastHistorySyncDate = ist.date;
        ran.push('daily-history');
        lastAction = `Auto-syncing EOD daily candles at ${ist.clock}`;
        await Promise.resolve(runDailyHistorySync());
      }
      if (config.syncFiiDiiAfterClose && ist.minuteOfDay >= 18 * 60 + 30 && lastFiiSyncDate !== ist.date) {
        lastFiiSyncDate = ist.date;
        ran.push('fii-dii');
        lastAction = `Auto-synced FII/DII activity at ${ist.clock}`;
        await Promise.resolve(runFiiDiiSync());
      }
    }

    return { ran, ...status(nowMs) };
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      void tick().catch(() => { /* Background auto-scheduler isolates transient errors. */ });
    }, pollIntervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { status, updateConfig, tick, start, stop };
}
