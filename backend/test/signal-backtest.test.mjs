import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { backtestCashSignalsToLog, gradeSignalHistoryRows, runCashStrategyBacktest, runFnoStrategyBacktest, simulateTargetStop } from '../src/signal-backtest.mjs';
import { openStore } from '../src/storage.mjs';

function makeSeries(count = 85, start = 175) {
  const base = Date.parse('2026-08-01T00:00:00.000Z');
  return Array.from({ length: count }, (_, idx) => {
    const dip = idx % 3 === 0 ? -2.2 : idx % 3 === 1 ? -0.4 : 1.2;
    const baseClose = Number((start + idx * 0.72 + dip).toFixed(2));
    const isBreakout = idx === 71;
    const close = isBreakout ? Number((baseClose + 6.5).toFixed(2)) : baseClose;
    const surgeVol = isBreakout ? 5_200_000 : 1_800_000;
    const high = isBreakout ? close + 0.5 : close + 3.8;
    const low = isBreakout ? baseClose - 1.2 : close - 3.8;
    const open = isBreakout ? baseClose + 0.5 : close - 1.2;
    return {
      timestamp: new Date(base + idx * 86_400_000).toISOString().slice(0, 10),
      open,
      high,
      low,
      close,
      volume: surgeVol
    };
  });
}

test('grades live BULL and BEAR signal snapshots across forward daily candles', () => {
  const candles = [
    { timestamp: '2026-12-07', open: 100, high: 102, low: 99, close: 100, volume: 1000 },
    { timestamp: '2026-12-08', open: 100, high: 105, low: 100, close: 104, volume: 1000 },
    { timestamp: '2026-12-09', open: 104, high: 106, low: 103, close: 105, volume: 1000 },
    { timestamp: '2026-12-10', open: 105, high: 107, low: 104, close: 106, volume: 1000 },
    { timestamp: '2026-12-11', open: 106, high: 108, low: 105, close: 107, volume: 1000 },
    { timestamp: '2026-12-14', open: 107, high: 111, low: 106, close: 110, volume: 1000 }
  ];
  const candlesByKey = new Map([['NSE_EQ|TEST', candles]]);
  const latestQuoteByKey = new Map([['NSE_EQ|TEST', { lastPrice: 110 }]]);

  const graded = gradeSignalHistoryRows({
    rows: [
      { strategy: 'CASH_MOMENTUM_NOW', sessionDate: '2026-12-07', symbol: 'TEST', instrumentKey: 'NSE_EQ|TEST', signal: 'Momentum now', direction: 'BULL', entryPrice: 100 },
      { strategy: 'FNO_COMBINED', sessionDate: '2026-12-07', symbol: 'TEST', instrumentKey: 'NSE_EQ|TEST', signal: 'Bearish setup', direction: 'BEAR', entryPrice: 100 }
    ],
    candlesByKey,
    latestQuoteByKey
  });

  assert.equal(graded.rows[0].ret1d, 4);
  assert.equal(graded.rows[0].ret3d, 6);
  assert.equal(graded.rows[0].ret5d, 10);
  assert.equal(graded.rows[0].hit1d, true);
  assert.equal(graded.rows[1].ret1d, -4);
  assert.equal(graded.rows[1].hit1d, false);
  assert.equal(graded.summaries.find((s) => s.strategy === 'CASH_MOMENTUM_NOW').oneDay.winRate, 100);
});

