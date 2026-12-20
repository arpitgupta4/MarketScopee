import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeCashIntradayQuote,
  analyzeFiveMinuteCandles,
  computeSectorIntradayStrength,
  enrichCandidateWithFiveMinute,
  scanCashIntradayUniverse
} from '../src/cash-intraday.mjs';

const strongLevel = {
  previousClose: 500,
  previousHigh: 505,
  ema50: 475,
  avgTurnover20: 1_500_000_000, // ₹150 Cr
  medianTurnover: 1_400_000_000,
  avgVol20: 2_500_000,
  medianVolume: 2_400_000,
  avgDailyRangePct: 3.6,
  high252: 530
};

test('15m ORB Stage 1 qualifies ₹100+, ₹100Cr+, ≥2.8% ADR, uptrend, 0.5–4% gap-up above VWAP independently of Nifty', () => {
  const pass = analyzeCashIntradayQuote({
    symbol: 'ORBCO',
    displayName: 'ORB Leaders Ltd',
    instrumentKey: 'NSE_EQ|ORBCO',
    businessTheme: 'Defence',
    quote: {
      last_price: 516,
      prev_close_price: 500,
      average_price: 511,
      volume: 1_800_000,
      ohlc: { open: 508, high: 517, low: 507, close: 516 } // +1.6% gap > prevHigh 505
    },
    level: strongLevel,
    benchmarkChange: 0.4,
    marketAboveVwap: true,
    sectorStat: { strong: true, aboveVwapPct: 75 },
    newsInfo: { heading: 'Major defence export order win', publishedAt: Date.now() },
    sessionFraction: 0.25
  });

  assert.equal(pass.eligible, true);
  assert.equal(pass.strategyKey, 'ORB_15M');
  assert.equal(pass.metrics.gapPct, 1.6);
  assert.equal(pass.metrics.hasNews, true);
  assert.equal(pass.metrics.gapAbovePrevHigh, true);
  assert.equal(pass.score, 5);
  assert.equal(pass.tier, 'TRADE_READY');

  // Qualifies even when Nifty gain exceeds stock gain and Nifty is below VWAP
  const niftyIndependent = analyzeCashIntradayQuote({
    symbol: 'ORBCO2',
    displayName: 'ORB Independent Ltd',
    instrumentKey: 'NSE_EQ|ORBCO2',
    quote: {
      last_price: 516,
      prev_close_price: 500,
      average_price: 511,
      volume: 1_800_000,
      ohlc: { open: 508, high: 517, low: 507, close: 516 }
    },
    level: strongLevel,
    benchmarkChange: 4.5,
    marketAboveVwap: false,
    sessionFraction: 0.25
  });
  assert.equal(niftyIndependent.eligible, true);

  // Rejects illiquid (<₹100 Cr), low-price (<₹100), low-ADR, or gap > 4%
  const illiquid = analyzeCashIntradayQuote({
    symbol: 'SMALL',
    instrumentKey: 'NSE_EQ|SMALL',
    quote: { last_price: 516, prev_close_price: 500, average_price: 511, volume: 100_000, ohlc: { open: 508, high: 517, low: 507, close: 516 } },
    level: { ...strongLevel, avgTurnover20: 400_000_000, medianTurnover: 350_000_000 },
    benchmarkChange: 0.4
  });
  assert.equal(illiquid.eligible, false);

  const overGap = analyzeCashIntradayQuote({
    symbol: 'BIGGAP',
    instrumentKey: 'NSE_EQ|BIGGAP',
    quote: { last_price: 530, prev_close_price: 500, average_price: 525, volume: 1_500_000, ohlc: { open: 526, high: 531, low: 523, close: 530 } },
    level: strongLevel,
    benchmarkChange: 0.4
  });
  assert.equal(overGap.eligible, false);
});

