import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutoScheduler, istScheduleClock, sanitizeAutoScanConfig } from '../src/auto-scheduler.mjs';

test('accurately evaluates IST market-hours and weekend windows', () => {
  assert.equal(istScheduleClock(Date.parse('2026-12-11T10:30:00+05:30')).isMarketOpen, true);
  assert.equal(istScheduleClock(Date.parse('2026-12-11T09:10:00+05:30')).isMarketOpen, false);
  assert.equal(istScheduleClock(Date.parse('2026-12-11T15:35:00+05:30')).isMarketOpen, false);
  assert.equal(istScheduleClock(Date.parse('2026-12-12T11:00:00+05:30')).isTradingDay, false);
});

test('schedules market-hours Cash/FnO scans cleanly and captures post-close EOD snapshot & FII/DII once per day', async () => {
  let savedConfig = null;
  let cashRuns = 0;
  let fnoRuns = 0;
  let eodRuns = 0;
  let historyRuns = 0;
  let fiiRuns = 0;

  const scheduler = createAutoScheduler({
    loadConfig: () => ({ enabled: true, cashIntervalMinutes: 15, fnoIntervalMinutes: 30, syncFiiDiiAfterClose: true }),
    saveConfig: (cfg) => { savedConfig = cfg; },
    hasToken: () => true,
    runCashScan: () => { cashRuns += 1; },
    runFnoScan: () => { fnoRuns += 1; },
    snapshotEod: () => { eodRuns += 1; },
    runDailyHistorySync: () => { historyRuns += 1; },
    runFiiDiiSync: () => { fiiRuns += 1; }
  });

  // First live tick triggers both
  await scheduler.tick(Date.parse('2026-12-11T10:00:00+05:30'));
  assert.equal(cashRuns, 1);
  assert.equal(fnoRuns, 1);

  // 10m later: neither due yet
  await scheduler.tick(Date.parse('2026-12-11T10:10:00+05:30'));
  assert.equal(cashRuns, 1);
  assert.equal(fnoRuns, 1);

  // 16m after start: Cash due, FnO not due
  await scheduler.tick(Date.parse('2026-12-11T10:16:00+05:30'));
  assert.equal(cashRuns, 2);
  assert.equal(fnoRuns, 1);

  // Post-close 15:35 -> captures EOD snapshot once; 15:46 -> triggers EOD daily history sync once
  await scheduler.tick(Date.parse('2026-12-11T15:35:00+05:30'));
  await scheduler.tick(Date.parse('2026-12-11T15:40:00+05:30'));
  assert.equal(eodRuns, 1);
  assert.equal(historyRuns, 0);
  await scheduler.tick(Date.parse('2026-12-11T15:46:00+05:30'));
  await scheduler.tick(Date.parse('2026-12-11T15:50:00+05:30'));
  assert.equal(historyRuns, 1);
  assert.equal(fiiRuns, 0);

  // Evening 18:45 -> triggers FII/DII once
  await scheduler.tick(Date.parse('2026-12-11T18:45:00+05:30'));
  await scheduler.tick(Date.parse('2026-12-11T18:50:00+05:30'));
  assert.equal(fiiRuns, 1);

  // Disabling pauses further scans
  scheduler.updateConfig({ enabled: false });
  assert.equal(savedConfig.enabled, false);
  await scheduler.tick(Date.parse('2026-12-14T10:00:00+05:30'));
  assert.equal(cashRuns, 2);

  assert.equal(sanitizeAutoScanConfig({ cashIntervalMinutes: 999 }).cashIntervalMinutes, 15);
});