test('runs historical Cash strategy backtest locally and persists live signal snapshots in SQLite', () => {
  const series = makeSeries(85, 175);
  // Healthy rising Nifty > 50EMA (~+0.04%/bar) while stock has stronger RS5 & RS60 >= 5%
  const benchHealthy = makeSeries(85, 25000).map((c, i) => ({
    ...c,
    close: 25000 + i * 10
  }));
  const report = runCashStrategyBacktest({
    instruments: [{ symbol: 'TEST', displayName: 'Test Ltd', businessTheme: 'Auto', businessSpecialization: 'Tyres', instrumentKey: 'NSE_EQ|TEST' }],
    candlesByKey: new Map([['NSE_EQ|TEST', series]]),
    benchmarkCandles: benchHealthy,
    lookbackSessions: 25
  });

  assert.ok(report.testedSessionCount > 0);
  assert.ok(report.momentumNow.totalTrades + report.momentumBuilding.totalTrades > 0);

  const folder = mkdtempSync(join(tmpdir(), 'marketscope-history-'));
  const store = openStore(join(folder, 'history.sqlite'));
  store.importAllowlist([{ symbol: 'TEST', displayName: 'Test Ltd', sector: 'Auto', industry: 'Tyres', businessTheme: 'Auto', businessSpecialization: 'Tyres', segment: 'CASH' }], 'hist-rev');
  store.saveMapping({ symbol: 'TEST', instrumentKey: 'NSE_EQ|TEST', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.saveCashSignal({
    symbol: 'TEST', displayName: 'Test Ltd', instrumentKey: 'NSE_EQ|TEST', businessTheme: 'Auto', businessSpecialization: 'Tyres',
    signal: 'Momentum now', confidence: 'Higher', score: 5, rankScore: 88, reason: 'Breakout', scannedAt: Date.parse('2026-12-11T11:30:00+05:30'),
    metrics: { close: 150, dailyChange: 3.1, volumeRatio: 2.2, closePosition: 90, breakoutLevel: 147, medianTurnover: 100_000_000, fiveDayReturn: 6, tenDayReturn: 8, compression: 60 }
  });
  const snap = store.snapshotCurrentSignals('cash', { nowMs: Date.parse('2026-12-11T15:35:00+05:30') });
  assert.equal(snap.saved, 1);
  assert.equal(store.signalHistory()[0].symbol, 'TEST');
  assert.equal(store.signalHistory()[0].sessionDate, '2026-12-11');
  store.saveSignal({
    symbol: 'FNOREAL', displayName: 'FnO Ltd', instrumentKey: 'NSE_EQ|FNOREAL', isIndex: false,
    signal: 'Bearish setup', confidence: 'Higher', score: -4, rankScore: 76, chartBias: 'Bearish setup',
    optionBias: 'Bearish positioning bias', spot: 500, pcr: 0.45, supportStrike: 480, resistanceStrike: 520,
    expiry: '2026-12-29', chainRows: 24, scannedAt: Date.parse('2026-12-11T15:00:00+05:30')
  });
  store.snapshotCurrentSignals('fno', { nowMs: Date.parse('2026-12-11T15:35:00+05:30') });
  assert.equal(store.signalHistory({ strategy: 'cash' }).length, 1);
  assert.equal(store.signalHistory({ strategy: 'fno' }).length, 1);
  assert.equal(store.signalHistory({ strategy: 'fno' })[0].direction, 'BEAR');
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('runs directional Bullish and Bearish FnO trend backtest across stored candles', () => {
  const base = Date.parse('2026-08-01T00:00:00.000Z');
  const makeRealisticSeries = (start, step, waveAmp) => Array.from({ length: 45 }, (_, idx) => {
    const wave = idx % 3 === 0 ? -waveAmp : waveAmp * 0.6;
    const close = Number((start + idx * step + wave).toFixed(2));
    return {
      timestamp: new Date(base + idx * 86_400_000).toISOString().slice(0, 10),
      open: close - (step >= 0 ? 0.4 : -0.4),
      high: close + 1.2,
      low: close - 1.2,
      close,
      volume: 300_000
    };
  });
  const report = runFnoStrategyBacktest({
    instruments: [
      { symbol: 'BULLFNO', displayName: 'Bull FnO Ltd', instrumentKey: 'NSE_EQ|BULLFNO' },
      { symbol: 'BEARFNO', displayName: 'Bear FnO Ltd', instrumentKey: 'NSE_EQ|BEARFNO' }
    ],
    candlesByKey: new Map([
      ['NSE_EQ|BULLFNO', makeRealisticSeries(100, 0.8, 1.2)],
      ['NSE_EQ|BEARFNO', makeRealisticSeries(300, -0.8, -1.2)]
    ]),
    lookbackSessions: 20
  });
  assert.equal(report.mode, 'fno');
  assert.ok(report.bullish.totalTrades > 0);
  assert.ok(report.bearish.totalTrades > 0);
  assert.ok(report.bullish.fiveDay.winRate > 80);
  assert.ok(report.bearish.fiveDay.winRate > 80);
  assert.ok(report.bullish.executedRule.evaluated > 0);
  assert.ok(report.bearish.executedRule.winRate > 70);
});

test('simulateTargetStop handles target, conservative same-bar stop, time expiry, and short rules', () => {
  const bullTarget = simulateTargetStop(100, [{ open: 100.2, high: 102.0, low: 99.8, close: 101.6 }], 'BULL', { targetPct: 1.75, stopPct: 1.25, maxHoldSessions: 2 });
  assert.equal(bullTarget.outcome, 'TARGET');
  assert.equal(bullTarget.ruleReturn, 1.75);

  const sameBarStop = simulateTargetStop(100, [{ open: 100, high: 103, low: 98, close: 102 }], 'BULL', { targetPct: 1.75, stopPct: 1.25, maxHoldSessions: 2 });
  assert.equal(sameBarStop.outcome, 'STOP');
  assert.equal(sameBarStop.ruleReturn, -1.25);

  const timeExit = simulateTargetStop(100, [{ open: 100, high: 101, low: 99.5, close: 100.8 }, { open: 100.8, high: 101.2, low: 100, close: 100.9 }], 'BULL', { targetPct: 1.75, stopPct: 1.25, maxHoldSessions: 2 });
  assert.equal(timeExit.outcome, 'TIME');
  assert.equal(timeExit.ruleReturn, 0.9);

  const bearTarget = simulateTargetStop(100, [{ open: 99.5, high: 100.5, low: 96.0, close: 96.8 }], 'BEAR', { targetPct: 3.5, stopPct: 2.0, maxHoldSessions: 5 });
  assert.equal(bearTarget.outcome, 'TARGET');
  assert.equal(bearTarget.ruleReturn, 3.5);
});

test('gates out Bearish FnO entries above 50D EMA or during strong bullish benchmark regimes', () => {
  const base = Date.parse('2026-08-01T00:00:00.000Z');
  const candleAt = (idx, close) => ({
    timestamp: new Date(base + idx * 86_400_000).toISOString().slice(0, 10),
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 350_000
  });
  const benchmarkCandles = Array.from({ length: 65 }, (_, idx) => candleAt(idx, 20000 + idx * 85));
  const fallingStock = Array.from({ length: 65 }, (_, idx) => candleAt(idx, 500 - idx * 2));
  const report = runFnoStrategyBacktest({
    instruments: [{ symbol: 'SHORTRISK', displayName: 'Short Risk Ltd', instrumentKey: 'NSE_EQ|SHORTRISK' }],
    candlesByKey: new Map([['NSE_EQ|SHORTRISK', fallingStock]]),
    benchmarkCandles,
    lookbackSessions: 20
  });
  assert.equal(report.bearish.totalTrades, 0);
});

test('tracks signal dayClose, next-day open to latest close, and daily progression', () => {
  const candles = [
    { timestamp: '2026-12-10', open: 98, high: 103, low: 97, close: 100, volume: 1000 },
    { timestamp: '2026-12-11', open: 102, high: 106, low: 101, close: 105, volume: 1000 },
    { timestamp: '2026-12-14', open: 105, high: 112, low: 104, close: 110.16, volume: 1000 }
  ];
  const graded = gradeSignalHistoryRows({
    rows: [{
      strategy: 'CASH_MOMENTUM_NOW',
      sessionDate: '2026-12-10',
      symbol: 'OPENRUN',
      instrumentKey: 'NSE_EQ|OPENRUN',
      signal: 'Momentum now',
      direction: 'BULL',
      entryPrice: 99,
      dayClose: 100
    }],
    candlesByKey: new Map([['NSE_EQ|OPENRUN', candles]]),
    latestQuoteByKey: new Map([['NSE_EQ|OPENRUN', { lastPrice: 112.2 }]]),
    todayOpenByKey: new Map([['NSE_EQ|OPENRUN', { tradingDate: '2026-12-15', open: 111 }]])
  });
  const row = graded.rows[0];
  assert.equal(row.dayClose, 100);
  assert.equal(row.nextDayOpen, 102);
  assert.equal(row.latestClose, 112.2);
  assert.equal(row.latestPrice, 112.2);
  assert.equal(row.retOpenToLatest, 10);
  assert.equal(row.retLatest, 12.2);
  assert.equal(row.dailyReturns.length, 3);
  assert.equal(row.dailyReturns[0].date, '2026-12-11');
  assert.equal(row.dailyReturns[0].openToClosePct, 2.94);
  assert.equal(row.dailyReturns[2].live, true);

  const zeroDayCloseFallback = gradeSignalHistoryRows({
    rows: [{ strategy: 'CASH_MOMENTUM_NOW', sessionDate: '2026-12-17', symbol: 'ZEROFIX', instrumentKey: 'NSE_EQ|ZEROFIX', signal: 'Momentum now', direction: 'BULL', entryPrice: 3584.6, dayClose: 0 }],
    candlesByKey: new Map(),
    latestQuoteByKey: new Map([['NSE_EQ|ZEROFIX', { lastPrice: 3584.6, receivedAt: Date.parse('2026-12-18T03:45:00+05:30') }]])
  });
  assert.equal(zeroDayCloseFallback.rows[0].dayClose, 3584.6);
  assert.equal(zeroDayCloseFallback.rows[0].latestClose, 3584.6);
  assert.equal(zeroDayCloseFallback.rows[0].latestDate, '2026-12-17');
});

test('syncs signal_history day_close_paise from daily_candle and ranks top stocks per day', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-ranked-'));
  const store = openStore(join(folder, 'ranked.sqlite'));
  store.importAllowlist([
    { symbol: 'ALPHA', displayName: 'Alpha Ltd', sector: 'Tech', industry: 'IT', segment: 'CASH' },
    { symbol: 'BETA', displayName: 'Beta Ltd', sector: 'Tech', industry: 'IT', segment: 'CASH' }
  ], 'rev');
  store.saveMapping({ symbol: 'ALPHA', instrumentKey: 'NSE_EQ|ALPHA', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });
  store.saveMapping({ symbol: 'BETA', instrumentKey: 'NSE_EQ|BETA', upstoxSegment: 'NSE_EQ', exchange: 'NSE', instrumentType: 'EQ', verifiedAt: 1 });

  store.saveSignalHistory([
    { strategy: 'CASH_MOMENTUM_NOW', sessionDate: '2026-12-14', symbol: 'ALPHA', instrumentKey: 'NSE_EQ|ALPHA', signal: 'Momentum now', direction: 'BULL', score: 5, rankScore: 95, entryPrice: 100 },
    { strategy: 'CASH_MOMENTUM_NOW', sessionDate: '2026-12-14', symbol: 'BETA', instrumentKey: 'NSE_EQ|BETA', signal: 'Momentum now', direction: 'BULL', score: 4, rankScore: 70, entryPrice: 200 }
  ]);
  store.saveDailyHistory('NSE_EQ|ALPHA', [{ timestamp: '2026-12-14', open: 99, high: 105, low: 98, close: 104.5, volume: 1000 }]);

  const ranked = store.signalHistoryRanked({ strategy: 'all', maxDays: 10 });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].symbol, 'ALPHA');
  assert.equal(ranked[0].dayRank, 1);
  assert.equal(ranked[0].dayTotal, 2);
  assert.equal(ranked[0].dayClose, 104.5);
  assert.equal(ranked[1].dayClose, null);

  const batch = store.listDailyCandlesForKeys(['NSE_EQ|ALPHA'], '2026-12-01');
  assert.equal(batch.get('NSE_EQ|ALPHA')?.[0]?.close, 104.5);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('limits snapshotCurrentSignals(cash) and cash history queries to exact Cash Signals tab counts (20+20)', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marketscope-cashtab-'));
  const store = openStore(join(folder, 'cashtab.sqlite'));
  const allowlist = Array.from({ length: 50 }, (_, idx) => ({
    symbol: `CASH${idx + 1}`,
    displayName: `Cash ${idx + 1} Ltd`,
    sector: 'Tech',
    industry: 'IT',
    segment: 'CASH'
  }));
  store.importAllowlist(allowlist, 'rev');
  for (let i = 0; i < 50; i += 1) {
    store.saveCashSignal({
      symbol: `CASH${i + 1}`,
      displayName: `Cash ${i + 1} Ltd`,
      instrumentKey: `NSE_EQ|CASH${i + 1}`,
      signal: i < 25 ? 'Momentum now' : 'Momentum building',
      confidence: 'Higher',
      score: 5,
      rankScore: 100 - i,
      reason: 'Setup',
      scannedAt: Date.parse('2026-12-17T15:30:00+05:30'),
      metrics: { close: 100 + i, medianTurnover: 100_000_000 }
    });
  }
  const snap = store.snapshotCurrentSignals('cash', { nowMs: Date.parse('2026-12-17T15:35:00+05:30') });
  assert.equal(snap.saved, 40);
  const cashRows = store.signalHistoryRanked({ strategy: 'cash', maxDays: 10 });
  assert.equal(cashRows.length, 40);
  assert.equal(cashRows.filter((r) => r.strategy === 'CASH_MOMENTUM_NOW').length, 20);
  assert.equal(cashRows.filter((r) => r.strategy === 'CASH_MOMENTUM_BUILDING').length, 20);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

test('backtestCashSignalsToLog replays Cash strategies from fromDate with 14D cooldown and grades dayClose to today close', () => {
  const series = makeSeries(85, 175);
  const breakDate = series[71].timestamp;
  const latestDate = series.at(-1).timestamp;
  const benchHealthy = series.map((c, i) => ({
    ...c,
    close: 25000 + i * 10
  }));
  const bt = backtestCashSignalsToLog({
    instruments: [{ symbol: 'CASHLOG', displayName: 'Cash Log Ltd', sector: 'Auto', businessTheme: 'Auto', instrumentKey: 'NSE_EQ|CASHLOG' }],
    candlesByKey: new Map([['NSE_EQ|CASHLOG', series]]),
    benchmarkCandles: benchHealthy,
    fromDate: breakDate
  });
  assert.ok(bt.sessionsTested > 0);
  assert.ok(bt.records.some((r) => r.symbol === 'CASHLOG' && r.sessionDate === breakDate));
  // With 14D cooldown, CASHLOG logs at most once within the remaining 13 sessions after breakDate
  assert.equal(bt.records.filter((r) => r.symbol === 'CASHLOG').length, 1);
  const graded = gradeSignalHistoryRows({
    rows: bt.records.filter((r) => r.sessionDate === breakDate),
    candlesByKey: new Map([['NSE_EQ|CASHLOG', series]])
  });
  const row = graded.rows[0];
  assert.equal(row.dayClose, Number(series[71].close.toFixed(2)));
  assert.equal(row.latestDate, latestDate);
  const expectedPct = Number((((series.at(-1).close - series[71].close) / series[71].close) * 100).toFixed(2));
  assert.equal(row.retLatest, expectedPct);
});

test('gradeSignalHistoryRows tracks +10% target, -7% stop, and skips > +3% next-open gaps', () => {
  const graded = gradeSignalHistoryRows({
    rows: [
      { strategy: 'CASH_BTST_BREAKOUT', sessionDate: '2026-12-07', symbol: 'WIN10', instrumentKey: 'NSE_EQ|WIN10', signal: 'BTST — Strong Close', direction: 'BULL', dayClose: 100 },
      { strategy: 'CASH_BTST_BREAKOUT', sessionDate: '2026-12-07', symbol: 'STOP7', instrumentKey: 'NSE_EQ|STOP7', signal: 'BTST — Strong Close', direction: 'BULL', dayClose: 100 },
      { strategy: 'CASH_BTST_BREAKOUT', sessionDate: '2026-12-07', symbol: 'GAP4', instrumentKey: 'NSE_EQ|GAP4', signal: 'BTST — Strong Close', direction: 'BULL', dayClose: 100 }
    ],
    candlesByKey: new Map([
      ['NSE_EQ|WIN10', [
        { timestamp: '2026-12-07', open: 98, high: 101, low: 97, close: 100, volume: 1000 },
        { timestamp: '2026-12-08', open: 101, high: 104, low: 100, close: 103, volume: 1000 },
        { timestamp: '2026-12-09', open: 103, high: 112, low: 102, close: 108, volume: 1000 }
      ]],
      ['NSE_EQ|STOP7', [
        { timestamp: '2026-12-07', open: 98, high: 101, low: 97, close: 100, volume: 1000 },
        { timestamp: '2026-12-08', open: 100, high: 102, low: 92, close: 94, volume: 1000 }
      ]],
      ['NSE_EQ|GAP4', [
        { timestamp: '2026-12-07', open: 98, high: 101, low: 97, close: 100, volume: 1000 },
        { timestamp: '2026-12-08', open: 104.5, high: 105, low: 95, close: 96, volume: 1000 }
      ]]
    ])
  });
  assert.equal(graded.rows[0].rule10_7Outcome, 'TARGET_10');
  assert.equal(graded.rows[0].rule10_7Return, 10);
  assert.equal(graded.rows[1].rule10_7Outcome, 'STOP_7');
  assert.equal(graded.rows[1].rule10_7Return, -7);
  assert.equal(graded.rows[2].rule10_7Outcome, 'SKIP_GAP');
  assert.equal(graded.rows[2].rule10_7Return, null);
  assert.equal(graded.summaries[0].rule10_7.targets, 1);
  assert.equal(graded.summaries[0].rule10_7.stops, 1);
  assert.equal(graded.summaries[0].rule10_7.skippedGap, 1);
});

test('listDailyCandlesForKeys supplies >60-session forward bars so historical grading uses t+1 instead of trailing window', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ms-hist-candles-'));
  const store = openStore(join(folder, 'test.sqlite'));
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  const candles = Array.from({ length: 110 }, (_, i) => {
    const close = i === 10 ? 100 : i === 11 ? 101.5 : i === 12 ? 108 : 100 + i * 0.5;
    return {
      timestamp: new Date(base + i * 86_400_000).toISOString().slice(0, 10),
      open: i === 11 ? 100.5 : i === 12 ? 102 : close - 0.5,
      high: i === 12 ? 113 : close + 1,
      low: close - 1,
      close,
      volume: 500_000
    };
  });
  const key = 'NSE_EQ|HISTTEST';
  store.saveDailyHistory(key, candles, Date.now());
  const signalDate = candles[10].timestamp;
  const loaded = store.listDailyCandlesForKeys([key], signalDate);
  const graded = gradeSignalHistoryRows({
    rows: [{
      strategy: 'CASH_BTST_BREAKOUT',
      sessionDate: signalDate,
      symbol: 'HISTTEST',
      instrumentKey: key,
      signal: 'BTST — Strong Close',
      direction: 'BULL',
      dayClose: 100
    }],
    candlesByKey: loaded
  });
  const row = graded.rows[0];
  assert.equal(row.nextDayDate, candles[11].timestamp);
  assert.equal(row.nextDayOpen, 100.5);
  assert.equal(row.ret1d, 1.5);
  assert.equal(row.rule10_7Outcome, 'TARGET_10');
  assert.equal(row.rule10_7Return, 10);
  store.close();
  rmSync(folder, { recursive: true, force: true });
});
