const jsonCache = new Map();
const PIN_STORAGE_KEY = 'ms_demo_pins_v1';

async function loadJson(file) {
  if (jsonCache.has(file)) return jsonCache.get(file);
  const promise = fetch(`./demo/${file}`).then(async (res) => {
    if (!res.ok) throw new Error(`Demo snapshot file missing: ${file}`);
    return res.json();
  });
  jsonCache.set(file, promise);
  return promise;
}

function readDemoPins(defaultPins = []) {
  try {
    const raw = sessionStorage.getItem(PIN_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { /* ignore */ }
  return defaultPins;
}

function saveDemoPins(pins) {
  try { sessionStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(pins)); } catch { /* ignore */ }
}

function buildFallbackAnalysis(stock) {
  const sym = stock.symbol;
  const spot = Number(stock.lastPrice) || 1000;
  const isFno = stock.segment === 'FNO';
  return {
    instrument: {
      symbol: sym,
      displayName: stock.display_name ?? sym,
      sector: stock.sector,
      industry: stock.industry,
      basicIndustry: stock.basic_industry,
      businessTheme: stock.business_theme,
      businessSpecialization: stock.business_specialization,
      ownership: stock.ownership,
      instrumentKey: stock.instrument_key,
      exchange: 'NSE',
      segment: 'NSE_EQ'
    },
    allowlistSegment: stock.segment ?? 'CASH',
    isFno,
    expiry: null,
    fetchedAt: Date.now(),
    quoteError: null,
    historyError: null,
    history: { from: null, to: null, candleCount: 0, candles: [] },
    analysis: {
      action: 'WAIT',
      signalLabel: 'Classification & Snapshot View',
      confidence: 'Moderate',
      headline: `${sym} · Snapshot Classification`,
      explanation: `Full 260-session chart & indicator packs are bundled for active signal candidates in this static GitHub Pages demo. Run MarketScope locally for live Upstox OHLCV analysis on all 1,498 equities.`,
      quote: { lastPrice: stock.lastPrice, closePrice: stock.lastPrice },
      chartAnalysis: { available: false, summary: 'See active Cash/FnO/Strategy picks for precomputed charts.' },
      momentumAnalysis: null,
      levels: { support: null, resistance: null, entry: stock.lastPrice, stopLoss: null, target: null },
      factors: [
        { label: 'Sector / Industry', value: `${stock.sector ?? '—'} · ${stock.industry ?? '—'}`, tone: 'neutral' },
        { label: 'Business Theme', value: stock.business_theme || '—', tone: 'neutral' },
        { label: 'Specialization', value: stock.business_specialization || '—', tone: 'neutral' }
      ]
    },
    fundamentals: {
      symbol: sym,
      isin: String(stock.instrument_key ?? '').split('|').at(-1) || '—',
      statementType: 'consolidated',
      timePeriod: 'yearly',
      instrument: { symbol: sym, displayName: stock.display_name ?? sym, sector: stock.sector ?? '—' },
      profile: {
        data: {
          company_profile: `${stock.display_name ?? sym} (${stock.industry ?? stock.sector ?? 'NSE Equity'}). Demo mode displays bundled snapshot data.`,
          sector: stock.sector ?? '—',
          sector_market_cap_inr: { formatted: 'Demo Archive' }
        }
      },
      ratios: { data: [{ name: 'Segment', company_value: stock.segment ?? 'CASH', sector_value: stock.ownership ?? 'NSE' }] },
      income: { units_in: 'crore', data: { income_statement: [] } },
      balanceSheet: { units_in: 'crore', data: { history: [] } },
      cashFlow: { units_in: 'crore', data: { cash_flow: [] } },
      shareholdings: { data: [] },
      corporateActions: { data: [] },
      competitors: { data: [] }
    },
    options: null
  };
}

function filterStrategiesDemo(data, params) {
  const minTurnoverCr = Number(params.get('minTurnoverCr') ?? 10);
  const minCleanRaw = params.get('minCleanliness') ?? 'auto';
  const minClean = minCleanRaw === 'auto' ? 'auto' : Number(minCleanRaw);
  const minScore = Number(params.get('minQuantScore') ?? 65);
  const strict = params.get('strictEligibility') === '1' || params.get('strictEligibility') === 'true';

  const passes = (row) => {
    const score = Number(row.quantScore ?? row.rankScore ?? 0);
    if (score < minScore) return false;
    const ind = row.indicators ?? {};
    if (Number(ind.turnoverCr ?? 0) < minTurnoverCr) return false;
    if (strict && row.strictEligible === false) return false;
    const clean = Number(ind.cleanliness ?? 100);
    if (minClean === 'auto') {
      if (row.strategyCleanFloor != null && clean < row.strategyCleanFloor) return false;
    } else if (Number.isFinite(minClean) && clean < minClean) {
      return false;
    }
    return true;
  };

  const byStrategy = {};
  const counts = {};
  const bestBySymbol = new Map();
  for (const [key, list] of Object.entries(data.byStrategy ?? {})) {
    const kept = list.filter(passes);
    byStrategy[key] = kept;
    counts[key] = kept.length;
    for (const row of kept) {
      const prev = bestBySymbol.get(row.symbol);
      if (!prev || (row.quantScore ?? 0) > (prev.quantScore ?? 0)) bestBySymbol.set(row.symbol, row);
    }
  }
  const topAll = Array.from(bestBySymbol.values())
    .sort((a, b) => (b.quantScore ?? 0) - (a.quantScore ?? 0))
    .slice(0, 24);
  const totalHits = Object.values(counts).reduce((a, b) => a + b, 0);

  let ipo = data.ipo ?? null;
  if (ipo) {
    const passesIpo = (row) => {
      const score = Number(row.quantScore ?? row.rankScore ?? 0);
      if (score < minScore) return false;
      const ind = row.indicators ?? {};
      if (Number(ind.turnoverCr ?? 0) < minTurnoverCr) return false;
      const clean = Number(ind.cleanliness ?? 100);
      if (minClean === 'auto') {
        if (row.strategyKey !== 'IPO_DAY1_RANGE' && clean < 35) return false;
      } else if (Number.isFinite(minClean) && clean < minClean) {
        return false;
      }
      return true;
    };
    const ipoMatches = (ipo.matches ?? []).filter(passesIpo);
    const dedupe = (arr, limit = 100) => {
      const seen = new Set();
      const out = [];
      for (const r of arr) {
        if (seen.has(r.symbol)) continue;
        seen.add(r.symbol);
        out.push(r);
        if (out.length >= limit) break;
      }
      return out;
    };
    const byYear = {};
    const countsByYear = {};
    for (const yr of (ipo.years ?? [])) {
      const best = dedupe(ipoMatches.filter((m) => m.ipoYear === yr), 100);
      countsByYear[yr] = best.length;
      byYear[yr] = best;
    }
    const countsByStrategy = {};
    for (const c of (ipo.catalog ?? [])) {
      countsByStrategy[c.key] = ipoMatches.filter((m) => m.strategyKey === c.key).length;
    }
    const ipoTop = dedupe(ipoMatches, 100);
    ipo = {
      ...ipo,
      totalHits: ipoTop.length,
      day1RangeCount: countsByStrategy.IPO_DAY1_RANGE ?? 0,
      rawHits: ipoMatches.length,
      countsByYear,
      countsByStrategy,
      byYear,
      topAll: ipoTop,
      matches: ipoMatches
    };
  }

  return { ...data, byStrategy, counts, topAll, totalHits, ipo };
}

function filterHistoryDemo(raw, params) {
  const strategy = params.get('strategy') ?? 'cash';
  const perDay = Math.min(Math.max(Number(params.get('perDay') ?? 20), 5), 250);
  const expandParam = params.get('expandDates') ?? '';
  const expandedSet = new Set(expandParam.split(',').map((s) => s.trim()).filter(Boolean));

  const specific = !['all', 'cash', 'fno'].includes(strategy);
  const dayGroups = (raw.dayGroups ?? []).map((g) => {
    const allForGroup = specific ? (g.rows ?? []).filter((r) => r.strategy === strategy) : (g.rows ?? []);
    if (!allForGroup.length) return null;
    const expanded = expandedSet.has(g.sessionDate) || allForGroup.length <= perDay;
    const shown = expanded ? allForGroup : allForGroup.slice(0, perDay);
    return {
      ...g,
      totalSignals: allForGroup.length,
      shownCount: shown.length,
      expanded,
      hasMore: allForGroup.length > shown.length,
      rows: shown
    };
  }).filter(Boolean);

  return {
    ...raw,
    dayGroups,
    rows: dayGroups.flatMap((g) => g.rows),
    perDay
  };
}

export async function handleDemoRequest(path, options = {}) {
  const method = String(options?.method ?? 'GET').toUpperCase();
  const parsed = new URL(path, window.location.origin);
  const p = parsed.pathname;
  const params = parsed.searchParams;

  if (p === '/api/watchlist/pins') {
    const base = await loadJson('pins.json');
    const pins = readDemoPins(base.pins ?? []);
    if (method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      const sym = String(body.symbol ?? '').trim().toUpperCase();
      if (sym && !pins.includes(sym)) pins.push(sym);
      saveDemoPins(pins);
      return { pins, items: pins.map((symbol) => ({ symbol })) };
    }
    if (method === 'DELETE') {
      const sym = String(params.get('symbol') ?? '').trim().toUpperCase();
      const next = pins.filter((s) => s !== sym);
      saveDemoPins(next);
      return { pins: next, items: next.map((symbol) => ({ symbol })) };
    }
    return { pins, items: pins.map((symbol) => ({ symbol })) };
  }

  if (method !== 'GET') {
    throw new Error('Portfolio Demo mode is read-only. Clone & run locally on 127.0.0.1:8787 for live Upstox scans and settings edits.');
  }

  if (p === '/api/health') return loadJson('health.json');
  if (p === '/api/alerts') return { alerts: [], latestAlertAt: null };
  if (p === '/api/fno/feed-status') return { state: 'connected', mode: 'demo snapshot', subscribedInstrumentCount: 220 };
  if (p === '/api/fno/indexes') return loadJson('indexes.json');
  if (p === '/api/fno/quotes') return loadJson('quotes.json');
  if (p === '/api/overview/indexes') return loadJson('overview.json');
  if (p === '/api/watchlist') return loadJson('watchlist.json');
  if (p === '/api/cash/signals') return (await loadJson('cash-signals.json')).signals;
  if (p === '/api/cash/signals/status') return (await loadJson('cash-signals.json')).status;
  if (p === '/api/cash/intraday') return loadJson('intraday.json');
  if (p === '/api/cash/strategies') return filterStrategiesDemo(await loadJson('strategies.json'), params);

  if (p === '/api/signals') return (await loadJson('fno-signals.json')).signals;
  if (p === '/api/btst') return (await loadJson('fno-signals.json')).btst;
  if (p === '/api/signals/status') return (await loadJson('fno-signals.json')).status;

  if (p === '/api/signals/history') {
    const strat = params.get('strategy') ?? 'cash';
    const isFno = ['fno', 'FNO_COMBINED', 'FNO_BTST'].includes(strat);
    const data = await loadJson(isFno ? 'history-fno.json' : 'history-cash.json');
    return filterHistoryDemo(data, params);
  }

  if (p === '/api/data/breadth') return loadJson('breadth.json');
  if (p === '/api/data/fii-dii') {
    const d = await loadJson('fii-dii.json');
    return { from: d.from, series: d.series };
  }
  if (p === '/api/data/fii-dii/status') return (await loadJson('fii-dii.json')).status;

  if (p === '/api/cash/summary') return loadJson('cash-summary.json');
  if (p === '/api/settings/stock-fields') return loadJson('stock-fields.json');
  if (p === '/api/settings/cash-history') return { startDate: '2025-01-01', coverageCount: 1469 };
  if (p === '/api/settings/auto-scan') return (await loadJson('health.json')).autoScan;

  if (p === '/api/cash/search') {
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(params.get('limit') ?? 30), 1), 60);
    const universe = await loadJson('universe.json');
    const results = universe
      .filter((r) => !q || `${r.symbol} ${r.display_name} ${r.sector} ${r.industry} ${r.basic_industry} ${r.business_theme} ${r.business_specialization}`.toLowerCase().includes(q))
      .slice(0, limit);
    return { query: params.get('q') ?? '', results };
  }

  if (p === '/api/cash/symbols') {
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(params.get('limit') ?? 10), 1), 15);
    const universe = await loadJson('universe.json');
    return universe
      .filter((r) => !q || `${r.symbol} ${r.display_name}`.toLowerCase().includes(q))
      .slice(0, limit)
      .map((r) => ({ symbol: r.symbol, displayName: r.display_name, segment: r.segment }));
  }

  if (p === '/api/news') {
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(params.get('limit') ?? 100), 1), 250);
    const data = await loadJson('news.json');
    const articles = data.articles ?? [];
    return (!q ? articles : articles.filter((a) => `${a.symbol} ${a.displayName} ${a.heading} ${a.summary}`.toLowerCase().includes(q))).slice(0, limit);
  }
  if (p === '/api/news/status') return (await loadJson('news.json')).status;

  if (p === '/api/analysis') {
    const sym = String(params.get('symbol') ?? '').trim().toUpperCase();
    const pack = await loadJson('analysis-pack.json');
    if (pack[sym]) return pack[sym];
    const universe = await loadJson('universe.json');
    const found = universe.find((r) => r.symbol === sym);
    if (!found) throw new Error(`Symbol ${sym} not found in demo snapshot.`);
    return buildFallbackAnalysis(found);
  }

  if (p === '/api/cash/history') {
    const sym = String(params.get('symbol') ?? '').trim().toUpperCase();
    const pack = await loadJson('analysis-pack.json');
    if (pack[sym]) {
      return {
        symbol: sym,
        displayName: pack[sym].instrument.displayName,
        startDate: '2025-01-01',
        coverage: { earliestDate: pack[sym].history.from, latestDate: pack[sym].history.to, count: pack[sym].history.candleCount },
        candles: pack[sym].history.candles
      };
    }
    const universe = await loadJson('universe.json');
    const found = universe.find((r) => r.symbol === sym);
    return { symbol: sym, displayName: found?.display_name ?? sym, startDate: '2025-01-01', coverage: null, candles: [] };
  }

  if (p === '/api/fundamentals') {
    const sym = String(params.get('symbol') ?? '').trim().toUpperCase();
    const pack = await loadJson('analysis-pack.json');
    if (pack[sym]?.fundamentals) return pack[sym].fundamentals;
    const universe = await loadJson('universe.json');
    const found = universe.find((r) => r.symbol === sym);
    if (!found) throw new Error(`Symbol ${sym} not found in demo snapshot.`);
    return buildFallbackAnalysis(found).fundamentals;
  }

  if (p === '/api/fno/options/signal') {
    const sym = String(params.get('symbol') ?? 'NIFTY50').trim().toUpperCase();
    const opts = await loadJson('options-pack.json');
    return opts[sym] ?? opts.NIFTY50;
  }

  throw new Error(`Demo snapshot endpoint not implemented: ${p}`);
}
