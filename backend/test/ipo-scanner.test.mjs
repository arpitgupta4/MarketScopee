import assert from 'node:assert/strict';
import test from 'node:test';
import { scanDailyStrategiesUniverse } from '../src/daily-strategies.mjs';
import { classifyIpoListing, evaluateIpoSetups, scanIpoUniverse } from '../src/ipo-scanner.mjs';

function makeSeries(startDate, count, closeFn, volFn) {
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
  return Array.from({ length: count }, (_, i) => {
    const close = Number(closeFn(i).toFixed(2));
    const isLast = i === count - 1;
    const open = i === count - 1 ? close * 0.985 : close * 0.996;
    const high = Math.max(open, close) * (isLast ? 1.003 : 1.008);
    const low = Math.min(open, close) * (isLast ? 0.992 : 0.990);
    return {
      timestamp: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close,
      volume: volFn ? volFn(i) : (isLast ? 850_000 : 380_000)
    };
  });
}

test('ipo-scanner detects 2025, 2026, and future 2027+ listings dynamically while excluding pre-anchor stocks', () => {
  const oldStock = makeSeries('2025-01-01', 120, (i) => 200 + i * 0.4);
  const ipo2025 = makeSeries('2025-07-15', 140, (i) => (i < 139 ? 150 + i * 0.35 : 204), (i) => (i === 139 ? 900_000 : 350_000));
  // Young 2026 IPO with only 24 sessions (< 65 standard min): climbs, coils, breaks IPO high on volume
  const ipo2026 = makeSeries(
    '2026-10-20',
    24,
    (i) => (i < 12 ? 300 + i * 2.5 : i < 23 ? 326 + Math.sin(i) * 1.2 : 338),
    (i) => (i >= 18 && i < 23 ? 210_000 : i === 23 ? 820_000 : 420_000)
  );
  // Future 2027 IPO with 18 sessions
  const ipo2027 = makeSeries(
    '2027-02-01',
    18,
    (i) => (i < 10 ? 400 + i * 2.2 : i < 17 ? 420 + (i % 2) * 0.8 : 434),
    (i) => (i >= 12 && i < 17 ? 190_000 : i === 17 ? 780_000 : 380_000)
  );

  assert.equal(classifyIpoListing({ symbol: 'OLDCO' }, oldStock, { anchorDate: '2025-01-01' }), null);
  assert.equal(classifyIpoListing({ symbol: 'IPO26' }, ipo2026, { anchorDate: '2025-01-01' })?.ipoYear, '2026');
  assert.equal(classifyIpoListing({ symbol: 'IPO27' }, ipo2027, { anchorDate: '2025-01-01' })?.ipoYear, '2027');

  const youngEval = evaluateIpoSetups(
    { symbol: 'IPO26', displayName: 'IPO 2026 Ltd', instrumentKey: 'NSE_EQ|IPO26', sector: 'Capital Goods' },
    ipo2026,
    { anchorDate: '2025-01-01', minTurnoverRupees: 20_000_000 }
  );
  assert.ok(youngEval.matches.some((m) => m.strategyKey === 'IPO_ATH_BREAKOUT' || m.strategyKey === 'IPO_BASE_BREAKOUT'), 'Expected young 24-bar 2026 IPO breakout');

  const universeReport = scanIpoUniverse({
    instruments: [
      { symbol: 'OLDCO', displayName: 'Old Co', instrumentKey: 'NSE_EQ|OLDCO', sector: 'IT' },
      { symbol: 'IPO25', displayName: 'IPO 2025', instrumentKey: 'NSE_EQ|IPO25', sector: 'Pharma' },
      { symbol: 'IPO26', displayName: 'IPO 2026', instrumentKey: 'NSE_EQ|IPO26', sector: 'Capital Goods' },
      { symbol: 'IPO27', displayName: 'IPO 2027', instrumentKey: 'NSE_EQ|IPO27', sector: 'Defence' }
    ],
    candlesByKey: new Map([
      ['NSE_EQ|OLDCO', oldStock],
      ['NSE_EQ|IPO25', ipo2025],
      ['NSE_EQ|IPO26', ipo2026],
      ['NSE_EQ|IPO27', ipo2027]
    ]),
    historyStartDate: '2025-01-01',
    minTurnoverRupees: 20_000_000,
    minQuantScore: 55
  });

  assert.deepEqual(universeReport.years, ['2027', '2026', '2025']);
  assert.equal(universeReport.universeCountsByYear['2025'], 1);
  assert.equal(universeReport.universeCountsByYear['2026'], 1);
  assert.equal(universeReport.universeCountsByYear['2027'], 1);
  assert.ok(!universeReport.topAll.some((r) => r.symbol === 'OLDCO'), 'Established pre-2025 stock must not appear in IPO scanner');
  assert.ok(universeReport.byYear['2026'].some((r) => r.symbol === 'IPO26'));
  assert.ok(universeReport.byYear['2027'].some((r) => r.symbol === 'IPO27'));
});

test('scanDailyStrategiesUniverse includes ipo report alongside standard 21 strategies', () => {
  const ipo2026 = makeSeries(
    '2026-09-10',
    26,
    (i) => (i < 16 ? 250 + i * 2.1 : i < 25 ? 282 + (i % 3) * 0.7 : 294),
    (i) => (i >= 19 && i < 25 ? 160_000 : i === 25 ? 690_000 : 350_000)
  );
  const scan = scanDailyStrategiesUniverse({
    instruments: [{ symbol: 'NEWIPO', displayName: 'New IPO Ltd', instrumentKey: 'NSE_EQ|NEWIPO', sector: 'Chemicals' }],
    candlesByKey: new Map([['NSE_EQ|NEWIPO', ipo2026]]),
    historyStartDate: '2025-01-01',
    minTurnoverRupees: 20_000_000,
    minQuantScore: 55
  });
  assert.ok(scan.ipo);
  assert.equal(scan.ipo.totalIpoUniverse, 1);
  assert.ok(scan.ipo.byYear['2026']?.some((r) => r.symbol === 'NEWIPO'));
});