test('15m ORB 5m analyzer triggers inside 09:30–10:45 window on >=2x vol with closer ORB Low / VWAP stop <= 1.5%', () => {
  // First three 5m bars (09:15..09:25): ORB High = 513, ORB Low = 507.5
  const bars = [
    { timestamp: '2026-12-18T09:15:00+05:30', open: 508, high: 512.5, low: 507.5, close: 511, volume: 80_000 },
    { timestamp: '2026-12-18T09:20:00+05:30', open: 511, high: 513, low: 509, close: 511.5, volume: 22_000 },
    { timestamp: '2026-12-18T09:25:00+05:30', open: 511.5, high: 512.8, low: 510, close: 512, volume: 20_000 },
    // 09:30 bar still coiled under ORH
    { timestamp: '2026-12-18T09:30:00+05:30', open: 512, high: 512.9, low: 510.5, close: 512.2, volume: 21_000 },
    // 09:35 breakout bar closes 515 > ORH 513 on 3x baseline volume (65k vs ~21k)
    { timestamp: '2026-12-18T09:35:00+05:30', open: 512.3, high: 515.4, low: 512, close: 515, volume: 65_000 },
    // Follow-through reaches +0.75% (>= 518.86) within 45 min
    { timestamp: '2026-12-18T09:40:00+05:30', open: 515, high: 520, low: 514.2, close: 519, volume: 40_000 }
  ];

  const five = analyzeFiveMinuteCandles(bars, { ltp: 519, vwap: 512.4 });
  assert.equal(five.available, true);
  assert.equal(five.orbHigh, 513);
  assert.equal(five.orbLow, 507.5);
  assert.equal(five.orbBreakoutTriggered, true);
  assert.equal(five.orbBreakoutTime, '09:35');
  assert.ok(five.orbBreakoutVolSpike >= 2.5);
  // Stop prefers closer VWAP (512.4) over ORB Low (507.5), keeping risk (~0.5%) <= 1.5%
  assert.equal(five.stop5m, 512.4);
  assert.equal(five.riskValid, true);
  assert.equal(five.target1, Number((515 * 1.02).toFixed(2)));
  assert.equal(five.target2, Number((515 * 1.035).toFixed(2)));
  assert.equal(five.timeStopStalled, false);
});

test('Stage 2 rejects breakouts after 10:45 IST and stops exceeding 1.5%', () => {
  const baseCandidate = {
    eligible: true,
    symbol: 'TESTCO',
    side: 'LONG',
    strategyKey: 'ORB_15M',
    strategy: '15m ORB Breakout',
    signal: '15m ORB Breakout',
    score: 4,
    rankScore: 100,
    disciplineChecks: [
      { key: 'news', pass: true, label: 'News catalyst' },
      { key: 'gapHold', pass: true, label: 'Gap > prev high' },
      { key: 'sector', pass: true, label: 'Strong sector' },
      { key: 'volume', pass: false, label: 'Heavy volume' },
      { key: 'high52w', pass: true, label: 'Near 52W high' }
    ],
    metrics: { ltp: 520, vwap: 505, gapPct: 1.5, vwapSpreadPct: 2.9, volumeRatio: 1.8 }
  };

  // Late breakout at 11:20 IST (only bars after 10:45 break ORB)
  const lateBars = [];
  for (let m = 0; m < 28; m += 1) {
    const mins = 9 * 60 + 15 + m * 5;
    const hh = String(Math.floor(mins / 60)).padStart(2, '0');
    const mm = String(mins % 60).padStart(2, '0');
    const isLateBreak = m === 25;
    lateBars.push({
      timestamp: `2026-12-18T${hh}:${mm}:00+05:30`,
      open: isLateBreak ? 512 : 509,
      high: isLateBreak ? 518 : 513,
      low: 507,
      close: isLateBreak ? 517 : 510,
      volume: isLateBreak ? 90_000 : 20_000
    });
  }
  const lateRejected = enrichCandidateWithFiveMinute(baseCandidate, lateBars);
  assert.equal(lateRejected.eligible, false);
  assert.ok(lateRejected.signal.includes('10:45'));

  // Wide stop (> 1.5%): ORB Low = 490 and VWAP = 495 vs entry 515 (>3.8% risk)
  const wideStopBars = [
    { timestamp: '2026-12-18T09:15:00+05:30', open: 492, high: 512, low: 490, close: 502, volume: 60_000 },
    { timestamp: '2026-12-18T09:20:00+05:30', open: 502, high: 511, low: 494, close: 505, volume: 20_000 },
    { timestamp: '2026-12-18T09:25:00+05:30', open: 505, high: 512, low: 496, close: 508, volume: 20_000 },
    { timestamp: '2026-12-18T09:35:00+05:30', open: 508, high: 516, low: 507, close: 515, volume: 80_000 }
  ];
  const wideRejected = enrichCandidateWithFiveMinute({ ...baseCandidate, metrics: { ...baseCandidate.metrics, ltp: 515, vwap: 495 } }, wideStopBars);
  assert.equal(wideRejected.eligible, false);
  assert.ok(wideRejected.signal.includes('1.5%'));
});

test('flags 45-min +0.75% time-stop stall and computes sector VWAP strength', () => {
  const stalledBars = [
    { timestamp: '2026-12-18T09:15:00+05:30', open: 508, high: 512, low: 507.5, close: 510, volume: 70_000 },
    { timestamp: '2026-12-18T09:20:00+05:30', open: 510, high: 513, low: 509, close: 511, volume: 20_000 },
    { timestamp: '2026-12-18T09:25:00+05:30', open: 511, high: 512.5, low: 510, close: 512, volume: 20_000 },
    { timestamp: '2026-12-18T09:35:00+05:30', open: 512, high: 515.2, low: 511.8, close: 515, volume: 65_000 },
    // Next 9 bars (45 mins) never reach +0.75% (518.86)
    ...Array.from({ length: 9 }, (_, i) => ({
      timestamp: `2026-12-18T${String(Math.floor((9 * 60 + 40 + i * 5) / 60)).padStart(2, '0')}:${String((9 * 60 + 40 + i * 5) % 60).padStart(2, '0')}:00+05:30`,
      open: 514.5, high: 516.5, low: 513.5, close: 515.2, volume: 18_000
    }))
  ];
  const five = analyzeFiveMinuteCandles(stalledBars, { ltp: 515.2, vwap: 513 });
  assert.equal(five.orbBreakoutTriggered, true);
  assert.equal(five.timeStopStalled, true);

  const sectorMap = computeSectorIntradayStrength(
    [
      { instrument_key: 'NSE_EQ|A', business_theme: 'Defence' },
      { instrument_key: 'NSE_EQ|B', business_theme: 'Defence' },
      { instrument_key: 'NSE_EQ|C', business_theme: 'Pharma' }
    ],
    new Map([
      ['NSE_EQ|A', { last_price: 205, average_price: 200, prev_close_price: 200 }],
      ['NSE_EQ|B', { last_price: 310, average_price: 302, prev_close_price: 300 }],
      ['NSE_EQ|C', { last_price: 190, average_price: 198, prev_close_price: 196 }]
    ])
  );
  assert.equal(sectorMap.get('Defence')?.strong, true);
  assert.equal(sectorMap.get('Pharma')?.strong, false);
});

test('scanCashIntradayUniverse prioritizes 4-5/5 setups across eligible gap-up leaders', () => {
  const universe = [];
  const quotesByKey = new Map();
  const levelsByKey = new Map();
  const newsByKey = new Map();
  const high252ByKey = new Map();

  for (let i = 0; i < 6; i += 1) {
    const sym = `ORB${i}`;
    const key = `NSE_EQ|${sym}`;
    universe.push({ symbol: sym, instrument_key: key, business_theme: 'Defence' });
    quotesByKey.set(key, {
      last_price: 518,
      prev_close_price: 500,
      average_price: 512,
      volume: i < 2 ? 1_500_000 : 700_000,
      ohlc: { open: 509, high: 519, low: 508, close: 518 }
    });
    levelsByKey.set(key, strongLevel);
    high252ByKey.set(key, 525);
    if (i < 2) newsByKey.set(key, { heading: 'Contract win', publishedAt: Date.now() });
  }

  const scan = scanCashIntradayUniverse({
    universe,
    quotesByKey,
    levelsByKey,
    newsByKey,
    high252ByKey,
    benchmarkChange: 0.3,
    marketAboveVwap: true,
    sessionFraction: 0.25,
    limit: 5
  });

  assert.equal(scan.evaluated, 6);
  assert.equal(scan.rows.length, 5);
  assert.equal(scan.rows[0].score, 5);
  assert.equal(scan.rows[0].tier, 'TRADE_READY');
  assert.equal(scan.tradeReadyCount, 2);
});
