const state = { stockQuotes: [], indexQuotes: [], quotes: [], selected: null, timer: null, signals: [], btst: [], signalStatus: null, signalLimit: 10, activeView: 'overview', overviewIndexes: null, exportStatus: null, watchlist: [], watchlistLoaded: false, watchChangeSort: null, watchSearchTimer: null, cashSummary: null, cashResults: [], cashQuery: '', cashSearchTimer: null, cashLoaded: false, cashTreeOpen: new Map(), cashSignals: [], cashSignalStatus: null, cashIntraday: { rows: [], meta: null, scanning: false }, intradayFilter: 'ALL', intradayMinRvol: 0, intradaySearch: '', intradayAutoRefresh: true, intradaySound: false, intradayView: 'cards', intradaySort: { col: 'rankScore', dir: 'desc' }, intradaySeenTop: new Set(), cashStrategies: null, strategyCategory: 'ALL', activeStrategyKey: 'ALL', ipoYearFilter: 'ALL', ipoPatternKey: 'ALL', strategiesMinTurnover: 10, strategiesMinClean: 'auto', strategiesMinScore: 65, strategiesStrict: 0, strategiesSearch: '', cashHistorySettings: null, cashHistoryStatus: null, cashHistoryBackfillRequested: false, cashChart: null, cashChartRequest: 0, analysis: null, analysisReq: 0, analysisSuggestions: [], analysisSearchTimer: null, stockFields: null, deleteSuggestions: [], deleteSearchTimer: null, fundamentals: null, fundamentalsReq: 0, fundamentalSuggestions: [], fundamentalSearchTimer: null, chainReq: 0, news: [], newsStatus: null, newsSearchTimer: null, fiiDii: [], fiiDiiStatus: null, fiiDiiStarted: false, breadth: null, breadthMode: 'industries', breadthSelectedGroup: null, breadthDragging: false, backtest: null, backtestMode: 'cash', backtestReq: 0, signalHistory: null, historyReq: 0, historyExpandedDates: new Set(), historyShowAllDays: false, autoScan: null, pins: [], pinnedItems: [], pinnedOnly: false, alerts: [], lastSeenAlertAt: 0, serviceStopped: false };
const renderSignatures = new Map();
function changedRender(key, signature) {
  const prev = renderSignatures.get(key);
  if (prev === signature) return false;
  renderSignatures.set(key, signature);
  return true;
}
const SECTION_CACHE_PREFIX = 'ms_sc_v2:';
const SECTION_MEMORY_CACHE = new Map();
const SECTION_INFLIGHT = new Map();
const MAX_SECTION_CACHE = 160;
const SESSION_CACHE_MAX_AGE = 1_800_000;
function readSectionCache(key) {
  const mem = SECTION_MEMORY_CACHE.get(key);
  if (mem) {
    SECTION_MEMORY_CACHE.delete(key);
    SECTION_MEMORY_CACHE.set(key, mem);
    return mem;
  }
  try {
    const raw = sessionStorage.getItem(`${SECTION_CACHE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > SESSION_CACHE_MAX_AGE) {
      sessionStorage.removeItem(`${SECTION_CACHE_PREFIX}${key}`);
      return null;
    }
    SECTION_MEMORY_CACHE.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}
function writeSectionCache(key, value, persist = false) {
  const entry = { value, savedAt: Date.now() };
  SECTION_MEMORY_CACHE.delete(key);
  SECTION_MEMORY_CACHE.set(key, entry);
  while (SECTION_MEMORY_CACHE.size > MAX_SECTION_CACHE) {
    const oldest = SECTION_MEMORY_CACHE.keys().next().value;
    if (oldest === undefined) break;
    SECTION_MEMORY_CACHE.delete(oldest);
  }
  if (persist) {
    try {
      sessionStorage.setItem(`${SECTION_CACHE_PREFIX}${key}`, JSON.stringify(entry));
    } catch { /* ignore storage quota limits */ }
  }
  return value;
}
function invalidateClientCache(...prefixes) {
  const list = prefixes.filter(Boolean);
  if (!list.length) return;
  for (const key of SECTION_MEMORY_CACHE.keys()) {
    if (list.some((prefix) => key.includes(prefix))) SECTION_MEMORY_CACHE.delete(key);
  }
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const storageKey = sessionStorage.key(i);
      if (storageKey?.startsWith(SECTION_CACHE_PREFIX) && list.some((prefix) => storageKey.includes(prefix))) {
        sessionStorage.removeItem(storageKey);
      }
    }
  } catch { /* ignore storage access issues */ }
}
function invalidateClientCacheForMutation(path) {
  const route = String(path ?? '').replace(/^\/api\//, '');
  if (route.startsWith('market/refresh') || route.startsWith('watchlist/refresh') || route.startsWith('fno/refresh') || route.startsWith('settings/stocks') || route.startsWith('cash/history/backfill')) {
    invalidateClientCache('/api/');
    return;
  }
  if (route.startsWith('signals/scan')) invalidateClientCache('signals?', 'btst?', 'watchlist');
  else if (route.startsWith('cash/signals/scan')) invalidateClientCache('cash/signals', 'cash/strategies', 'signals/history', 'data/breadth', 'watchlist');
  else if (route.startsWith('cash/intraday/scan')) invalidateClientCache('cash/intraday');
  else if (route.startsWith('cash/strategies/scan')) invalidateClientCache('cash/strategies');
  else if (route.startsWith('signals/history') || route.startsWith('signals/backtest')) invalidateClientCache('signals/history');
  else if (route.startsWith('news/scan')) invalidateClientCache('news?');
  else if (route.startsWith('data/fii-dii/sync')) invalidateClientCache('data/fii-dii', 'data/breadth');
  else if (route.startsWith('watchlist/pins')) invalidateClientCache('watchlist');
  else if (route.startsWith('settings/')) invalidateClientCache('settings/');
}
function fetchAndCachePath(path, { persist = false } = {}) {
  if (SECTION_INFLIGHT.has(path)) return SECTION_INFLIGHT.get(path);
  const promise = api(path)
    .then((data) => writeSectionCache(path, data, persist))
    .finally(() => { SECTION_INFLIGHT.delete(path); });
  SECTION_INFLIGHT.set(path, promise);
  return promise;
}
async function cachedApi(path, { ttlMs = 10_000, staleMs = 600_000, persist = false, force = false, onUpdate = null } = {}) {
  if (!force) {
    const cached = readSectionCache(path);
    if (cached) {
      const age = Date.now() - cached.savedAt;
      if (age < ttlMs) return cached.value;
      if (age < staleMs) {
        if (typeof onUpdate === 'function') {
          fetchAndCachePath(path, { persist })
            .then((fresh) => { onUpdate(fresh); })
            .catch(() => {});
        }
        return cached.value;
      }
    }
  }
  return fetchAndCachePath(path, { persist });
}
const $ = (selector) => document.querySelector(selector);
const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const viewNames = { overview: 'Overview', watchlist: 'Watchlist', analysis: 'Analysis', signals: 'FnO Signals', options: 'Option intelligence', 'cash-signals': 'Cash signals', intraday: 'Intraday Cash', strategies: 'Strategies', backtest: 'Hit-Rate & Log', cash: 'Cash equities', fundamentals: 'Fundamentals', news: 'News', data: 'Data', industry: 'Industry', settings: 'Settings' };

const IS_DEMO_MODE = window.location.hostname.endsWith('.github.io') || new URLSearchParams(window.location.search).get('demo') === '1';
let demoAdapterPromise = null;
function toast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(state.timer); state.timer = setTimeout(() => el.classList.remove('show'), 3200); }
async function api(path, options) {
  const method = String(options?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') invalidateClientCacheForMutation(path);
  if (IS_DEMO_MODE) {
    demoAdapterPromise ??= import('./demo.js');
    const { handleDemoRequest } = await demoAdapterPromise;
    return handleDemoRequest(path, options);
  }
  return fetch(path, options).then(async (response) => { const body = await response.json(); if (!response.ok || body.status === 'error') throw new Error(body.errors?.[0]?.message ?? 'Request failed.'); return body.data; });
}
function isPrice(value) { return Number.isFinite(value); }
function price(value) { return isPrice(value) ? currency.format(value) : '—'; }
function changeOf(quote) { const value = isPrice(quote.lastPrice) && isPrice(quote.closePrice) && quote.closePrice !== 0 ? ((quote.lastPrice - quote.closePrice) / quote.closePrice) * 100 : null; return Number.isFinite(value) ? value : null; }
function formatTime(value) { return value ? new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value)) : '—'; }
function formatDate(value) { return value ? new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00.000Z`)) : '—'; }
function validView(value) { return Object.hasOwn(viewNames, value) ? value : 'overview'; }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]); }
function oiChangeOf(marketData) { const current = Number(marketData?.oi); const previous = Number(marketData?.previous_oi ?? marketData?.prev_oi); return Number.isFinite(current) && Number.isFinite(previous) ? current - previous : null; }
function renderOiChange(marketData) { const change = oiChangeOf(marketData); if (change == null) return '<span class="oi-change neutral" title="Previous OI is unavailable">—</span>'; const tone = change > 0 ? 'positive' : change < 0 ? 'negative' : 'neutral'; const sign = change > 0 ? '+' : change < 0 ? '−' : ''; return `<span class="oi-change ${tone}" title="Current open interest minus previous open interest">${sign}${number.format(Math.abs(change))}</span>`; }
function formatCompactOi(value) { const num = Number(value); if (!Number.isFinite(num)) return '—'; const sign = num > 0 ? '+' : num < 0 ? '−' : ''; const abs = Math.abs(num); if (abs >= 1e7) return `${sign}${(abs / 1e7).toFixed(2)}Cr`; if (abs >= 1e5) return `${sign}${(abs / 1e5).toFixed(2)}L`; if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`; return `${sign}${number.format(abs)}`; }
function formatExpectedRange(analysis) { const lo = analysis?.levels?.expectedLower; const hi = analysis?.levels?.expectedUpper; const pct = analysis?.metrics?.impliedMovePercent; if (lo != null && hi != null) return `${number.format(lo)} – ${number.format(hi)}${pct == null ? '' : ` (±${number.format(pct)}%)`}`; return pct == null ? '—' : `±${number.format(pct)}%`; }
function renderOptionChainHeaders() { document.querySelectorAll('.option-table-wrap thead').forEach((thead) => { thead.innerHTML = '<tr><th colspan="5" class="call-head">CALLS</th><th class="strike-head">STRIKE</th><th colspan="5" class="put-head">PUTS</th></tr><tr><th title="Change in open interest">CHG OI</th><th>OI</th><th>IV</th><th>LTP</th><th>Δ</th><th></th><th>Δ</th><th>LTP</th><th>IV</th><th>OI</th><th title="Change in open interest">CHG OI</th></tr>'; }); document.querySelectorAll('.option-table-wrap .empty-row td').forEach((td) => td.setAttribute('colspan', '11')); }
function renderOptionRow(row, atm) { const call = row.call_options ?? {}; const put = row.put_options ?? {}; const c = call.market_data ?? {}; const p = put.market_data ?? {}; const cg = call.option_greeks ?? {}; const pg = put.option_greeks ?? {}; return `<tr class="${row.strike_price === atm?.strike_price ? 'atm' : ''}"><td>${renderOiChange(c)}</td><td>${number.format(c.oi ?? 0)}</td><td>${number.format(cg.iv ?? 0)}</td><td>${price(c.ltp)}</td><td>${number.format(cg.delta ?? 0)}</td><th>${number.format(row.strike_price)}</th><td>${number.format(pg.delta ?? 0)}</td><td>${price(p.ltp)}</td><td>${number.format(pg.iv ?? 0)}</td><td>${number.format(p.oi ?? 0)}</td><td>${renderOiChange(p)}</td></tr>`; }

function openView(view, { updateHash = true } = {}) {
  const raw = String(view ?? '');
  let nextView;
  if (raw === 'industry' || raw.startsWith('industry/')) {
    nextView = 'industry';
    if (raw.startsWith('industry/')) {
      const slug = raw.slice('industry/'.length);
      try { state.breadthSelectedGroup = decodeURIComponent(slug); } catch { state.breadthSelectedGroup = slug; }
    }
  } else {
    nextView = validView(raw);
  }
  state.activeView = nextView;
  document.querySelectorAll('[data-view-page]').forEach((page) => { const active = page.dataset.viewPage === nextView; page.hidden = !active; page.classList.toggle('active', active); });
  document.querySelectorAll('[data-view]').forEach((link) => {
    const active = link.dataset.view === nextView || (nextView === 'industry' && link.dataset.view === 'data');
    link.classList.toggle('active', active);
    active ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current');
  });
  $('#workspace-label').textContent = nextView === 'industry' && state.breadthSelectedGroup ? state.breadthSelectedGroup : viewNames[nextView];
  $('#market-region').textContent = nextView === 'analysis' && state.analysis ? (state.analysis.isFno ? 'INDIA / F&O' : 'INDIA / CASH') : ['cash', 'cash-signals', 'intraday', 'strategies', 'fundamentals', 'news', 'data', 'industry'].includes(nextView) ? 'INDIA / CASH' : 'INDIA / F&O';
  const targetHash = nextView === 'industry' && state.breadthSelectedGroup
    ? `#industry/${encodeURIComponent(state.breadthSelectedGroup)}`
    : `#${nextView}`;
  if (updateHash && location.hash !== targetHash) history.pushState(null, '', targetHash);
  const scrollHost = $('#workspace-scroll');
  if (scrollHost) scrollHost.scrollTop = 0;
  if (['cash', 'cash-signals', 'intraday', 'strategies', 'fundamentals', 'analysis', 'industry'].includes(nextView) && !state.cashLoaded) loadCashSummary();
  if (nextView === 'cash-signals') loadCashSignals();
  if (nextView === 'intraday') loadCashIntraday({ autoScanIfEmpty: true });
  if (nextView === 'strategies') loadCashStrategies();
  if (nextView === 'backtest') loadBacktestView();
  if (nextView === 'news') loadNews();
  if (nextView === 'data') { loadFiiDii(); loadBreadthHeatmap(); }
  if (nextView === 'industry') loadIndustryView();
  if (nextView === 'settings') { loadCashHistorySettings(); loadAutoScanSettings(); loadStockFields(); }
  if (nextView === 'watchlist') loadWatchlist();
  renderExportStatus(state.exportStatus);
}

function setFeed(feed, counts) {
  const connected = feed?.state === 'connected'; const dotClass = connected ? 'online' : 'neutral';
  document.querySelectorAll('.status-dot').forEach((dot) => dot.className = `status-dot ${dotClass}`);
  $('#feed-state').textContent = connected ? 'Live · connected' : feed?.state ?? 'Unavailable';
  $('#feed-detail').textContent = connected ? `${counts?.find((row) => row.segment === 'FNO')?.mapped ?? 0} stocks + 3 pinned indexes · ${feed.mode.toUpperCase()}` : (feed?.lastError || 'Start the local collector to receive updates.');
  $('#rail-feed').querySelector('strong').textContent = connected ? 'Live F&O feed' : 'Feed unavailable';
  $('#rail-feed').querySelector('small').textContent = connected ? `${feed.subscribedInstrumentCount} subscribed` : 'Local data service';
  $('#stat-instruments').textContent = counts?.find((row) => row.segment === 'FNO')?.mapped ?? '—';
  $('#stat-mode').textContent = feed?.mode?.toUpperCase() ?? '—';
}

function isPinned(symbol) {
  return state.pins.includes(String(symbol ?? '').toUpperCase());
}
function pinButtonHtml(symbol, extraClass = '') {
  const active = isPinned(symbol);
  return `<span role="button" tabindex="0" class="pin-toggle ${active ? 'active' : ''} ${extraClass}" data-pin-symbol="${escapeHtml(symbol)}" aria-pressed="${active}" title="${active ? `Unpin ${escapeHtml(symbol)}` : `Star ${escapeHtml(symbol)} into Focus List`}">${active ? '★' : '☆'}</span>`;
}
function refreshPinButtons() {
  document.querySelectorAll('[data-pin-symbol]').forEach((btn) => {
    const active = isPinned(btn.dataset.pinSymbol);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    if (btn.id === 'analysis-pin-btn') {
      btn.textContent = active ? '★ Pinned' : '☆ Pin stock';
    } else {
      btn.textContent = active ? '★' : '☆';
    }
  });
}
function renderPinnedFocus() {
  const count = $('#watch-pinned-count');
  if (count) count.textContent = String((state.pins ?? []).length);
}
async function loadPinnedWatchlist() {
  try {
    const data = await api('/api/watchlist/pins');
    state.pins = data.pins ?? [];
    state.pinnedItems = data.items ?? [];
    renderPinnedFocus();
    refreshPinButtons();
    if (state.watchlistLoaded) renderWatchlist();
  } catch { /* Non-fatal if pins unavailable */ }
}
async function togglePin(symbol) {
  const normalized = String(symbol ?? '').trim().toUpperCase();
  if (!normalized) return;
  try {
    const currentlyPinned = isPinned(normalized);
    const data = currentlyPinned
      ? await api(`/api/watchlist/pins?symbol=${encodeURIComponent(normalized)}`, { method: 'DELETE' })
      : await api('/api/watchlist/pins', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: normalized }) });
    state.pins = data.pins ?? [];
    state.pinnedItems = data.items ?? [];
    renderPinnedFocus();
    refreshPinButtons();
    if (state.watchlistLoaded) renderWatchlist();
    toast(currentlyPinned ? `Removed ${normalized} from Focus List` : `Pinned ${normalized} to Focus List`);
  } catch (error) {
    toast(error.message);
  }
}
function renderAlerts() {
  const countEl = $('#alerts-count');
  const btn = $('#alerts-button');
  const listEl = $('#alerts-list');
  if (countEl) countEl.textContent = String(state.alerts.length);
  if (btn) btn.classList.toggle('has-alerts', state.alerts.length > 0);
  if (!listEl) return;
  listEl.innerHTML = state.alerts.length ? state.alerts.map((item) => `
    <button type="button" class="alert-item" data-analyze-symbol="${escapeHtml(item.symbol)}">
      <div class="alert-item-top"><strong>${item.isPinned ? '★ ' : ''}${escapeHtml(item.symbol)} · ${escapeHtml(item.kind)}</strong><b>${escapeHtml(item.signal)}</b></div>
      <div class="alert-item-meta"><span>${escapeHtml(item.detail || item.score || '')}</span><span>${formatTime(item.createdAt)}</span></div>
    </button>
  `).join('') : '<p class="alerts-empty">No new auto-scan alerts yet. Pinned stocks &amp; 5/5 setups appear here when scans complete.</p>';
}
async function loadAlerts({ notify = false } = {}) {
  try {
    const prevTop = state.lastSeenAlertAt;
    const data = await api('/api/alerts');
    state.alerts = data.alerts ?? [];
    const newest = data.latestAlertAt ?? 0;
    if (notify && prevTop > 0 && newest > prevTop) {
      const fresh = state.alerts.filter((item) => item.createdAt > prevTop);
      if (fresh.length) {
        const first = fresh[0];
        toast(`Live alert: ${first.symbol} · ${first.signal}`);
        if (state.autoScan?.browserAlerts && typeof Notification === 'function' && Notification.permission === 'granted') {
          new Notification(`MarketScope · ${first.symbol}`, { body: `${first.kind}: ${first.signal} (${first.detail || first.score})` });
        }
      }
    }
    if (newest > state.lastSeenAlertAt) state.lastSeenAlertAt = newest;
    renderAlerts();
  } catch { /* Ignore background alert polling error */ }
}
function openCashResearchWith(query) {
  if (!query) return;
  openView('cash');
  const input = $('#cash-search');
  if (input) input.value = query;
  searchCash(query);
}
function watchSignalBadges(row) {
  const chips = [];
  if (row.cashSignal === 'Momentum now') chips.push(`<span class="sig-chip up">BTST ${row.cashScore ?? 5}/5</span>`);
  else if (row.cashSignal === 'Momentum building') chips.push(`<span class="sig-chip build">Swing ${row.cashScore ?? 4}/5</span>`);
  if (row.fnoSignal && row.fnoSignal !== 'Mixed / neutral setup' && row.fnoConfidence !== 'Low') {
    chips.push(`<span class="sig-chip ${row.fnoSignal.startsWith('Bearish') ? 'down' : 'up'}">${escapeHtml(row.fnoSignal.replace(' setup', ''))}</span>`);
  }
  if (row.btstSignal) {
    chips.push(`<span class="sig-chip ${row.btstSignal.startsWith('CALL') ? 'up' : 'down'}">${escapeHtml(row.btstSignal)}</span>`);
  }
  return chips.length ? `<div class="watch-sigs">${chips.join('')}</div>` : '<span class="sig-muted">—</span>';
}
function watchRow(row) {
  const change = changeOf(row); const up = change == null || change >= 0;
  const theme = row.businessTheme || 'Unclassified theme';
  const specialization = row.businessSpecialization || row.displayName || 'Unclassified business';
  const pinned = isPinned(row.symbol);
  return `<tr class="watch-tr ${pinned ? 'is-pinned' : ''}" data-analyze-symbol="${escapeHtml(row.symbol)}" title="Analyze ${escapeHtml(row.symbol)}"><td class="col-pin">${pinButtonHtml(row.symbol)}</td><td><div class="col-sym"><strong>${escapeHtml(row.symbol)}</strong><small class="seg-tag ${row.segment === 'FNO' ? 'fno' : ''}">${escapeHtml(row.segment)}</small></div></td><td class="col-theme" title="${escapeHtml(theme)}">${escapeHtml(theme)}</td><td class="col-spec" title="${escapeHtml(specialization)}">${escapeHtml(specialization)}</td><td class="col-sig">${watchSignalBadges(row)}</td><td class="num col-ltp">${price(row.lastPrice)}</td><td class="num col-chg ${up ? 'up' : 'down'}">${change == null ? '—' : `${up ? '+' : ''}${change.toFixed(2)}%`}</td></tr>`;
}
function renderWatchlist() {
  renderPinnedFocus();
  const query = $('#symbol-search').value.trim().toLowerCase();
  let rows = state.watchlist.filter((row) => `${row.symbol} ${row.displayName ?? ''} ${row.businessTheme ?? ''} ${row.businessSpecialization ?? ''}`.toLowerCase().includes(query));
  if (state.pinnedOnly) rows = rows.filter((row) => isPinned(row.symbol));
  if (state.watchChangeSort) rows = rows.slice().sort((left, right) => {
    const leftChange = changeOf(left); const rightChange = changeOf(right);
    if (leftChange == null) return 1; if (rightChange == null) return -1;
    return state.watchChangeSort === 'desc' ? rightChange - leftChange : leftChange - rightChange;
  });
  $('#watch-count').textContent = `${number.format(state.watchlist.length)} STOCKS`;
  $('#watch-visible').textContent = state.pinnedOnly
    ? `${number.format(rows.length)} pinned shown`
    : `${number.format(rows.length)} of ${number.format(state.watchlist.length)} shown`;
  $('#watch-rows').innerHTML = rows.map(watchRow).join('') || `<tr><td colspan="7" class="watch-empty-cell">${state.pinnedOnly ? 'No pinned stocks match your filter. Click ☆ on any stock to star it.' : 'No matching classified stocks.'}</td></tr>`;
  const sort = $('#sort-watch-change'); sort.classList.toggle('active', Boolean(state.watchChangeSort)); sort.querySelector('i').textContent = state.watchChangeSort === 'asc' ? '↑' : state.watchChangeSort === 'desc' ? '↓' : '↕';
}
async function loadWatchlist({ force = false } = {}) {
  const apply = (rows) => {
    const sig = JSON.stringify([rows?.length ?? 0, rows?.[0]?.symbol, rows?.[0]?.lastPrice, rows?.[0]?.receivedAt, rows?.[1]?.lastPrice, state.pins.length]);
    state.watchlist = rows ?? [];
    state.watchlistLoaded = true;
    if (changedRender('watchlistRows', sig)) renderWatchlist();
  };
  try {
    const rows = await cachedApi('/api/watchlist', { ttlMs: 8_000, persist: true, force, onUpdate: apply });
    apply(rows);
  } catch (error) {
    if (state.activeView === 'watchlist') toast(`Watchlist unavailable: ${error.message}`);
  }
}
async function refreshWatchlist() {
  const button = $('#refresh-watchlist'); button.disabled = true; button.textContent = 'Refreshing…';
  try { const result = await api('/api/watchlist/refresh', { method: 'POST' }); await loadWatchlist(); toast(`${number.format(result.cash.received)} Cash and ${number.format(result.fno.received)} FnO quotes refreshed. Missing daily sessions are syncing.`); } catch (error) { toast(error.message); } finally { button.disabled = false; button.textContent = 'Refresh LTP'; }
}

function overviewTimestamp(value) {
  return value
    ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
    : '—';
}
function overviewShortTime(value) {
  return value
    ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
    : '—';
}
function overviewChartGeometry(candles, s1Strike, r1Strike) {
  const width = 760; const height = 276; const pad = { top: 18, right: 20, bottom: 28, left: 16 };
  const values = candles.map((item) => Number(item.close));
  let low = Math.min(...values);
  let high = Math.max(...values);
  const priceSpan = Math.max(high - low, Math.abs(high) * 0.002, 1);
  if (Number.isFinite(s1Strike) && s1Strike >= low - priceSpan * 0.6 && s1Strike <= high + priceSpan * 0.6) low = Math.min(low, s1Strike);
  if (Number.isFinite(r1Strike) && r1Strike >= low - priceSpan * 0.6 && r1Strike <= high + priceSpan * 0.6) high = Math.max(high, r1Strike);
  const span = Math.max(high - low, Math.abs(high) * 0.002, 1);
  const x = (index) => pad.left + (index / Math.max(candles.length - 1, 1)) * (width - pad.left - pad.right);
  const y = (value) => height - pad.bottom - ((value - low) / span) * (height - pad.top - pad.bottom);
  const points = candles.map((candle, index) => `${x(index).toFixed(2)},${y(Number(candle.close)).toFixed(2)}`).join(' ');
  return { width, height, pad, low, high, x, y, points };
}
function bindOverviewCharts(items) {
  items.forEach((item) => {
    const candles = item.candles ?? [];
    if (candles.length < 2) return;
    const surface = document.querySelector(`[data-overview-chart="${item.instrument.symbol}"]`);
    if (!surface) return;
    const svg = surface.querySelector('svg');
    const guide = surface.querySelector('.overview-chart-guide');
    const marker = surface.querySelector('.overview-chart-marker');
    const tooltip = surface.querySelector('.overview-chart-tooltip');
    const s1 = item.supports?.[0]?.strike ?? null;
    const r1 = item.resistances?.[0]?.strike ?? null;
    const geometry = overviewChartGeometry(candles, s1, r1);
    let lastIdx = -1;
    let rafId = 0;
    let lastClientX = 0;
    const drawPoint = () => {
      rafId = 0;
      const rect = svg.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (lastClientX - rect.left) / Math.max(rect.width, 1)));
      const idx = Math.max(0, Math.min(candles.length - 1, Math.round(ratio * (candles.length - 1))));
      tooltip.style.left = `${Math.max(10, Math.min(90, ratio * 100))}%`;
      if (idx === lastIdx) return;
      lastIdx = idx;
      const candle = candles[idx];
      const cx = geometry.x(idx);
      const cy = geometry.y(Number(candle.close));
      guide.setAttribute('x1', cx); guide.setAttribute('x2', cx);
      marker.setAttribute('cx', cx); marker.setAttribute('cy', cy);
      guide.classList.add('visible'); marker.classList.add('visible');
      tooltip.innerHTML = `<strong>${number.format(Number(candle.close))}</strong><span>${overviewTimestamp(candle.timestamp)} IST</span>`;
      tooltip.classList.add('visible');
    };
    surface.addEventListener('pointermove', (event) => {
      lastClientX = event.clientX;
      if (!rafId) rafId = requestAnimationFrame(drawPoint);
    });
    surface.addEventListener('pointerleave', () => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      lastIdx = -1;
      guide.classList.remove('visible');
      marker.classList.remove('visible');
      tooltip.classList.remove('visible');
    });
  });
}
function renderSrCard(level, kind) {
  if (!level) {
    return `<article class="overview-sr-card ${kind}"><header><span>${kind === 'support' ? 'SUPPORT' : 'RESISTANCE'}</span><b>—</b></header><strong>—</strong><small>OI unavailable</small></article>`;
  }
  const dist = level.distancePct == null ? '—' : `${level.distancePct >= 0 ? '+' : ''}${level.distancePct.toFixed(2)}%`;
  return `<article class="overview-sr-card ${kind}"><header><span>${kind === 'support' ? 'SUPPORT' : 'RESISTANCE'}</span><b>${escapeHtml(level.rank)}</b></header><strong>${number.format(level.strike)}</strong><small>OI ${number.format(level.oi)} · ${dist}</small></article>`;
}
function renderOverviewVixRange(vix, niftyItem = null) {
  const panel = $('#overview-vix-range');
  if (!panel) return;
  panel.hidden = false;
  const vixVal = Number(vix?.vix);
  const niftySpot = Number(vix?.niftyPrice ?? niftyItem?.quote?.lastPrice);
  const opt = niftyItem?.optionMetrics ?? null;
  const hasVix = Number.isFinite(vixVal) && vixVal > 0;
  const hasNifty = Number.isFinite(niftySpot) && niftySpot > 0;

  const weeklyPct = vix?.weeklyMovePct ?? (hasVix ? Number((vixVal / Math.sqrt(52)).toFixed(2)) : null);
  const weeklyPts = vix?.weeklyMovePoints ?? (hasVix && hasNifty ? Number(((niftySpot * (vixVal / Math.sqrt(52))) / 100).toFixed(2)) : null);
  const lower = vix?.lower ?? (weeklyPts != null && hasNifty ? Number((niftySpot - weeklyPts).toFixed(2)) : null);
  const upper = vix?.upper ?? (weeklyPts != null && hasNifty ? Number((niftySpot + weeklyPts).toFixed(2)) : null);

  const dailyPct = vix?.dailyMovePct ?? (hasVix ? Number((vixVal / Math.sqrt(252)).toFixed(2)) : null);
  const dailyPts = vix?.dailyMovePoints ?? (hasVix && hasNifty ? Number(((niftySpot * (vixVal / Math.sqrt(252))) / 100).toFixed(2)) : null);
  const dailyLower = vix?.dailyLower ?? (dailyPts != null && hasNifty ? Number((niftySpot - dailyPts).toFixed(2)) : null);
  const dailyUpper = vix?.dailyUpper ?? (dailyPts != null && hasNifty ? Number((niftySpot + dailyPts).toFixed(2)) : null);

  const straddle = Number(vix?.straddle ?? opt?.impliedMove);
  const hasStraddle = Number.isFinite(straddle) && straddle > 0;
  const straddle1Pts = vix?.straddle1SigmaPoints ?? (hasStraddle ? Number((0.85 * straddle).toFixed(2)) : null);
  const straddle1Pct = vix?.straddle1SigmaPct ?? (straddle1Pts != null && hasNifty ? Number(((straddle1Pts / niftySpot) * 100).toFixed(2)) : null);
  const straddleLower = vix?.straddleLower ?? (straddle1Pts != null && hasNifty ? Number((niftySpot - straddle1Pts).toFixed(2)) : null);
  const straddleUpper = vix?.straddleUpper ?? (straddle1Pts != null && hasNifty ? Number((niftySpot + straddle1Pts).toFixed(2)) : null);

  const skewLower = vix?.skewLower ?? null;
  const skewUpper = vix?.skewUpper ?? null;
  const dte = vix?.tradingDaysToExpiry;
  const chg = Number(vix?.vixChangePct);
  const chgHtml = Number.isFinite(chg)
    ? `<small class="${chg >= 0 ? 'down' : 'up'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% today · Spot ${hasNifty ? number.format(niftySpot) : '—'}</small>`
    : `<small>${vix == null ? 'Restart backend for VIX' : (hasNifty ? `Nifty ${number.format(niftySpot)}` : 'Annualized volatility')}</small>`;
  const fmtBand = (lo, hi) => (lo != null && hi != null ? `${number.format(lo)} – ${number.format(hi)}` : '—');
  const vixChartUrl = `https://tv.upstox.com/trading-terminal/charts/${encodeURIComponent('NSE_INDEX|India VIX')}?isFromPW3=true`;
  const pillText = straddle1Pct != null
    ? `Expiry 1σ ±${straddle1Pct}%`
    : (weeklyPct != null ? `Weekly 1σ ±${weeklyPct}%` : 'Restart backend for VIX');

  panel.innerHTML = `
    <div class="overview-vix-head">
      <div>
        <p class="kicker">INDIA VIX &amp; OPTION STRADDLE · NIFTY 50 EXPECTED RANGES (1σ)</p>
      </div>
      <div class="overview-vix-actions">
        <span class="count-pill">${escapeHtml(pillText)}</span>
        <a class="card-action-link chart" href="${escapeHtml(vixChartUrl)}" target="_blank" rel="noopener noreferrer" title="Open India VIX chart on Upstox">India VIX Chart</a>
      </div>
    </div>
    <div class="overview-vix-grid">
      <article class="overview-vix-card">
        <span>INDIA VIX</span>
        <strong>${hasVix ? number.format(vixVal) : '—'}</strong>
        ${chgHtml}
      </article>
      <article class="overview-vix-card">
        <span>TODAY 1D (VIX/√252)</span>
        <strong>${fmtBand(dailyLower, dailyUpper)}</strong>
        <small>${dailyPct == null ? 'Awaiting live VIX' : `±${dailyPct}% · ±${number.format(dailyPts)} pts`}</small>
      </article>
      <article class="overview-vix-card lower">
        <span>EXPIRY 0.85× STRADDLE</span>
        <strong class="up">${fmtBand(straddleLower, straddleUpper)}</strong>
        <small>${straddle1Pct == null ? 'Awaiting option chain' : `±${straddle1Pct}% · 0.85× ₹${number.format(straddle)}`}</small>
      </article>
      <article class="overview-vix-card">
        <span>SKEW IV (${dte == null ? 'DTE' : `${dte}D`})</span>
        <strong>${fmtBand(skewLower, skewUpper)}</strong>
        <small>${vix?.skewDownPct != null && vix?.skewUpPct != null ? `Put −${vix.skewDownPct}% · Call +${vix.skewUpPct}%` : 'Put/Call IV scaled to expiry'}</small>
      </article>
      <article class="overview-vix-card upper">
        <span>WEEKLY VIX (VIX/√52)</span>
        <strong>${fmtBand(lower, upper)}</strong>
        <small>${weeklyPct == null ? 'Awaiting live VIX' : `±${weeklyPct}% · ±${number.format(weeklyPts)} pts`}</small>
      </article>
    </div>
  `;
}
function renderOverviewIndexes() {
  const container = $('#overview-indexes');
  const items = state.overviewIndexes?.indexes ?? [];
  const vix = state.overviewIndexes?.indiaVix ?? null;
  const niftyItem = items.find((item) => item.instrument?.symbol === 'NIFTY50') ?? null;
  renderOverviewVixRange(vix, niftyItem);
  if (!items.length) {
    container.innerHTML = '<div class="analysis-empty"><strong>Index data unavailable.</strong><p>Check that Upstox credentials are active and click Refresh quotes.</p></div>';
    return;
  }
  container.innerHTML = items.map((item) => {
    const sym = item.instrument.symbol;
    const candles = item.candles ?? [];
    const quote = item.quote ?? {};
    const sig = item.intradaySignal ?? {};
    const opt = item.optionMetrics;
    const s1 = item.supports?.[0] ?? null;
    const s2 = item.supports?.[1] ?? null;
    const r1 = item.resistances?.[0] ?? null;
    const r2 = item.resistances?.[1] ?? null;
    const change = quote.changePct;
    const changeClass = change == null ? '' : change >= 0 ? 'up' : 'down';
    const changeText = change == null ? '—' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}% today`;
    const actionTone = sig.action === 'BUY' ? 'buy' : sig.action === 'SELL' ? 'sell' : 'wait';

    let chartBody = '<div class="cash-company-chart-empty">Waiting for intraday candles…</div>';
    if (candles.length >= 2) {
      const g = overviewChartGeometry(candles, s1?.strike ?? null, r1?.strike ?? null);
      const area = `${g.pad.left},${g.height - g.pad.bottom} ${g.points} ${g.width - g.pad.right},${g.height - g.pad.bottom}`;
      const levelLine = (strike, kind, label) => {
        if (!Number.isFinite(strike) || strike < g.low || strike > g.high) return '';
        const ly = g.y(strike);
        return `<line class="overview-level-line ${kind}" x1="${g.pad.left}" x2="${g.width - g.pad.right}" y1="${ly}" y2="${ly}"/><text class="overview-level-tag ${kind}" x="${g.width - g.pad.right}" y="${Math.max(12, ly - 4)}" text-anchor="end">${label} ${number.format(strike)}</text>`;
      };
      chartBody = `
        <div class="overview-chart-surface" data-overview-chart="${escapeHtml(sym)}">
          <svg viewBox="0 0 ${g.width} ${g.height}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(item.instrument.displayName)} intraday chart">
            <line class="cash-company-chart-grid" x1="${g.pad.left}" y1="${g.y(g.low + (g.high - g.low) * 0.25)}" x2="${g.width - g.pad.right}" y2="${g.y(g.low + (g.high - g.low) * 0.25)}"/>
            <line class="cash-company-chart-grid" x1="${g.pad.left}" y1="${g.y(g.low + (g.high - g.low) * 0.5)}" x2="${g.width - g.pad.right}" y2="${g.y(g.low + (g.high - g.low) * 0.5)}"/>
            <line class="cash-company-chart-grid" x1="${g.pad.left}" y1="${g.y(g.low + (g.high - g.low) * 0.75)}" x2="${g.width - g.pad.right}" y2="${g.y(g.low + (g.high - g.low) * 0.75)}"/>
            ${levelLine(r1?.strike, 'resistance', 'R1')}
            ${levelLine(s1?.strike, 'support', 'S1')}
            <polygon class="cash-company-chart-area" points="${area}"/>
            <polyline class="cash-company-chart-line" points="${g.points}"/>
            <line class="overview-chart-guide" x1="0" x2="0" y1="${g.pad.top}" y2="${g.height - g.pad.bottom}"/>
            <circle class="overview-chart-marker" r="4.5" cx="0" cy="0"/>
            <text class="overview-axis-label" x="${g.pad.left}" y="${g.height - 8}">${overviewShortTime(candles[0].timestamp)}</text>
            <text class="overview-axis-label" x="${g.width - g.pad.right}" y="${g.height - 8}" text-anchor="end">${overviewShortTime(candles.at(-1).timestamp)} IST</text>
          </svg>
          <div class="overview-chart-tooltip"></div>
        </div>`;
    }

    return `
      <div class="overview-index-row">
        <article class="panel overview-chart-panel">
          <div class="panel-heading">
            <div>
              <div class="overview-index-badges">
                <span>${escapeHtml(item.sessionMode === 'live' ? 'LIVE SESSION' : 'LATEST SESSION')}</span>
                <span>${escapeHtml(item.interval ?? '5')} MIN</span>
                <span>EXPIRY ${escapeHtml(item.expiry ?? '—')}</span>
              </div>
              <h2>${escapeHtml(item.instrument.displayName)}</h2>
            </div>
            <div class="price-block">
              <strong>${quote.lastPrice == null ? '—' : number.format(quote.lastPrice)}</strong>
              <span class="${changeClass}">${changeText}</span>
            </div>
          </div>
          ${chartBody}
          <div class="chart-foot">
            <span>High ${sig.sessionHigh == null ? '—' : number.format(sig.sessionHigh)} · Low ${sig.sessionLow == null ? '—' : number.format(sig.sessionLow)}</span>
            <span>Hover chart for price &amp; timestamp</span>
          </div>
        </article>
        <article class="panel overview-intel-panel">
          <div class="overview-intel-head">
            <div>
              <p class="kicker">LIVE OPTION CHAIN &amp; INTRADAY</p>
              <h3>Support, resistance &amp; signal</h3>
            </div>
            <div class="signal-pill ${actionTone}">
              <span>INTRADAY</span>
              <strong>${escapeHtml(sig.action ?? 'WAIT')}</strong>
              <small>${escapeHtml(sig.signalLabel ?? 'Neutral')} · ${escapeHtml(sig.confidence ?? 'Low')}</small>
            </div>
          </div>
          <p class="signal-explanation" style="margin:0">${escapeHtml(sig.summary ?? '')}</p>
          <div class="overview-sr-grid">
            ${renderSrCard(s1, 'support')}
            ${renderSrCard(r1, 'resistance')}
            ${renderSrCard(s2, 'support')}
            ${renderSrCard(r2, 'resistance')}
          </div>
          <div class="overview-metrics-strip">
            <article><span>PCR</span><strong>${opt?.pcr == null ? '—' : number.format(opt.pcr)}</strong></article>
            <article><span>MAX PAIN</span><strong>${opt?.maxPain == null ? '—' : number.format(opt.maxPain)}</strong></article>
            <article><span>ATM / MOVE</span><strong>${opt?.atmStrike == null ? '—' : `${number.format(opt.atmStrike)}${opt.impliedMovePercent == null ? '' : ` ±${opt.impliedMovePercent}%`}`}</strong></article>
          </div>
          <div class="overview-reasons">
            ${sym === 'NIFTY50' && opt?.impliedMove && quote.lastPrice ? `<div class="overview-reason-row"><span>EXPIRY 1σ (0.85× STRADDLE)</span><strong>${number.format(quote.lastPrice - 0.85 * opt.impliedMove)} – ${number.format(quote.lastPrice + 0.85 * opt.impliedMove)} (±${((0.85 * opt.impliedMove / quote.lastPrice) * 100).toFixed(2)}%)</strong></div>` : ''}
            ${sym === 'NIFTY50' && vix?.available ? `<div class="overview-reason-row"><span>TODAY 1D / WEEKLY VIX</span><strong>${number.format(vix.dailyLower)}–${number.format(vix.dailyUpper)} (±${vix.dailyMovePct}%) · ${number.format(vix.lower)}–${number.format(vix.upper)} (±${vix.weeklyMovePct}%)</strong></div>` : ''}
            ${(sig.factors ?? []).map((f) => `<div class="overview-reason-row ${f.tone}"><span>${escapeHtml(f.label)}</span><strong>${escapeHtml(f.value)}</strong></div>`).join('')}
          </div>
        </article>
      </div>`;
  }).join('');
  bindOverviewCharts(items);
}
async function loadOverviewIndexes({ force = false } = {}) {
  if (state.serviceStopped) return;
  if (!force && document.querySelector('.overview-chart-surface:hover')) return;
  const interval = $('#overview-interval')?.value ?? '5';
  const expiry = $('#overview-expiry')?.value ?? 'auto';
  const path = `/api/overview/indexes?interval=${encodeURIComponent(interval)}&expiry=${encodeURIComponent(expiry)}`;
  const apply = (data, { forced = false } = {}) => {
    if (state.serviceStopped) return;
    if (($('#overview-interval')?.value ?? '5') !== interval || ($('#overview-expiry')?.value ?? 'auto') !== expiry) return;
    const sig = JSON.stringify([interval, expiry, data?.indiaVix?.vix, data?.indiaVix?.lower, data?.indiaVix?.upper, data?.indiaVix?.dailyLower, data?.indiaVix?.straddleLower, data?.indiaVix?.skewLower, (data?.indexes ?? []).map((item) => [
      item.instrument?.symbol,
      item.quote?.lastPrice,
      item.candles?.length,
      item.candles?.at(-1)?.close,
      item.intradaySignal?.score,
      item.supports?.[0]?.strike,
      item.resistances?.[0]?.strike
    ])]);
    state.overviewIndexes = data;
    if (forced || changedRender('overview', sig)) renderOverviewIndexes();
  };
  try {
    const data = await cachedApi(path, { ttlMs: 4_000, persist: true, force, onUpdate: (fresh) => apply(fresh) });
    apply(data, { forced: force });
  } catch (error) {
    if (state.activeView === 'overview' && !state.serviceStopped) toast(`Overview unavailable: ${error.message}`);
  }
}
function renderSelectedQuote() {
  if (!state.selected) return;
  if (!state.selected.isIndex && [...$('#option-symbol').options].some((option) => option.value === state.selected.symbol)) $('#option-symbol').value = state.selected.symbol;
}

function renderAnalysis(analysis) { const headline = $('#analysis-headline'); const confidence = $('#analysis-confidence'); const explanation = $('#analysis-explanation'); const signals = $('#analysis-signals'); if (!analysis?.available) { headline.textContent = analysis?.headline ?? 'No analysis available'; confidence.textContent = 'Snapshot required'; explanation.textContent = analysis?.explanation ?? 'Load a chain to analyse positioning.'; signals.innerHTML = ''; return; } headline.textContent = analysis.headline; confidence.textContent = `${analysis.confidence} confidence`; explanation.textContent = analysis.explanation; signals.innerHTML = analysis.signals.map((signal) => `<article class="analysis-signal ${signal.tone}"><span>${signal.label}</span><strong>${signal.value}</strong><p>${signal.detail}</p></article>`).join(''); }
function renderCombinedSignal(signal) { const headline = $('#signal-headline'); const confidence = $('#signal-confidence'); const explanation = $('#signal-explanation'); const factors = $('#signal-factors'); const confirmation = $('#signal-confirmation'); if (!signal?.available) { headline.textContent = signal?.headline ?? 'Signal unavailable'; confidence.textContent = signal?.confidence ?? 'Low confidence'; explanation.textContent = signal?.explanation ?? 'Load the full chain to create a signal.'; factors.innerHTML = ''; confirmation.textContent = ''; return; } headline.textContent = signal.headline; confidence.textContent = `${signal.confidence} confidence`; explanation.textContent = signal.explanation; confirmation.textContent = `What would confirm the setup: ${signal.confirmation}`; factors.innerHTML = signal.factors.map((factor) => `<article class="signal-factor ${factor.tone}"><span>${factor.label}</span><strong>${factor.value}</strong><p>${factor.detail}</p></article>`).join(''); }
function renderBtstAnalysis(btst) { const headline = $('#btst-headline'); const confidence = $('#btst-confidence'); const explanation = $('#btst-explanation'); const checks = $('#btst-checks'); if (!btst?.available) { headline.textContent = btst?.headline ?? 'BTST unavailable'; confidence.textContent = btst?.confidence ?? 'Low'; explanation.textContent = btst?.explanation ?? 'Load the full option chain to evaluate the live BTST conditions.'; checks.innerHTML = ''; return; } const isCall = btst.headline.startsWith('CALL'); const isPut = btst.headline.startsWith('PUT'); headline.textContent = btst.headline; confidence.textContent = `${btst.checks}/3 checks · ${btst.confidence}`; explanation.textContent = btst.explanation; checks.innerHTML = btst.reasons.map((check) => `<article class="btst-check ${check.pass ? (isCall ? 'positive' : isPut ? 'negative' : 'neutral') : 'neutral'}"><span>${check.pass ? 'PASS' : 'WAIT'}</span><p>${check.text}</p></article>`).join(''); }

function cashThemeChip(theme) { return `<button type="button" class="cash-theme-chip" data-cash-query="${escapeHtml(theme.theme)}"><span>${escapeHtml(theme.theme)}</span><b>${theme.count}</b></button>`; }
const cashTreeLevels = [
  { field: 'sector', label: 'Sector' },
  { field: 'industry', label: 'Industry' },
  { field: 'basicIndustry', label: 'Basic industry' },
  { field: 'businessTheme', label: 'Theme' },
  { field: 'businessSpecialization', label: 'Specialization' }
];
function cashFieldValue(row, field) { return String(row[field] ?? '').trim() || 'Unclassified'; }
function cashSegmentTag(row) { return row.segment === 'FNO' ? '<i class="cash-segment-tag fno">F&O</i>' : '<i class="cash-segment-tag">CASH</i>'; }
function cashTreeCompany(row) {
  const descriptor = row.businessSpecialization || row.businessTheme || row.basicIndustry || 'Classification pending';
  return `<button type="button" class="cash-tree-company" data-cash-symbol="${escapeHtml(row.symbol)}"><span class="cash-tree-company-symbol"><strong>${escapeHtml(row.symbol)}</strong>${cashSegmentTag(row)}</span><span class="cash-tree-company-name">${escapeHtml(row.displayName)}</span><small>${escapeHtml(descriptor)}</small></button>`;
}
function cashTreeBranchKey(path) { return `${state.cashQuery.trim().toLowerCase()}::${path.join('::')}`; }
function matchingCashTreeLevels(rows) {
  const focusedLevels = ['Theme', 'Specialization'];
  const focusLabel = focusedLevels.find((label) => rows.some((row) => row.matchFields?.includes(label)));
  const firstMatchedLevel = focusLabel ? cashTreeLevels.findIndex((level) => level.label === focusLabel) : cashTreeLevels.findIndex((level) => rows.some((row) => row.matchFields?.includes(level.label)));
  return firstMatchedLevel < 0 ? [] : cashTreeLevels.slice(firstMatchedLevel);
}
function renderCashTree(rows, levels, depth = 0, path = []) {
  if (depth >= levels.length) return `<div class="cash-tree-companies">${rows.sort((left, right) => left.symbol.localeCompare(right.symbol)).map(cashTreeCompany).join('')}</div>`;
  const level = levels[depth]; const groups = new Map();
  rows.forEach((row) => { const value = cashFieldValue(row, level.field); groups.set(value, [...(groups.get(value) ?? []), row]); });
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([value, groupRows]) => {
    const branchPath = [...path, `${level.field}=${value}`]; const key = cashTreeBranchKey(branchPath);
    const open = state.cashTreeOpen.has(key) ? state.cashTreeOpen.get(key) : depth === 0;
    return `<section class="cash-tree-node cash-tree-depth-${depth}"><button type="button" class="cash-tree-toggle" data-cash-tree-key="${escapeHtml(key)}" aria-expanded="${open}"><span class="cash-tree-caret" aria-hidden="true">›</span><span class="cash-tree-node-copy"><small>${level.label}</small><strong>${escapeHtml(value)}</strong></span><b>${number.format(groupRows.length)}</b></button><div class="cash-tree-children${open ? '' : ' collapsed'}"><div class="cash-tree-content">${renderCashTree(groupRows, levels, depth + 1, branchPath)}</div></div></section>`;
  }).join('');
}
function bindCashTree(holder) {
  holder.querySelectorAll('[data-cash-tree-key]').forEach((button) => button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true'; const children = button.nextElementSibling;
    state.cashTreeOpen.set(button.dataset.cashTreeKey, open); button.setAttribute('aria-expanded', String(open));
    children.classList.toggle('collapsed', !open);
  }));
  holder.querySelectorAll('[data-cash-symbol]').forEach((button) => button.addEventListener('click', () => showCashCompany(button.dataset.cashSymbol)));
}
function renderCashResults() {
  const holder = $('#cash-results'); const query = state.cashQuery.trim();
  const levels = matchingCashTreeLevels(state.cashResults);
  const pathLabel = levels.length ? levels.map((level) => level.label).join(' → ') : 'Company matches';
  $('#cash-theme-chips').hidden = Boolean(query);
  $('#cash-result-count').textContent = query ? `${state.cashResults.length} matches · ${pathLabel}` : 'Enter a theme or stock';
  if (!query) {
    holder.innerHTML = '<div class="cash-empty"><strong>Discover a business chain</strong></div>';
  } else if (!state.cashResults.length) {
    holder.innerHTML = `<div class="cash-empty"><strong>No equity matches for “${escapeHtml(query)}”</strong><p>Try a broader sector, business theme, specialization, company, or symbol.</p></div>`;
  } else {
    holder.innerHTML = `<div class="cash-tree" aria-label="${escapeHtml(query)} classification tree">${renderCashTree(state.cashResults, levels)}</div>`;
  }
  bindCashTree(holder);
}
function showCashCompany(symbol) {
  const company = state.cashResults.find((row) => row.symbol === symbol);
  if (!company) return;
  const focus = company.businessTheme || company.sector || 'Indian equities';
  const specialization = company.businessSpecialization || company.industry || 'a classified business area';
  $('#cash-analysis-title').textContent = `${company.symbol} · ${company.displayName}`;
  $('#cash-analysis-status').textContent = company.segment === 'FNO' ? 'F&O available' : 'Cash stock';
  $('#cash-analysis-copy').textContent = `${company.displayName} is classified in ${focus}, with a focus on ${specialization}.`;
  $('#cash-company-summary').innerHTML = `<span>BUSINESS FOCUS</span><strong>${escapeHtml(focus)}</strong><p>${escapeHtml(specialization)}</p>`;
  $('#cash-company-fields').innerHTML = `<article><span>SECTOR</span><strong>${escapeHtml(company.sector || '—')}</strong></article><article><span>INDUSTRY</span><strong>${escapeHtml(company.industry || '—')}</strong></article><article><span>BASIC INDUSTRY</span><strong>${escapeHtml(company.basicIndustry || '—')}</strong></article><article><span>OWNERSHIP</span><strong>${escapeHtml(company.ownership || '—')}</strong></article>`;
  loadCashCompanyChart(company.symbol);
}
function cashChartDate(value) { return value ? new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00.000Z`)) : '—'; }
function cashChartGeometry(candles) {
  const width = 640; const height = 220; const pad = { top: 14, right: 18, bottom: 28, left: 14 };
  const values = candles.map((candle) => Number(candle.close)); const low = Math.min(...values); const high = Math.max(...values); const span = Math.max(high - low, Math.abs(high) * .02, 1);
  const x = (index) => pad.left + (index / Math.max(candles.length - 1, 1)) * (width - pad.left - pad.right);
  const y = (value) => height - pad.bottom - ((value - low) / span) * (height - pad.top - pad.bottom);
  return { width, height, pad, low, high, x, y, points: candles.map((candle, index) => `${x(index).toFixed(2)},${y(Number(candle.close)).toFixed(2)}`).join(' ') };
}
function bindCashCompanyChart(candles) {
  const chart = $('#cash-company-chart'); const surface = chart.querySelector('.cash-company-chart-surface'); const svg = chart.querySelector('svg'); const tooltip = chart.querySelector('.cash-company-chart-tooltip');
  if (!surface || !svg || !tooltip) return;
  const geometry = cashChartGeometry(candles);
  const showPoint = (event) => {
    const rect = svg.getBoundingClientRect(); const point = Math.max(0, Math.min(candles.length - 1, Math.round(((event.clientX - rect.left) / rect.width) * (candles.length - 1))));
    const candle = candles[point]; const x = geometry.x(point); const y = geometry.y(Number(candle.close));
    chart.querySelector('.cash-company-chart-marker').setAttribute('cx', x); chart.querySelector('.cash-company-chart-marker').setAttribute('cy', y);
    chart.querySelector('.cash-company-chart-guide').setAttribute('x1', x); chart.querySelector('.cash-company-chart-guide').setAttribute('x2', x); chart.querySelector('.cash-company-chart-marker').classList.add('visible'); chart.querySelector('.cash-company-chart-guide').classList.add('visible');
    tooltip.innerHTML = `<strong>${price(Number(candle.close))}</strong><span>${cashChartDate(candle.timestamp)}</span>`; tooltip.style.left = `${Math.max(8, Math.min(92, ((event.clientX - rect.left) / rect.width) * 100))}%`; tooltip.classList.add('visible');
  };
  surface.addEventListener('pointermove', showPoint); surface.addEventListener('pointerleave', () => { tooltip.classList.remove('visible'); chart.querySelector('.cash-company-chart-marker').classList.remove('visible'); chart.querySelector('.cash-company-chart-guide').classList.remove('visible'); });
  const toggle = () => { chart.classList.toggle('expanded'); chart.querySelector('.cash-company-chart-expand').textContent = chart.classList.contains('expanded') ? 'Collapse chart' : 'Expand chart'; };
  surface.addEventListener('click', toggle); surface.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } });
}
function renderCashCompanyChart(chartData) {
  const chart = $('#cash-company-chart'); const candles = chartData?.candles ?? [];
  if (!candles.length) { chart.className = 'cash-company-chart is-empty'; chart.innerHTML = '<div class="cash-company-chart-heading"><span>PRICE HISTORY</span><small>No stored daily candles for this stock yet</small></div><div class="cash-company-chart-empty">History will appear after the Cash backfill reaches this stock.</div>'; return; }
  const geometry = cashChartGeometry(candles); const area = `${geometry.pad.left},${geometry.height - geometry.pad.bottom} ${geometry.points} ${geometry.width - geometry.pad.right},${geometry.height - geometry.pad.bottom}`;
  chart.className = 'cash-company-chart';
  chart.innerHTML = `<div class="cash-company-chart-heading"><span>PRICE HISTORY</span><small>${number.format(candles.length)} sessions · ${cashChartDate(candles[0].timestamp)} to ${cashChartDate(candles.at(-1).timestamp)}</small></div><div class="cash-company-chart-surface" role="button" tabindex="0" aria-label="Price-history chart. Click to expand." title="Hover for date and close. Click to expand."><button type="button" class="cash-company-chart-expand" tabindex="-1">Expand chart</button><svg viewBox="0 0 ${geometry.width} ${geometry.height}" preserveAspectRatio="none" aria-hidden="true"><line class="cash-company-chart-grid" x1="${geometry.pad.left}" y1="${geometry.y(geometry.low + (geometry.high - geometry.low) * .25)}" x2="${geometry.width - geometry.pad.right}" y2="${geometry.y(geometry.low + (geometry.high - geometry.low) * .25)}"/><line class="cash-company-chart-grid" x1="${geometry.pad.left}" y1="${geometry.y(geometry.low + (geometry.high - geometry.low) * .75)}" x2="${geometry.width - geometry.pad.right}" y2="${geometry.y(geometry.low + (geometry.high - geometry.low) * .75)}"/><polygon class="cash-company-chart-area" points="${area}"/><polyline class="cash-company-chart-line" points="${geometry.points}"/><line class="cash-company-chart-guide" x1="0" x2="0" y1="${geometry.pad.top}" y2="${geometry.height - geometry.pad.bottom}"/><circle class="cash-company-chart-marker" r="4" cx="0" cy="0"/><text class="cash-company-chart-axis cash-company-chart-axis-start" x="${geometry.pad.left}" y="${geometry.height - 7}">${cashChartDate(candles[0].timestamp)}</text><text class="cash-company-chart-axis cash-company-chart-axis-end" x="${geometry.width - geometry.pad.right}" y="${geometry.height - 7}">${cashChartDate(candles.at(-1).timestamp)}</text></svg><div class="cash-company-chart-tooltip"></div></div>`;
  bindCashCompanyChart(candles);
}
async function loadCashCompanyChart(symbol, { force = false } = {}) {
  const request = ++state.cashChartRequest;
  const chart = $('#cash-company-chart');
  const path = `/api/cash/history?symbol=${encodeURIComponent(symbol)}`;
  const hasCache = !force && Boolean(readSectionCache(path));
  if (!hasCache) {
    chart.className = 'cash-company-chart is-loading';
    chart.innerHTML = '<div class="cash-company-chart-heading"><span>PRICE HISTORY</span><small>Reading local daily cache…</small></div><div class="cash-company-chart-empty">Loading full available history…</div>';
  }
  const apply = (data) => {
    if (request !== state.cashChartRequest) return;
    state.cashChart = data;
    renderCashCompanyChart(data);
  };
  try {
    const data = await cachedApi(path, { ttlMs: 60_000, staleMs: 300_000, force, onUpdate: apply });
    apply(data);
  } catch {
    if (request !== state.cashChartRequest) return;
    renderCashCompanyChart(null);
  }
}
function fundamentalsData(entry) { return entry?.data ?? null; }
function fundamentalNumber(value) { const numeric = Number(value); return Number.isFinite(numeric) ? number.format(numeric) : escapeHtml(value ?? '—'); }
function fundamentalTone(value) { const numeric = Number(String(value ?? '').replace(/[+%,]/g, '')); return Number.isFinite(numeric) ? numeric > 0 ? 'positive' : numeric < 0 ? 'negative' : '' : ''; }
function latestHistory(history = []) { return history[0] ?? null; }
function fundamentalsTrend(title, items, units = '') {
  if (!items?.length) return '';
  return `<article class="fundamentals-trend"><header><span>${escapeHtml(title)}</span><small>${escapeHtml(units)}</small></header><div>${items.slice(0, 4).map((item) => `<span><small>${escapeHtml(item.period ?? '—')}</small><strong class="${fundamentalTone(item.value)}">${fundamentalNumber(item.value)}</strong><em class="${fundamentalTone(item.change)}">${escapeHtml(item.change ?? '')}</em></span>`).join('')}</div></article>`;
}
function fundamentalsSection(title, body, extraClass = '') { return `<section class="fundamentals-section ${extraClass}"><div class="fundamentals-section-heading"><h2>${escapeHtml(title)}</h2></div>${body}</section>`; }
function renderFundamentals(snapshot, content = $('#fundamentals-content')) {
  if (!snapshot || !content) return;
  if (snapshot.error) {
    content.innerHTML = `<p class="fundamentals-warning">Fundamentals unavailable: ${escapeHtml(snapshot.error)}</p>`;
    return;
  }
  const profile = fundamentalsData(snapshot.profile) ?? {};
  const ratios = fundamentalsData(snapshot.ratios) ?? [];
  const income = fundamentalsData(snapshot.income) ?? {};
  const balanceSheet = fundamentalsData(snapshot.balanceSheet) ?? {};
  const cashFlow = fundamentalsData(snapshot.cashFlow) ?? {};
  const holdings = fundamentalsData(snapshot.shareholdings) ?? [];
  const actions = fundamentalsData(snapshot.corporateActions) ?? [];
  const competitors = fundamentalsData(snapshot.competitors) ?? [];
  const failures = Object.entries(snapshot).filter(([, value]) => value?.error).map(([name, value]) => `${name}: ${value.error}`);
  const profileCopy = profile.company_profile || `${snapshot.instrument.displayName} fundamentals are available through the selected statements.`;
  const sectorCap = profile.sector_market_cap_inr?.formatted ?? '—';
  const incomeTrends = (income.income_statement ?? []).map((row) => fundamentalsTrend(String(row.category ?? '').replaceAll('_', ' '), row.history, income.units_in));
  const cashTrends = (cashFlow.cash_flow ?? []).map((row) => fundamentalsTrend(String(row.category ?? '').replaceAll('_', ' '), row.history, cashFlow.units_in));
  const latestBalance = latestHistory(balanceSheet.history);
  const latestHoldings = holdings.map((row) => ({ category: row.category, latest: latestHistory(row.history) })).filter((row) => row.latest);
  content.innerHTML = `
    <section class="fundamentals-profile panel"><div><p class="kicker">${escapeHtml(snapshot.instrument.symbol)} · ${escapeHtml(snapshot.isin)}</p><h2>${escapeHtml(snapshot.instrument.displayName)}</h2><p>${escapeHtml(profileCopy)}</p></div><div class="fundamentals-profile-meta"><span>SECTOR<strong>${escapeHtml(profile.sector ?? snapshot.instrument.sector ?? '—')}</strong></span><span>SECTOR CAP<strong>${escapeHtml(sectorCap)}</strong></span><span>VIEW<strong>${escapeHtml(snapshot.statementType)} · ${escapeHtml(snapshot.timePeriod)}</strong></span></div></section>
    ${fundamentalsSection('Key ratios', ratios.length ? `<div class="ratio-grid">${ratios.map((ratio) => `<article><span>${escapeHtml(ratio.name)}</span><strong>${escapeHtml(ratio.company_value ?? '—')}</strong><small>Sector ${escapeHtml(ratio.sector_value ?? '—')}</small></article>`).join('')}</div>` : '<p class="fundamentals-empty">No ratio data returned for this company.</p>')}
    ${fundamentalsSection(`Income statement · ${income.units_in ?? 'crore'}`, incomeTrends.length ? `<div class="fundamentals-trends">${incomeTrends.join('')}</div>` : '<p class="fundamentals-empty">No income statement data returned.</p>')}
    ${fundamentalsSection(`Balance sheet · ${balanceSheet.units_in ?? 'crore'}`, latestBalance ? `<div class="fundamentals-balance"><article><span>PERIOD</span><strong>${escapeHtml(latestBalance.period ?? '—')}</strong></article><article><span>TOTAL ASSETS</span><strong class="positive">${fundamentalNumber(latestBalance.total_asset)}</strong></article><article><span>TOTAL LIABILITIES</span><strong class="negative">${fundamentalNumber(latestBalance.total_liability)}</strong></article></div>` : '<p class="fundamentals-empty">No balance-sheet data returned.</p>')}
    ${fundamentalsSection(`Cash flow · ${cashFlow.units_in ?? 'crore'}`, cashTrends.length ? `<div class="fundamentals-trends">${cashTrends.join('')}</div>` : '<p class="fundamentals-empty">No cash-flow data returned.</p>')}
    ${fundamentalsSection('Latest shareholding', latestHoldings.length ? `<div class="holding-grid">${latestHoldings.map((row) => `<article><span>${escapeHtml(String(row.category).replaceAll('_', ' '))}</span><strong>${fundamentalNumber(row.latest.value)}%</strong><small>${escapeHtml(row.latest.period ?? '—')}</small></article>`).join('')}</div>` : '<p class="fundamentals-empty">No shareholding data returned.</p>')}
    ${fundamentalsSection('Corporate actions', actions.length ? `<div class="fundamentals-list">${actions.slice(0, 8).map((action) => `<article><div><strong>${escapeHtml(action.name ?? 'Corporate action')}</strong><span>${escapeHtml(action.expiry_date ?? 'Date unavailable')}</span></div><b>${action.amount != null ? `₹${fundamentalNumber(action.amount)}` : escapeHtml(action.ratio ?? '—')}</b></article>`).join('')}</div>` : '<p class="fundamentals-empty">No corporate actions returned.</p>')}
    ${fundamentalsSection('Competitors', competitors.length ? `<div class="competitor-grid">${competitors.slice(0, 8).map((competitor) => `<article><span>${escapeHtml(competitor.sector ?? 'Sector unavailable')}</span><strong>${escapeHtml(competitor.instrument_key?.split('|').at(-1) ?? '—')}</strong><p>${escapeHtml(competitor.company_profile ?? 'Profile unavailable')}</p></article>`).join('')}</div>` : '<p class="fundamentals-empty">No competitor data returned.</p>')}
    ${failures.length ? `<p class="fundamentals-warning">Some source panels were unavailable: ${escapeHtml(failures.join(' · '))}</p>` : ''}`;
}
async function loadFundamentals({ force = false } = {}) {
  const symbol = $('#fundamentals-symbol').value.trim().toUpperCase();
  if (!symbol) return toast('Enter a Cash or F&O symbol first.');
  const reqId = ++state.fundamentalsReq;
  const type = $('#fundamentals-type').value;
  const period = $('#fundamentals-period').value;
  const path = `/api/fundamentals?symbol=${encodeURIComponent(symbol)}&type=${encodeURIComponent(type)}&period=${encodeURIComponent(period)}`;
  const hasCache = !force && Boolean(readSectionCache(path));
  const button = $('#load-fundamentals');
  if (!hasCache) {
    button.disabled = true; button.textContent = 'Loading…';
    $('#fundamentals-status').textContent = `Loading Upstox Fundamentals for ${symbol}…`;
  }
  const apply = (data) => {
    if (reqId !== state.fundamentalsReq) return;
    state.fundamentals = data;
    renderFundamentals(data);
    $('#fundamentals-status').textContent = `${data.instrument.symbol} loaded · ${type} · ${period} · cached locally`;
  };
  try {
    const data = await cachedApi(path, { ttlMs: 120_000, staleMs: 900_000, force, onUpdate: apply });
    apply(data);
  } catch (error) {
    if (reqId !== state.fundamentalsReq) return;
    $('#fundamentals-status').textContent = `Unable to load ${symbol}.`;
    toast(error.message);
  } finally {
    if (reqId === state.fundamentalsReq) { button.disabled = false; button.textContent = 'Load company'; }
  }
}
function renderFundamentalSuggestions() {
  const holder = $('#fundamentals-suggestions'); const input = $('#fundamentals-symbol');
  const suggestions = state.fundamentalSuggestions;
  holder.hidden = suggestions.length === 0;
  input.setAttribute('aria-expanded', String(suggestions.length > 0));
  holder.innerHTML = suggestions.map((row) => `<button type="button" role="option" data-fundamental-symbol="${escapeHtml(row.symbol)}"><strong>${escapeHtml(row.symbol)}</strong><span>${escapeHtml(row.displayName)}</span><small>${escapeHtml(row.segment)}</small></button>`).join('');
  holder.querySelectorAll('[data-fundamental-symbol]').forEach((button) => button.addEventListener('mousedown', (event) => {
    event.preventDefault(); $('#fundamentals-symbol').value = button.dataset.fundamentalSymbol; state.fundamentalSuggestions = []; renderFundamentalSuggestions(); loadFundamentals();
  }));
}
async function searchFundamentalSymbols(query) {
  const normalized = query.trim();
  if (!normalized) { state.fundamentalSuggestions = []; renderFundamentalSuggestions(); return; }
  try {
    const matches = await cachedApi(`/api/cash/symbols?q=${encodeURIComponent(normalized)}&limit=10`, { ttlMs: 120_000 });
    if ($('#fundamentals-symbol').value === query) { state.fundamentalSuggestions = matches; renderFundamentalSuggestions(); }
  } catch { state.fundamentalSuggestions = []; renderFundamentalSuggestions(); }
}
function renderAnalysisChartSvg(candles) {
  if (!candles?.length || candles.length < 2) return '<div class="cash-company-chart-empty">Not enough daily candles to draw chart yet.</div>';
  const geometry = cashChartGeometry(candles);
  const area = `${geometry.pad.left},${geometry.height - geometry.pad.bottom} ${geometry.points} ${geometry.width - geometry.pad.right},${geometry.height - geometry.pad.bottom}`;
  return `<div class="analysis-chart-card"><div class="analysis-chart-head"><span>DAILY PRICE TREND (${number.format(candles.length)} SESSIONS)</span><small>${cashChartDate(candles[0].timestamp)} → ${cashChartDate(candles.at(-1).timestamp)} · hover for price &amp; date</small></div><div class="analysis-chart-surface" data-analysis-chart><svg class="analysis-chart-svg" viewBox="0 0 ${geometry.width} ${geometry.height}" preserveAspectRatio="none" role="img" aria-label="Daily close chart"><line class="cash-company-chart-grid" x1="${geometry.pad.left}" y1="${geometry.y(geometry.low + (geometry.high - geometry.low) * .25)}" x2="${geometry.width - geometry.pad.right}" y2="${geometry.y(geometry.low + (geometry.high - geometry.low) * .25)}"/><line class="cash-company-chart-grid" x1="${geometry.pad.left}" y1="${geometry.y(geometry.low + (geometry.high - geometry.low) * .75)}" x2="${geometry.width - geometry.pad.right}" y2="${geometry.y(geometry.low + (geometry.high - geometry.low) * .75)}"/><polygon class="cash-company-chart-area" points="${area}"/><polyline class="cash-company-chart-line" points="${geometry.points}"/><line class="overview-chart-guide" x1="0" x2="0" y1="${geometry.pad.top}" y2="${geometry.height - geometry.pad.bottom}"/><circle class="overview-chart-marker" r="4.5" cx="0" cy="0"/><text class="cash-company-chart-axis cash-company-chart-axis-start" x="${geometry.pad.left}" y="${geometry.height - 7}">${cashChartDate(candles[0].timestamp)}</text><text class="cash-company-chart-axis cash-company-chart-axis-end" x="${geometry.width - geometry.pad.right}" y="${geometry.height - 7}">${cashChartDate(candles.at(-1).timestamp)}</text></svg><div class="overview-chart-tooltip"></div></div></div>`;
}
function bindAnalysisChart(candles) {
  if (!candles?.length || candles.length < 2) return;
  const surface = document.querySelector('[data-analysis-chart]');
  if (!surface) return;
  const svg = surface.querySelector('svg');
  const guide = surface.querySelector('.overview-chart-guide');
  const marker = surface.querySelector('.overview-chart-marker');
  const tooltip = surface.querySelector('.overview-chart-tooltip');
  const geometry = cashChartGeometry(candles);
  let lastIdx = -1;
  let rafId = 0;
  let lastClientX = 0;
  const drawPoint = () => {
    rafId = 0;
    const rect = svg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (lastClientX - rect.left) / Math.max(rect.width, 1)));
    const idx = Math.max(0, Math.min(candles.length - 1, Math.round(ratio * (candles.length - 1))));
    tooltip.style.left = `${Math.max(10, Math.min(90, ratio * 100))}%`;
    if (idx === lastIdx) return;
    lastIdx = idx;
    const candle = candles[idx];
    const cx = geometry.x(idx);
    const cy = geometry.y(Number(candle.close));
    guide.setAttribute('x1', cx); guide.setAttribute('x2', cx);
    marker.setAttribute('cx', cx); marker.setAttribute('cy', cy);
    guide.classList.add('visible'); marker.classList.add('visible');
    tooltip.innerHTML = `<strong>${price(Number(candle.close))}</strong><span>${cashChartDate(candle.timestamp)}</span>`;
    tooltip.classList.add('visible');
  };
  surface.addEventListener('pointermove', (event) => {
    lastClientX = event.clientX;
    if (!rafId) rafId = requestAnimationFrame(drawPoint);
  });
  surface.addEventListener('pointerleave', () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    lastIdx = -1;
    guide.classList.remove('visible');
    marker.classList.remove('visible');
    tooltip.classList.remove('visible');
  });
}
function renderAnalysisOptions(options) {
  const wrap = $('#analysis-options-wrap');
  const container = $('#analysis-options');
  if (!options) {
    wrap.hidden = true;
    container.innerHTML = '';
    return;
  }
  wrap.hidden = false;
  if (options.error) {
    container.innerHTML = `<p class="fundamentals-warning">Option chain unavailable for ${escapeHtml(options.expiry)}: ${escapeHtml(options.error)}</p>`;
    return;
  }
  const chain = options.chain ?? [];
  const analysis = options.analysis;
  const btst = options.btst;
  const spot = analysis?.metrics?.spot ?? chain[0]?.underlying_spot_price;
  const ordered = chain.slice().sort((a, b) => a.strike_price - b.strike_price);
  const atm = ordered.reduce((best, row) => !best || Math.abs(row.strike_price - spot) < Math.abs(best.strike_price - spot) ? row : best, null);
  $('#analysis-option-title').textContent = `Option chain analysis · ${chain[0]?.expiry ?? options.expiry}`;
  const oiImbalance = analysis?.metrics?.oiImbalance ?? 0;
  const oiTone = oiImbalance >= 0.15 ? 'up' : oiImbalance <= -0.15 ? 'down' : '';
  const metricsHtml = `<div class="option-metrics analysis-option-metrics"><article><span>SPOT</span><strong>${spot == null ? '—' : price(spot)}</strong></article><article><span>PCR</span><strong>${analysis?.metrics?.pcr == null ? '—' : number.format(analysis.metrics.pcr)}</strong></article><article><span>ATM · MAX PAIN</span><strong>${analysis?.levels?.atmStrike ?? '—'}${analysis?.levels?.maxPain == null ? '' : ` · ${analysis.levels.maxPain}`}</strong></article><article><span>EXPECTED RANGE</span><strong>${formatExpectedRange(analysis)}</strong></article><article><span>OI CHG (PE/CE)</span><strong class="${oiTone}">${formatCompactOi(analysis?.metrics?.putOiChange)} / ${formatCompactOi(analysis?.metrics?.callOiChange)}</strong></article><article><span>IV SKEW</span><strong>${analysis?.metrics?.ivSkew == null ? '—' : `${analysis.metrics.ivSkew >= 0 ? '+' : ''}${number.format(analysis.metrics.ivSkew)}`}</strong></article></div>`;
  const positioningHtml = analysis?.available ? `<section class="chain-analysis"><div class="analysis-heading"><div><p class="kicker">POSITIONING</p><h2>${escapeHtml(analysis.headline)}</h2></div><span class="analysis-confidence">${escapeHtml(analysis.confidence)} confidence</span></div><p class="analysis-explanation">${escapeHtml(analysis.explanation)}</p><div class="analysis-signals">${analysis.signals.map((signal) => `<article class="analysis-signal ${signal.tone}"><span>${escapeHtml(signal.label)}</span><strong>${escapeHtml(signal.value)}</strong><p>${escapeHtml(signal.detail)}</p></article>`).join('')}</div></section>` : '';
  const btstTone = btst?.headline?.startsWith('CALL') ? 'positive' : btst?.headline?.startsWith('PUT') ? 'negative' : 'neutral';
  const btstHtml = btst?.available ? `<section class="btst-analysis"><div class="analysis-heading"><div><p class="kicker">LIVE OI BTST CHECK</p><h2>${escapeHtml(btst.headline)}</h2></div><span class="analysis-confidence">${btst.checks}/3 checks · ${escapeHtml(btst.confidence)}</span></div><p class="analysis-explanation">${escapeHtml(btst.explanation)}</p><div class="btst-checks">${btst.reasons.map((check) => `<article class="btst-check ${check.pass ? btstTone : 'neutral'}"><span>${check.pass ? 'PASS' : 'WAIT'}</span><p>${escapeHtml(check.text)}</p></article>`).join('')}</div></section>` : '';
  const tableHtml = `<div class="option-table-wrap"><table><thead><tr><th colspan="5" class="call-head">CALLS</th><th class="strike-head">STRIKE</th><th colspan="5" class="put-head">PUTS</th></tr><tr><th title="Change in open interest">CHG OI</th><th>OI</th><th>IV</th><th>LTP</th><th>Δ</th><th></th><th>Δ</th><th>LTP</th><th>IV</th><th>OI</th><th title="Change in open interest">CHG OI</th></tr></thead><tbody>${ordered.length ? ordered.map((row) => renderOptionRow(row, atm)).join('') : '<tr class="empty-row"><td colspan="11">No option strikes returned for this expiry.</td></tr>'}</tbody></table></div>`;
  container.innerHTML = `${metricsHtml}${positioningHtml}${btstHtml}${tableHtml}`;
}
function renderStockAnalysis(payload) {
  if (!payload) return;
  const { instrument, isFno, analysis, history, fundamentals, options } = payload;
  const levels = analysis.levels ?? {};
  const actionTone = analysis.action === 'BUY' ? 'buy' : analysis.action === 'SELL' ? 'sell' : 'wait';
  const change = levels.changePct;
  const changeClass = change == null ? '' : change >= 0 ? 'up' : 'down';
  const changeText = change == null ? 'Close reference' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}% today`;
  const themeLine = [instrument.sector, instrument.businessTheme, instrument.businessSpecialization].filter(Boolean).join(' · ');
  $('#analysis-overview').innerHTML = `
    <article class="panel analysis-verdict">
      <div class="analysis-verdict-top">
        <div class="analysis-identity">
          <div class="analysis-tags">
            <span class="analysis-badge ${isFno ? 'fno' : ''}">${isFno ? 'F&O STOCK' : 'CASH EQUITY'}</span>
            <span class="analysis-badge">${escapeHtml(instrument.instrumentKey ?? '—')}</span>
            <button id="analysis-pin-btn" type="button" class="pin-toggle ${isPinned(instrument.symbol) ? 'active' : ''}" data-pin-symbol="${escapeHtml(instrument.symbol)}" aria-pressed="${isPinned(instrument.symbol)}">${isPinned(instrument.symbol) ? '★ Pinned' : '☆ Pin stock'}</button>
          </div>
          <h2>${escapeHtml(instrument.symbol)} · ${escapeHtml(instrument.displayName)}</h2>
          <p>${escapeHtml(themeLine || 'NSE classified equity')}</p>
        </div>
        <div class="analysis-price-side">
          <div class="analysis-spot">
            <strong>${price(levels.spot)}</strong>
            <span class="${changeClass}">${changeText}</span>
          </div>
          <div class="signal-pill ${actionTone}">
            <span>SIGNAL</span>
            <strong>${escapeHtml(analysis.action)}</strong>
            <small>${escapeHtml(analysis.signalLabel)} · ${escapeHtml(analysis.confidence)}</small>
          </div>
        </div>
      </div>
      <p class="signal-explanation" style="margin:0">${escapeHtml(analysis.summary)}</p>
      <div class="analysis-levels">
        <article><span>20D EMA</span><strong>${levels.ema20 == null ? '—' : price(levels.ema20)}</strong></article>
        <article><span>SUPPORT REF</span><strong>${levels.support == null ? '—' : price(levels.support)}</strong></article>
        <article><span>RESISTANCE REF</span><strong>${levels.resistance == null ? '—' : price(levels.resistance)}</strong></article>
        <article><span>RSI (14)</span><strong>${levels.rsi14 == null ? '—' : number.format(levels.rsi14)}</strong></article>
        <article><span>VOLUME VS 20D</span><strong>${levels.volumeRatio == null ? '—' : `${number.format(levels.volumeRatio)}×`}</strong></article>
        <article><span>${isFno ? 'OPTION PCR' : '5D REL VS NIFTY'}</span><strong>${isFno ? (levels.pcr == null ? '—' : number.format(levels.pcr)) : (levels.relativeFive == null ? '—' : `${levels.relativeFive >= 0 ? '+' : ''}${levels.relativeFive.toFixed(2)}%`)}</strong></article>
      </div>
      <div class="analysis-factors">
        ${(analysis.factors ?? []).map((factor) => `<article class="analysis-factor-card ${factor.tone}"><span>${escapeHtml(factor.label)}</span><strong>${escapeHtml(factor.value)}</strong><p>${escapeHtml(factor.detail)}</p></article>`).join('')}
      </div>
      ${renderAnalysisChartSvg(history?.candles)}
    </article>`;
  bindAnalysisChart(history?.candles);
  $('#analysis-fundamentals-wrap').hidden = false;
  renderFundamentals(fundamentals, $('#analysis-fundamentals'));
  renderAnalysisOptions(options);
  if (state.activeView === 'analysis') $('#market-region').textContent = isFno ? 'INDIA / F&O' : 'INDIA / CASH';
}
async function loadStockAnalysis({ force = false } = {}) {
  const symbol = $('#analysis-symbol').value.trim().toUpperCase();
  if (!symbol) return toast('Enter a Cash or F&O stock symbol first.');
  const reqId = ++state.analysisReq;
  const expiry = $('#analysis-expiry').value;
  const type = $('#analysis-type').value;
  const period = $('#analysis-period').value;
  const path = `/api/analysis?symbol=${encodeURIComponent(symbol)}&expiry=${encodeURIComponent(expiry)}&type=${encodeURIComponent(type)}&period=${encodeURIComponent(period)}`;
  const hasCache = !force && Boolean(readSectionCache(path));
  const button = $('#load-analysis');
  if (!hasCache) {
    button.disabled = true; button.textContent = 'Analyzing…';
    $('#analysis-status').textContent = `Running live technical, momentum, fundamental${$('#analysis-expiry') ? ', and F&O option' : ''} analysis for ${symbol}…`;
  }
  const apply = (data) => {
    if (reqId !== state.analysisReq) return;
    state.analysis = data;
    renderStockAnalysis(data);
    $('#analysis-status').textContent = `${data.instrument.symbol} analyzed · ${data.isFno ? 'F&O (signals + fundamentals + option chain)' : 'Cash (signals + fundamentals)'} · updated ${formatTime(data.fetchedAt)}`;
  };
  try {
    const data = await cachedApi(path, { ttlMs: 15_000, staleMs: 300_000, force, onUpdate: apply });
    apply(data);
  } catch (error) {
    if (reqId !== state.analysisReq) return;
    $('#analysis-status').textContent = `Unable to analyze ${symbol}.`;
    toast(error.message);
  } finally {
    if (reqId === state.analysisReq) { button.disabled = false; button.textContent = 'Analyze'; }
  }
}
function renderAnalysisSuggestions() {
  const holder = $('#analysis-suggestions'); const input = $('#analysis-symbol');
  const suggestions = state.analysisSuggestions;
  holder.hidden = suggestions.length === 0;
  input.setAttribute('aria-expanded', String(suggestions.length > 0));
  holder.innerHTML = suggestions.map((row) => `<button type="button" role="option" data-analysis-symbol="${escapeHtml(row.symbol)}"><strong>${escapeHtml(row.symbol)}</strong><span>${escapeHtml(row.displayName)}</span><small>${escapeHtml(row.segment)}</small></button>`).join('');
  holder.querySelectorAll('[data-analysis-symbol]').forEach((button) => button.addEventListener('mousedown', (event) => {
    event.preventDefault(); $('#analysis-symbol').value = button.dataset.analysisSymbol; state.analysisSuggestions = []; renderAnalysisSuggestions(); loadStockAnalysis();
  }));
}
async function searchAnalysisSymbols(query) {
  const normalized = query.trim();
  if (!normalized) { state.analysisSuggestions = []; renderAnalysisSuggestions(); return; }
  try {
    const matches = await cachedApi(`/api/cash/symbols?q=${encodeURIComponent(normalized)}&limit=10`, { ttlMs: 120_000 });
    if ($('#analysis-symbol').value === query) { state.analysisSuggestions = matches; renderAnalysisSuggestions(); }
  } catch { state.analysisSuggestions = []; renderAnalysisSuggestions(); }
}
function newsDate(value) {
  return value ? new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '—';
}
function safeNewsLink(value) {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; }
}
function newsCard(article) {
  const link = safeNewsLink(article.articleLink);
  const title = escapeHtml(article.heading);
  return `<article class="news-card"><div class="news-card-meta"><span>${escapeHtml(article.symbol ?? 'MARKET')}</span><small>${escapeHtml(article.segment ?? 'NSE')} · ${newsDate(article.publishedAt)}</small></div><h2>${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noreferrer">${title}</a>` : title}</h2><p>${escapeHtml(article.summary || 'No summary supplied by the news source.')}</p><footer>${escapeHtml(article.displayName ?? article.instrumentKey)}${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noreferrer">Read article</a>` : ''}</footer></article>`;
}
function renderNews() {
  const status = state.newsStatus ?? {}; const running = status.status === 'running'; const complete = status.status === 'complete';
  $('#news-progress').textContent = running ? `Fetching batch ${status.currentBatch ?? '—'} · ${status.completedInstruments ?? 0}/${status.totalInstruments ?? 0} instruments · ${status.articles ?? 0} articles` : complete ? `${status.articles ?? 0} articles fetched across ${status.completedInstruments ?? 0} instruments` : status.status === 'failed' ? `News refresh failed: ${status.lastError ?? 'Unknown error'}` : 'No News refresh started';
  $('#news-updated').textContent = running ? `${status.completedRequests ?? 0}/${status.totalRequests ?? 0} API pages complete · paced at 45 requests/minute` : status.completedAt ? `Last refresh ${newsDate(status.completedAt)} · Upstox returns the last 7 days` : 'Stored articles remain available while the next refresh runs.';
  const button = $('#scan-news'); button.disabled = running; button.textContent = running ? 'Fetching news…' : 'Fetch 7d news';
  $('#rail-news-count').textContent = state.news.length || '—';
  $('#news-grid').innerHTML = state.news.length ? state.news.map(newsCard).join('') : `<p class="signals-empty">${running ? 'Collecting the latest seven-day headlines across mapped instruments…' : 'No stored articles yet. Fetch the universe to begin.'}</p>`;
}
async function loadNews({ force = false } = {}) {
  const query = $('#news-search')?.value.trim() ?? '';
  const path = `/api/news?limit=150&q=${encodeURIComponent(query)}`;
  const apply = (articles, status = state.newsStatus ?? {}) => {
    if (($('#news-search')?.value.trim() ?? '') !== query) return;
    if (state.newsStatus?.status === 'running' && status.status === 'complete') invalidateClientCache('/api/news');
    state.news = articles ?? []; state.newsStatus = status;
    const sig = JSON.stringify([query, status.status, status.completedInstruments, state.news.length, state.news[0]?.articleLink]);
    if (changedRender('news', sig)) renderNews();
  };
  try {
    const [articles, status] = await Promise.all([
      cachedApi(path, { ttlMs: 15_000, persist: query === '', force, onUpdate: (fresh) => apply(fresh, state.newsStatus ?? {}) }),
      api('/api/news/status')
    ]);
    apply(articles, status);
  } catch (error) { if (state.activeView === 'news') toast(`News service unavailable: ${error.message}`); }
}
async function startNewsScan() {
  try { await api('/api/news/scan', { method: 'POST' }); await loadNews(); } catch (error) { toast(error.message); }
}
function flowText(value) {
  if (!Number.isFinite(value)) return '—';
  return `${value >= 0 ? '+' : '−'}₹${number.format(Math.abs(value))} Cr`;
}
function flowClass(value) { return Number.isFinite(value) ? (value >= 0 ? 'positive' : 'negative') : ''; }
function fiiDiiDate(value) {
  return new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(`${value}T12:00:00+05:30`));
}
function renderFiiDiiChart(series) {
  const container = $('#fii-dii-chart');
  if (!series.length) { container.innerHTML = '<div class="fii-dii-empty">No institutional-flow records are stored yet.<br>Starting the first incremental sync…</div>'; return; }
  const width = 920; const height = 310; const left = 60; const right = 20; const top = 18; const bottom = 42;
  const plotWidth = width - left - right; const plotHeight = height - top - bottom; const baseline = top + plotHeight / 2;
  const values = series.flatMap((row) => [row.fiiNet, row.diiNet]).filter(Number.isFinite);
  const ceiling = Math.max(...values.map((value) => Math.abs(value)), 1);
  const bound = Math.ceil(ceiling / 500) * 500;
  const y = (value) => baseline - (value / bound) * (plotHeight / 2 - 8);
  const step = plotWidth / series.length; const bar = Math.max(1, Math.min(7, step * .31)); const labelEvery = Math.max(1, Math.ceil(series.length / 8));
  const grid = [-bound, -bound / 2, 0, bound / 2, bound].map((value) => {
    const py = y(value); return `<g><line class="${value === 0 ? 'fii-dii-zero' : 'fii-dii-grid'}" x1="${left}" x2="${width - right}" y1="${py}" y2="${py}"></line><text class="fii-dii-axis" x="${left - 8}" y="${py + 3}" text-anchor="end">${value === 0 ? '0' : `${value < 0 ? '−' : '+'}${number.format(Math.abs(value))}`}</text></g>`;
  }).join('');
  const bars = series.map((row, index) => {
    const x = left + step * (index + .5); const entries = [['fii', row.fiiNet, x - bar - 1], ['dii', row.diiNet, x + 1]];
    const label = index % labelEvery === 0 || index === series.length - 1 ? `<text class="fii-dii-axis" x="${x}" y="${height - 12}" text-anchor="middle">${escapeHtml(row.tradingDate.slice(5))}</text>` : '';
    return `${entries.map(([kind, value, bx]) => { if (!Number.isFinite(value)) return ''; const py = y(value); const by = value >= 0 ? py : baseline; const bh = Math.max(1, Math.abs(baseline - py)); const tone = value >= 0 ? `${kind}-positive` : 'negative'; return `<rect class="fii-dii-bar ${tone}" x="${bx}" y="${by}" width="${bar}" height="${bh}" rx="1"><title>${kind.toUpperCase()} · ${row.tradingDate} · ${flowText(value)}</title></rect>`; }).join('')}${label}`;
  }).join('');
  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily FII and DII net cash-market flows in crore rupees from 1 April 2026">${grid}${bars}<text class="fii-dii-axis" x="${left}" y="11">₹ crore · net buy / sell</text></svg>`;
}
function renderFiiDii() {
  const series = state.fiiDii; const status = state.fiiDiiStatus ?? {}; const running = status.status === 'running'; const latest = series.at(-1);
  const sum = (field) => series.reduce((total, row) => total + (Number.isFinite(row[field]) ? row[field] : 0), 0);
  $('#fii-latest-net').textContent = latest ? flowText(latest.fiiNet) : '—'; $('#fii-latest-net').className = flowClass(latest?.fiiNet);
  $('#dii-latest-net').textContent = latest ? flowText(latest.diiNet) : '—'; $('#dii-latest-net').className = flowClass(latest?.diiNet);
  $('#fii-latest-date').textContent = latest ? fiiDiiDate(latest.tradingDate) : 'NSE cash market'; $('#dii-latest-date').textContent = latest ? fiiDiiDate(latest.tradingDate) : 'NSE cash market';
  $('#fii-cumulative-net').textContent = series.length ? flowText(sum('fiiNet')) : '—'; $('#fii-cumulative-net').className = flowClass(sum('fiiNet'));
  $('#dii-cumulative-net').textContent = series.length ? flowText(sum('diiNet')) : '—'; $('#dii-cumulative-net').className = flowClass(sum('diiNet'));
  const button = $('#sync-fii-dii'); button.disabled = running; button.textContent = running ? 'Syncing data…' : 'Sync data';
  renderFiiDiiChart(series);
  const rows = series.slice(-12).reverse();
  $('#fii-dii-table').innerHTML = rows.length ? `<table><thead><tr><th>Date</th><th>FII buy</th><th>FII sell</th><th>FII net</th><th>DII buy</th><th>DII sell</th><th>DII net</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escapeHtml(fiiDiiDate(row.tradingDate))}</td><td>₹${number.format(row.fiiBuy ?? 0)}</td><td>₹${number.format(row.fiiSell ?? 0)}</td><td class="flow-${flowClass(row.fiiNet)}">${flowText(row.fiiNet)}</td><td>₹${number.format(row.diiBuy ?? 0)}</td><td>₹${number.format(row.diiSell ?? 0)}</td><td class="flow-${flowClass(row.diiNet)}">${flowText(row.diiNet)}</td></tr>`).join('')}</tbody></table>` : '<p class="signals-empty">The initial history will appear here after syncing.</p>';
}
async function loadFiiDii({ force = false } = {}) {
  const apply = (data, status = state.fiiDiiStatus ?? {}) => {
    if (state.fiiDiiStatus?.status === 'running' && status.status === 'complete') {
      invalidateClientCache('/api/data/fii-dii', '/api/data/breadth');
    }
    state.fiiDii = data?.series ?? []; state.fiiDiiStatus = status;
    const sig = JSON.stringify([status.status, state.fiiDii.length, state.fiiDii.at(-1)?.tradingDate, state.fiiDii.at(-1)?.fiiNet, state.fiiDii.at(-1)?.diiNet]);
    if (changedRender('fiiDii', sig)) renderFiiDii();
    if (!state.fiiDii.length && status.status === 'idle' && !state.fiiDiiStarted) { state.fiiDiiStarted = true; startFiiDiiSync(); }
  };
  try {
    const [data, status] = await Promise.all([
      cachedApi('/api/data/fii-dii', { ttlMs: 30_000, persist: true, force, onUpdate: (fresh) => apply(fresh, state.fiiDiiStatus ?? {}) }),
      api('/api/data/fii-dii/status')
    ]);
    apply(data, status);
  } catch (error) { if (state.activeView === 'data') toast(`FII/DII data service unavailable: ${error.message}`); }
}
async function startFiiDiiSync() {
  try { await api('/api/data/fii-dii/sync', { method: 'POST' }); await loadFiiDii(); } catch (error) { toast(error.message); }
}
function breadthGroupCard(item, rank) {
  const pct = item.breadthPct;
  const chg = Number(item.avgChangePct);
  const five = Number(item.avgFiveDayPct);
  const toneClass = (Number.isFinite(pct) && pct >= 55) || (Number.isFinite(chg) && chg >= 0.4)
    ? 'higher'
    : (Number.isFinite(pct) && pct <= 42) || (Number.isFinite(chg) && chg <= -0.4)
      ? 'declining'
      : 'building';
  const modeTag = state.breadthMode === 'sectors' ? 'SECTOR' : state.breadthMode === 'themes' ? 'THEME' : 'INDUSTRY';
  const stateLabel = toneClass === 'higher' ? 'STRONG BREADTH' : toneClass === 'declining' ? 'WEAK BREADTH' : 'MIXED BREADTH';
  const badgeText = Number.isFinite(chg) ? formatSignedPct(chg) : `${number.format(item.total ?? 0)} STK`;
  const leaders = (item.leaders ?? []).map((lead) => {
    const lChg = Number(lead.dayPct);
    const cls = Number.isFinite(lChg) ? (lChg >= 0 ? 'up' : 'down') : '';
    return `<button type="button" class="heat-leader ${cls}" data-analyze-symbol="${escapeHtml(lead.symbol)}" title="Analyze ${escapeHtml(lead.displayName ?? lead.symbol)}">${escapeHtml(lead.symbol)} ${Number.isFinite(lChg) ? `${lChg >= 0 ? '+' : ''}${lChg.toFixed(1)}%` : '—'}</button>`;
  }).join('');
  const pctClass = pct != null ? (pct >= 55 ? 'up' : pct <= 45 ? 'down' : '') : '';
  const chgClass = Number.isFinite(chg) ? (chg >= 0 ? 'up' : 'down') : '';
  const fiveClass = Number.isFinite(five) ? (five >= 0 ? 'up' : 'down') : '';
  return `<article class="cash-signal-card ${toneClass}" data-cash-drill="${escapeHtml(item.name)}" role="button" tabindex="0" title="Click to open ${escapeHtml(item.name)} stock cards"><span class="cash-signal-card-top"><span class="cash-signal-stage">${modeTag} · ${stateLabel}</span><span class="card-top-actions"><b>${escapeHtml(badgeText)}</b></span></span><span class="cash-signal-identity"><span><h3>${escapeHtml(item.name)}</h3><p class="cash-signal-company">${number.format(item.advancing ?? 0)} adv · ${number.format(item.declining ?? 0)} dec · ${number.format(item.total ?? 0)} stocks</p></span><span class="cash-signal-rank">#${String(rank + 1).padStart(2, '0')}</span></span><div class="cash-signal-theme"><span>Top movers</span>${leaders ? `<div class="heat-leaders">${leaders}</div>` : '<small>Awaiting live quote refresh</small>'}</div><span class="cash-signal-metrics"><span><small>GREEN%</small><strong class="${pctClass}">${pct == null ? '—' : `${number.format(pct)}%`}</strong></span><span><small>1D AVG</small><strong class="${chgClass}">${formatSignedPct(chg)}</strong></span><span><small>5D AVG</small><strong class="${fiveClass}">${formatSignedPct(five)}</strong></span><span><small>ADV/TOT</small><strong>${number.format(item.advancing ?? 0)}/${number.format(item.total ?? 0)}</strong></span></span><span class="cash-signal-footer"><span>${item.signalCount ? `${number.format(item.signalCount)} Cash signal${item.signalCount === 1 ? '' : 's'}` : `${number.format(item.priced ?? 0)} priced`}</span><span>Open stock cards →</span></span></article>`;
}
function breadthGroupList(data = state.breadth) {
  if (!data) return [];
  if (state.breadthMode === 'sectors') return data.sectors ?? [];
  if (state.breadthMode === 'themes') return data.themes ?? [];
  return data.industries ?? data.themes ?? [];
}
function findBreadthGroup(name, data = state.breadth) {
  if (!data || !name) return { list: [], index: -1, item: null, mode: state.breadthMode };
  const primary = breadthGroupList(data);
  const idx = primary.findIndex((item) => item.name === name);
  if (idx !== -1) return { list: primary, index: idx, item: primary[idx], mode: state.breadthMode };
  for (const [mode, arr] of [['industries', data.industries], ['themes', data.themes], ['sectors', data.sectors]]) {
    const pos = (arr ?? []).findIndex((item) => item.name === name);
    if (pos !== -1) return { list: arr, index: pos, item: arr[pos], mode };
  }
  return { list: primary, index: -1, item: null, mode: state.breadthMode };
}
function breadthStockCard(stock, rank) {
  const chg = Number(stock.dayPct);
  const five = Number(stock.fiveDayPct);
  const toneClass = Number.isFinite(chg)
    ? (chg > 0.05 ? 'higher' : chg < -0.05 ? 'declining' : 'building')
    : 'building';
  const stageLabel = stock.signal
    ? String(stock.signal).toUpperCase()
    : Number.isFinite(chg)
      ? (chg > 0.05 ? 'ADVANCING' : chg < -0.05 ? 'DECLINING' : 'FLAT')
      : 'EQUITY';
  const badgeText = Number.isFinite(chg) ? formatSignedPct(chg) : (stock.segment || 'CASH');
  const subPrimary = stock.businessTheme || stock.sector || 'NSE Equity';
  const subSecondary = stock.businessSpecialization || stock.industry || 'Cash equity';
  return `<article class="cash-signal-card ${toneClass}" data-copy-symbol="${escapeHtml(stock.symbol)}" role="button" tabindex="0" title="Click card to copy ${escapeHtml(stock.symbol)}"><span class="cash-signal-card-top"><span class="cash-signal-stage">${escapeHtml(stageLabel)}</span><span class="card-top-actions">${cardActionsHtml(stock.symbol, stock.exchangeToken)}<b>${escapeHtml(badgeText)}</b></span></span><span class="cash-signal-identity"><span><h3>${escapeHtml(stock.symbol)}</h3><p class="cash-signal-company">${escapeHtml(stock.displayName ?? stock.symbol)} · ${price(stock.lastPrice)}</p></span><span class="cash-signal-rank">#${String(rank + 1).padStart(2, '0')}</span></span><span class="cash-signal-theme"><span>${escapeHtml(subPrimary)}</span><small>${escapeHtml(subSecondary)}</small></span><span class="cash-signal-metrics"><span><small>PRICE</small><strong>${price(stock.lastPrice)}</strong></span><span><small>1D%</small><strong class="${chg >= 0 ? 'up' : 'down'}">${formatSignedPct(chg)}</strong></span><span><small>5D%</small><strong class="${five >= 0 ? 'up' : 'down'}">${formatSignedPct(five)}</strong></span><span><small>SEGMENT</small><strong>${escapeHtml(stock.segment ?? 'CASH')}</strong></span></span><span class="cash-signal-footer"><span>${escapeHtml(stock.industry ?? stock.sector ?? '—')}</span><span>Click card to copy · Analyse</span></span></article>`;
}
async function openIndustryView(groupName, { direction = null, updateHash = true } = {}) {
  state.breadthSelectedGroup = groupName;
  openView(`industry/${encodeURIComponent(groupName)}`, { updateHash });
  if (direction) {
    const grid = $('#industry-stock-grid');
    if (grid) {
      grid.classList.remove('slide-next', 'slide-prev');
      void grid.offsetWidth;
      grid.classList.add(direction > 0 ? 'slide-next' : 'slide-prev');
    }
  }
}
function stepIndustryGroup(delta) {
  const { list, index } = findBreadthGroup(state.breadthSelectedGroup);
  if (!list.length) return;
  if (index === -1) { openIndustryView(list[0].name, { direction: delta }); return; }
  const nextIdx = index + delta;
  if (nextIdx < 0) {
    openView('data');
    return;
  }
  if (nextIdx < list.length) {
    openIndustryView(list[nextIdx].name, { direction: delta });
  }
}
async function loadIndustryView() {
  if (!state.breadth?.industries) {
    await loadBreadthHeatmap();
  }
  const groupName = state.breadthSelectedGroup || breadthGroupList()[0]?.name || '';
  if (!groupName) {
    renderIndustryPage({ stocks: [] });
    return;
  }
  state.breadthSelectedGroup = groupName;
  const found = findBreadthGroup(groupName);
  if (found.item && Array.isArray(found.item.stocks)) {
    renderIndustryPage({ ...found, stocks: found.item.stocks });
    return;
  }
  // Fallback if backend process has not yet restarted with per-industry stocks array
  try {
    const search = await api(`/api/cash/search?q=${encodeURIComponent(groupName)}&limit=60`);
    const fallbackStocks = (search.results ?? []).map((r) => ({
      symbol: r.symbol,
      displayName: r.display_name ?? r.displayName,
      sector: r.sector,
      industry: r.industry,
      businessTheme: r.business_theme ?? r.businessTheme,
      businessSpecialization: r.business_specialization ?? r.businessSpecialization,
      segment: r.segment ?? 'CASH',
      exchangeToken: r.exchange_token ?? r.exchangeToken ?? null,
      lastPrice: null,
      dayPct: null,
      fiveDayPct: null,
      signal: null
    }));
    renderIndustryPage({ ...found, stocks: fallbackStocks });
  } catch {
    renderIndustryPage({ ...found, stocks: [] });
  }
}
function renderIndustryPage({ list = [], index = -1, item = null, mode = state.breadthMode, stocks = [] } = {}) {
  const title = item?.name || state.breadthSelectedGroup || 'Industry';
  const modeTitle = mode === 'sectors' ? 'SECTOR STOCKS' : mode === 'themes' ? 'BUSINESS THEME STOCKS' : 'INDUSTRY STOCKS';
  $('#industry-page-kicker').textContent = modeTitle;
  $('#industry-page-title').textContent = title;
  $('#industry-board-title').textContent = `${title} · Cash-Style Stock Cards`;
  $('#workspace-label').textContent = title;
  const chg = item?.avgChangePct;
  const metaParts = [
    item?.breadthPct != null ? `${number.format(item.breadthPct)}% green (${item.advancing}/${item.priced})` : null,
    chg != null ? `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% avg 1D` : null,
    'Swipe left/right to switch back & forth'
  ].filter(Boolean);
  $('#industry-page-meta').textContent = metaParts.join(' · ');
  $('#industry-stock-count').textContent = `${number.format(stocks.length)} STOCKS`;
  $('#industry-pos-pill').textContent = list.length && index !== -1 ? `${index + 1} / ${list.length}` : '—';
  const prevBtn = $('#industry-prev-btn');
  const nextBtn = $('#industry-next-btn');
  if (prevBtn) prevBtn.textContent = index <= 0 ? '‹ Data' : '‹ Prev';
  if (nextBtn) nextBtn.disabled = index === -1 || index >= list.length - 1;
  $('#industry-stock-grid').innerHTML = stocks.length
    ? stocks.map((stock, idx) => breadthStockCard(stock, idx)).join('')
    : '<p class="signals-empty">No stocks matched this industry yet. Restart the server or run a quote refresh.</p>';
}
function renderBreadthHeatmap() {
  const data = state.breadth;
  if (!data) return;
  const mb = data.marketBreadth ?? {};
  const inst = data.institutionalContext ?? {};
  const regime = $('#breadth-regime');
  if (regime) {
    regime.className = `regime-pill ${inst.tone ?? ''}`;
    regime.textContent = `${inst.regime ?? 'Institutional context'}${inst.combined5dNet == null ? '' : ` · 5D Inst. ${flowText(inst.combined5dNet)}`}`;
  }
  const kpis = $('#breadth-kpis');
  if (kpis) {
    const breadthClass = (mb.breadthPct ?? 50) >= 55 ? 'up' : (mb.breadthPct ?? 50) <= 45 ? 'down' : '';
    kpis.innerHTML = `
      <article><span>UNIVERSE BREADTH</span><strong class="${breadthClass}">${mb.breadthPct == null ? '—' : `${number.format(mb.breadthPct)}%`}</strong><small>${number.format(mb.advancing ?? 0)} adv · ${number.format(mb.declining ?? 0)} dec</small></article>
      <article><span>MEDIAN STOCK 1D</span><strong class="${(mb.medianChangePct ?? 0) >= 0 ? 'up' : 'down'}">${mb.medianChangePct == null ? '—' : `${mb.medianChangePct >= 0 ? '+' : ''}${mb.medianChangePct.toFixed(2)}%`}</strong><small>${number.format(mb.priced ?? 0)} priced equities</small></article>
      <article><span>CASH SIGNALS ACTIVE</span><strong>${number.format(mb.momentumNowCount ?? 0)} BTST · ${number.format(mb.momentumBuildingCount ?? 0)} Swing</strong><small>Stored scan queue</small></article>
      <article><span>5D FII / DII NET</span><strong>${inst.fii5dNet == null ? '—' : flowText(inst.fii5dNet)}</strong><small>DII 5D: ${inst.dii5dNet == null ? '—' : flowText(inst.dii5dNet)}</small></article>
    `;
  }
  const list = breadthGroupList(data);
  const container = $('#breadth-heatmap');
  if (!container) return;
  container.innerHTML = list.length ? list.map((item, idx) => breadthGroupCard(item, idx)).join('') : '<p class="signals-empty">No breadth metrics available yet. Refresh quotes to populate price breadth.</p>';
  if (state.activeView === 'industry' && state.breadthSelectedGroup) {
    const found = findBreadthGroup(state.breadthSelectedGroup, data);
    if (found.item && Array.isArray(found.item.stocks)) renderIndustryPage({ ...found, stocks: found.item.stocks });
  }
}
async function loadBreadthHeatmap({ force = false } = {}) {
  const apply = (data) => {
    if (!data) return;
    state.breadth = data;
    const sig = JSON.stringify([state.breadthMode, data.marketBreadth, data.institutionalContext?.latestDate, data.industries?.length, data.themes?.length, data.themes?.[0]?.avgChangePct]);
    if (changedRender('breadth', sig)) renderBreadthHeatmap();
  };
  try {
    const data = await cachedApi('/api/data/breadth', { ttlMs: 25_000, persist: true, force, onUpdate: apply });
    apply(data);
  } catch (error) {
    if (state.activeView === 'data' || state.activeView === 'industry') toast(`Market breadth unavailable: ${error.message}`);
  }
}
const strategyNames = {
  CASH_SWING_CONSOLIDATION: '1. Swing — Base Breakout',
  CASH_BTST_BREAKOUT: '2. BTST — Strong Close',
  CASH_EMA_PULLBACK: '3. Pullback Buy',
  CASH_BREAKOUT_RETEST: 'Legacy · Breakout Retest',
  CASH_MOMENTUM_NOW: 'Cash · Momentum now',
  CASH_MOMENTUM_BUILDING: 'Cash · Momentum building',
  FNO_COMBINED: 'FnO · Combined',
  FNO_BTST: 'FnO · BTST watch'
};
function formatSignedPct(value) {
  if (!Number.isFinite(value)) return '—';
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}
function renderBacktestReport() {
  const ov = state.signalHistory?.overall;
  const grid = $('#backtest-summary-grid');
  if (!grid) return;
  if (!ov || !ov.totalSignals) {
    grid.innerHTML = '';
    return;
  }
  const wrClass = (ov.winRateCloseToLatest ?? 0) >= 55 ? 'up' : (ov.winRateCloseToLatest ?? 100) < 45 ? 'down' : '';
  const avgClass = (ov.avgCloseToLatest ?? 0) >= 0 ? 'up' : 'down';
  const modeLabel = state.backtestMode === 'fno' ? 'FnO Signals Track Record' : 'Cash Signals Track Record';
  const activeDates = state.signalHistory?.dayGroups?.length ?? 0;
  const r10 = ov.rule10_7 ?? {};
  const r10Class = (r10.avgReturn ?? 0) >= 0 ? 'up' : 'down';
  grid.innerHTML = `
    <article class="backtest-card" style="grid-column:1 / -1">
      <div class="backtest-card-top">
        <div><p class="kicker">DAY CLOSE → TODAY CLOSE (${escapeHtml(ov.latestDate ?? 'LATEST')})</p><h2>${modeLabel}</h2></div>
        <span class="count-pill">${number.format(ov.totalSignals)} LOGGED · ${number.format(activeDates)} SESSIONS</span>
      </div>
      <div class="backtest-metrics">
        <article><span>HIT RATE (CLOSE → TODAY)</span><strong class="${wrClass}">${ov.winRateCloseToLatest == null ? 'Pending' : `${number.format(ov.winRateCloseToLatest)}% (${ov.wins}/${ov.evaluated})`}</strong></article>
        <article><span>AVG RETURN (CLOSE → TODAY)</span><strong class="${avgClass}">${ov.avgCloseToLatest == null ? 'Pending' : formatSignedPct(ov.avgCloseToLatest)}</strong></article>
        <article><span>+10% TGT / -7% SL (&gt;3% GAP SKIP)</span><strong class="${r10Class}">${r10.evaluated ? `${r10.targets}T / ${r10.stops}S · ${formatSignedPct(r10.avgReturn)}` : 'Pending'}</strong></article>
        <article><span>BEST / WORST PICK</span><strong>${ov.bestTrade ? `<button type="button" class="pick-link up" data-analyze-symbol="${escapeHtml(ov.bestTrade.symbol)}">${escapeHtml(ov.bestTrade.symbol)} ${formatSignedPct(ov.bestTrade.retLatest)}</button>` : '—'} · ${ov.worstTrade ? `<button type="button" class="pick-link down" data-analyze-symbol="${escapeHtml(ov.worstTrade.symbol)}">${escapeHtml(ov.worstTrade.symbol)} ${formatSignedPct(ov.worstTrade.retLatest)}</button>` : '—'}</strong></article>
      </div>
    </article>
  `;
}
const STRATEGY_DISPLAY_ORDER = [
  'CASH_SWING_CONSOLIDATION',
  'CASH_BTST_BREAKOUT',
  'CASH_EMA_PULLBACK',
  'CASH_BREAKOUT_RETEST',
  'CASH_MOMENTUM_NOW',
  'CASH_MOMENTUM_BUILDING',
  'FNO_COMBINED',
  'FNO_BTST'
];
function renderSignalHistory() {
  const data = state.signalHistory;
  renderBacktestReport();
  if (!data) return;
  const summaries = (data.summaries ?? []).slice().sort((a, b) => {
    const ia = STRATEGY_DISPLAY_ORDER.indexOf(a.strategy);
    const ib = STRATEGY_DISPLAY_ORDER.indexOf(b.strategy);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  $('#history-summary-grid').innerHTML = summaries.map((s) => {
    const closeStat = s.latest ?? {};
    const wrClass = (closeStat.winRate ?? 0) >= 55 ? 'up' : (closeStat.winRate ?? 100) < 45 ? 'down' : '';
    const avgClass = (closeStat.avgReturn ?? 0) >= 0 ? 'up' : 'down';
    return `
      <article class="history-summary-card">
        <div class="history-card-head">
          <small>${escapeHtml(strategyNames[s.strategy] ?? s.strategy)}</small>
          <span class="history-card-pill">${number.format(s.totalSignals)} logged</span>
        </div>
        <div class="history-card-kpi">
          <strong class="${wrClass}">${closeStat.winRate == null ? 'Pending' : `${number.format(closeStat.winRate)}% win`}</strong>
          <span class="${avgClass}">${closeStat.avgReturn == null ? '' : formatSignedPct(closeStat.avgReturn)}</span>
        </div>
        <div class="history-card-foot">
          <span>+1D ${s.oneDay?.winRate == null ? '—' : `${number.format(s.oneDay.winRate)}%`}</span>
          <span>· +3D ${s.threeDay?.winRate == null ? '—' : `${number.format(s.threeDay.winRate)}%`}</span>
          <span>· +5D ${s.fiveDay?.winRate == null ? '—' : `${number.format(s.fiveDay.winRate)}%`}</span>
          <span>· +10/-7 ${s.rule10_7?.evaluated ? `${s.rule10_7.targets}T/${s.rule10_7.stops}S` : '—'}</span>
        </div>
      </article>
    `;
  }).join('');
  const dayGroups = data.dayGroups ?? [];
  const visibleDayGroups = state.historyShowAllDays || dayGroups.length <= 25 ? dayGroups : dayGroups.slice(0, 25);
  const badge = (ret, hit) => ret == null ? '<span class="hit-badge pending">Pending</span>' : `<span class="hit-badge ${hit ? 'win' : 'loss'}">${formatSignedPct(ret)}</span>`;
  const renderTrail = (dailyReturns = []) => {
    if (!dailyReturns.length) return '<span class="hit-badge pending">Awaiting next session</span>';
    return `<div class="daily-trail">${dailyReturns.map((d) => {
      const val = d.closeToClosePct ?? d.openToClosePct;
      const cls = val == null ? '' : val > 0 ? 'win' : val < 0 ? 'loss' : '';
      return `<span class="daily-pill ${cls}" title="${escapeHtml(d.date)} · Close ${price(d.close)}${d.closeToClosePct == null ? '' : ` · Day Close→Close ${formatSignedPct(d.closeToClosePct)}`}${d.openToClosePct == null ? '' : ` · Next Open→Close ${formatSignedPct(d.openToClosePct)}`}">D${d.dayNum}${d.live ? '*' : ''} ${val == null ? '—' : formatSignedPct(val)}</span>`;
    }).join('')}</div>`;
  };
  const moreToggleHtml = dayGroups.length > 25
    ? `<div class="history-more-wrap"><button type="button" class="expand-day-btn" data-show-all-days="1">${state.historyShowAllDays ? 'Collapse to latest 25 sessions' : `Show older sessions (${dayGroups.length - 25} more dates)`}</button></div>`
    : '';
  $('#signal-history-table').innerHTML = visibleDayGroups.length ? `${visibleDayGroups.map((group) => {
    const isExpanded = state.historyExpandedDates.has(group.sessionDate);
    const toggleLabel = isExpanded ? `Collapse to Top ${data.perDay ?? 20}` : `Show all ${number.format(group.totalSignals)}`;
    const wrClass = (group.winRateCloseToLatest ?? 0) >= 55 ? 'up' : (group.winRateCloseToLatest ?? 100) < 45 ? 'down' : '';
    const avgClass = (group.avgCloseToLatest ?? 0) >= 0 ? 'up' : 'down';
    return `
      <div class="history-day-group">
        <div class="history-day-head">
          <div class="history-day-title">
            <strong>${escapeHtml(group.sessionDate)}</strong>
            <span class="count-pill">Showing ${number.format(group.shownCount)} of ${number.format(group.totalSignals)}</span>
          </div>
          <div class="history-day-meta">
            <span>Day Close → Today (${escapeHtml(group.latestDate ?? '—')}): <strong class="${wrClass}">${group.winRateCloseToLatest == null ? 'Pending' : `${number.format(group.winRateCloseToLatest)}% win`}</strong> · Avg <strong class="${avgClass}">${formatSignedPct(group.avgCloseToLatest)}</strong></span>
            ${(group.hasMore || isExpanded) ? `<button type="button" class="expand-day-btn" data-expand-date="${escapeHtml(group.sessionDate)}">${toggleLabel}</button>` : ''}
          </div>
        </div>
        <div class="backtest-table-wrap">
          <table>
            <thead><tr><th>#</th><th>Symbol</th><th>Strategy</th><th>Score</th><th>Day Close</th><th>Today Close</th><th>Close → Today %</th><th>Next Open → Today</th><th>Rule (+10%/-7%)</th><th>Daily Close Track</th></tr></thead>
            <tbody>${group.rows.map((r, idx) => {
              const ruleCell = r.rule10_7Outcome === 'TARGET_10'
                ? '<span class="hit-badge win">+10% TGT</span>'
                : r.rule10_7Outcome === 'STOP_7'
                  ? `<span class="hit-badge loss">${formatSignedPct(r.rule10_7Return)} SL</span>`
                  : r.rule10_7Outcome === 'SKIP_GAP'
                    ? '<span class="hit-badge pending">SKIP &gt;3% GAP</span>'
                    : r.rule10_7Outcome === 'OPEN'
                      ? badge(r.rule10_7Return, (r.rule10_7Return ?? 0) > 0)
                      : '<span class="hit-badge pending">Pending</span>';
              return `<tr><td>${idx + 1}</td><td><button type="button" class="backtest-symbol-btn" data-analyze-symbol="${escapeHtml(r.symbol)}">${escapeHtml(r.symbol)}</button></td><td>${escapeHtml(strategyNames[r.strategy] ?? r.strategy)}</td><td>${r.rankScore != null ? `${Math.round(r.rankScore)}pt` : `${r.score ?? '—'}`}</td><td>${price(r.dayClose ?? r.entryPrice)}<small class="cell-sub">${escapeHtml(r.sessionDate)}</small></td><td>${price(r.latestClose ?? r.latestPrice)}<small class="cell-sub">${escapeHtml(r.latestDate ?? '')}</small></td><td>${badge(r.retLatest, r.hitLatest)}</td><td>${r.nextDayOpen == null ? '<span class="hit-badge pending">Pending</span>' : `${badge(r.retOpenToLatest, r.hitOpenToLatest)}<small class="cell-sub">Open ${price(r.nextDayOpen)}</small>`}</td><td>${ruleCell}</td><td>${renderTrail(r.dailyReturns)}</td></tr>`;
            }).join('')}</tbody>
          </table>
        </div>
      </div>
    `;
  }).join('')}${moreToggleHtml}` : '<p class="signals-empty">No signals in log yet. Click Backtest to log (from 01/12/2026) or Snapshot today.</p>';
}
async function loadSignalBacktest() {
  const button = $('#run-backtest');
  const reqId = ++state.backtestReq;
  if (button) { button.disabled = true; button.textContent = 'Backtesting…'; }
  try {
    const fromDate = $('#backtest-from-date')?.value || '2026-12-01';
    const res = await api('/api/signals/backtest', {
      method: 'POST',
      body: JSON.stringify({ mode: state.backtestMode, fromDate })
    });
    if (reqId !== state.backtestReq) return;
    toast(`Backtested ${res.sessionsTested ?? 0} sessions from ${fromDate} — saved ${number.format(res.saved ?? 0)} signals to log.`);
    state.historyExpandedDates.clear();
    state.historyShowAllDays = false;
    await loadSignalHistory();
  } catch (error) {
    if (reqId === state.backtestReq && state.activeView === 'backtest') toast(`Backtest unavailable: ${error.message}`);
  } finally {
    if (reqId === state.backtestReq && button) { button.disabled = false; button.textContent = 'Backtest to log'; }
  }
}
async function loadSignalHistory({ force = false } = {}) {
  const reqId = ++state.historyReq;
  const strategy = $('#history-strategy-filter')?.value ?? 'cash';
  const expandDates = [...state.historyExpandedDates].join(',');
  const path = `/api/signals/history?strategy=${encodeURIComponent(strategy)}&perDay=20${expandDates ? `&expandDates=${encodeURIComponent(expandDates)}` : ''}`;
  const apply = (data) => {
    if (reqId !== state.historyReq || !data) return;
    state.signalHistory = data;
    const sig = JSON.stringify([strategy, data.totalLogged, data.overall?.rule10_7?.evaluated, expandDates, (data.dayGroups ?? []).map((g) => `${g.sessionDate}:${g.shownCount}:${g.avgOpenToLatest}:${g.latestDate}`)]);
    if (changedRender('signalHistory', sig)) renderSignalHistory();
  };
  try {
    const data = await cachedApi(path, { ttlMs: 15_000, persist: strategy === 'cash' && !expandDates, force, onUpdate: apply });
    apply(data);
  } catch (error) {
    if (reqId === state.historyReq && state.activeView === 'backtest') toast(`Signal history unavailable: ${error.message}`);
  }
}
async function loadBacktestView() {
  const filter = $('#history-strategy-filter');
  if (filter) {
    const isFnoFilter = ['fno', 'FNO_COMBINED', 'FNO_BTST'].includes(filter.value);
    if (state.backtestMode === 'cash' && isFnoFilter) filter.value = 'cash';
    if (state.backtestMode === 'fno' && !isFnoFilter) filter.value = 'fno';
  }
  await Promise.all([
    loadSignalHistory(),
    Promise.resolve(renderBacktestReport())
  ]);
}
async function snapshotSignalsNow() {
  const button = $('#snapshot-signals-now');
  button.disabled = true; button.textContent = 'Snapshotting…';
  try {
    const res = await api('/api/signals/history/snapshot', { method: 'POST' });
    toast(`Saved ${number.format(res.saved)} signal snapshots for ${res.sessionDate}.`);
    await loadSignalHistory();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false; button.textContent = 'Snapshot today';
  }
}
async function clearSignalHistoryLog() {
  const button = $('#clear-signal-history');
  if (button) { button.disabled = true; button.textContent = 'Clearing…'; }
  try {
    const res = await api('/api/signals/history', { method: 'DELETE' });
    state.backtest = null;
    state.historyExpandedDates.clear();
    state.historyShowAllDays = false;
    renderBacktestReport();
    toast(`Cleared Hit-Rate & ${number.format(res.deleted ?? 0)} logged signals.`);
    await loadSignalHistory();
  } catch (error) {
    toast(error.message);
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Clear log'; }
  }
}
async function loadCashSummary({ force = false } = {}) {
  const apply = (summary) => {
    if (!summary) return;
    state.cashSummary = summary; state.cashLoaded = true;
    const sig = JSON.stringify([summary.total, summary.fnoTotal, summary.themes]);
    if (!changedRender('cashSummary', sig)) return;
    $('#cash-universe-count').textContent = `${number.format(summary.total)} EQUITIES · ${number.format(summary.fnoTotal)} F&O`;
    $('#cash-theme-chips').innerHTML = summary.themes.map(cashThemeChip).join('');
    document.querySelectorAll('[data-cash-query]').forEach((button) => button.addEventListener('click', () => {
      $('#cash-search').value = button.dataset.cashQuery; searchCash(button.dataset.cashQuery);
    }));
  };
  try {
    const summary = await cachedApi('/api/cash/summary', { ttlMs: 60_000, persist: true, force, onUpdate: apply });
    apply(summary);
  } catch (error) { toast(`Cash universe unavailable: ${error.message}`); }
}
async function searchCash(query) {
  state.cashQuery = query;
  const normalized = query.trim();
  if (!normalized) { state.cashResults = []; state.cashTreeOpen = new Map(); renderCashResults(); return; }
  const apply = (response) => {
    if (state.cashQuery !== query) return;
    state.cashResults = response?.results ?? []; state.cashTreeOpen = new Map(); renderCashResults();
  };
  try {
    const response = await cachedApi(`/api/cash/search?q=${encodeURIComponent(normalized)}&limit=40`, { ttlMs: 30_000, staleMs: 300_000, onUpdate: apply });
    apply(response);
  } catch (error) { toast(`Cash search unavailable: ${error.message}`); }
}
async function copySymbol(symbol, element) {
  if (!symbol) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(symbol);
    } else {
      const input = document.createElement('textarea');
      input.value = symbol;
      input.setAttribute('readonly', '');
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }
    element?.classList.add('copied');
    setTimeout(() => element?.classList.remove('copied'), 900);
    toast(`Copied ${symbol}`);
  } catch {
    toast(`Unable to copy ${symbol}`);
  }
}
function upstoxChartUrl(symbol, exchangeToken) {
  if (exchangeToken) return `https://tv.upstox.com/trading-terminal/charts/${encodeURIComponent(`NSE_EQ|${exchangeToken}`)}?isFromPW3=true`;
  if (IS_DEMO_MODE && symbol) return `https://www.tradingview.com/symbols/NSE-${encodeURIComponent(symbol)}/`;
  return symbol ? `/api/chart?symbol=${encodeURIComponent(symbol)}` : null;
}
function cardActionsHtml(symbol, exchangeToken = null, { allowAnalyze = true, allowChart = true } = {}) {
  const url = allowChart ? upstoxChartUrl(symbol, exchangeToken) : null;
  const chart = url ? `<a class="card-action-link chart" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open Upstox chart for ${escapeHtml(symbol)}">Chart</a>` : '';
  const analyse = allowAnalyze && symbol ? `<button type="button" class="card-action-link" data-analyze-symbol="${escapeHtml(symbol)}" title="Open Analysis for ${escapeHtml(symbol)}">Analyse</button>` : '';
  return `${pinButtonHtml(symbol)}${chart}${analyse}`;
}
function cashSignalCard(row, rank) {
  const daily = Number(row.dailyChange);
  const fiveDay = Number(row.fiveDayReturn);
  const twentyDay = Number(row.twentyDayReturn ?? row.tenDayReturn);
  const key = row.strategyKey ?? (row.signal === 'Momentum now' || row.signal?.startsWith('BTST') ? 'BTST' : row.signal?.startsWith('Pullback') ? 'TREND' : 'SWING');
  const isBreakout = key === 'SWING' || key === 'BTST';
  const theme = row.businessTheme || 'Unclassified theme';
  const percent = (value) => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(2)}%` : '—';
  const badgeMap = {
    SWING: 'SWING · BASE BREAKOUT',
    BTST: 'BTST · STRONG CLOSE (1D)',
    TREND: 'PULLBACK BUY · EMA20 DIP'
  };
  const specialization = row.businessSpecialization || 'Cash equity';
  const setupLabel = badgeMap[key] ?? row.signal;
  const footLeft = row.closePosition != null ? `Close ${Math.round(row.closePosition)}% · ${row.rsi14 != null ? `RSI ${number.format(row.rsi14)}` : `SL ${row.stopLoss ? price(row.stopLoss) : '—'}`}` : 'Setup verified';
  return `<article class="cash-signal-card ${isBreakout ? 'higher' : 'building'}" data-copy-symbol="${escapeHtml(row.symbol)}" role="button" tabindex="0" title="Click card to copy ${escapeHtml(row.symbol)}"><span class="cash-signal-card-top"><span class="cash-signal-stage">${escapeHtml(setupLabel)}</span><span class="card-top-actions">${cardActionsHtml(row.symbol, row.exchangeToken)}<b>${row.rankScore != null ? `${Math.round(row.rankScore)}pt` : `${row.score}/5`}</b></span></span><span class="cash-signal-identity"><span><h3>${escapeHtml(row.symbol)}</h3><p class="cash-signal-company">${escapeHtml(row.displayName)} · ${price(row.close)}</p></span><span class="cash-signal-rank">#${String(rank + 1).padStart(2, '0')}</span></span><span class="cash-signal-theme"><span>${escapeHtml(theme)}</span><small>${escapeHtml(specialization)}</small></span><span class="cash-signal-metrics"><span><small>1D%</small><strong class="${daily >= 0 ? 'up' : 'down'}">${percent(daily)}</strong></span><span><small>RVOL</small><strong>${row.volumeRatio == null ? '—' : `${number.format(row.volumeRatio)}×`}</strong></span><span><small>5D%</small><strong class="${fiveDay >= 0 ? 'up' : 'down'}">${percent(fiveDay)}</strong></span><span><small>20D%</small><strong class="${twentyDay >= 0 ? 'up' : 'down'}">${percent(twentyDay)}</strong></span></span><span class="cash-signal-footer"><span>${escapeHtml(footLeft)}</span><span>${row.score}/5 aligned · Check results</span></span></article>`;
}
function renderCashSignals() {
  const status = state.cashSignalStatus ?? {};
  const scan = status.scan ?? (status.mode === 'scan' ? status : {});
  const history = status.history ?? (status.mode === 'history' ? status : {});
  const scanRunning = scan.status === 'running'; const scanQueued = scan.status === 'queued'; const scanComplete = scan.status === 'complete';
  const historyBusy = history.status === 'running' || history.status === 'queued';
  const mappedCount = scan.mapped || history.mapped || status.mapped || 0;
  const totalCount = scan.total || history.total || status.total || 0;
  const mapped = `${mappedCount}/${totalCount} symbols mapped`;
  const unresolved = history.unmatched ? ` · ${history.unmatched} unmatched` : '';
  const quoteProgress = `${number.format(scan.quotesReceived ?? 0)}/${number.format(scan.quotesRequested ?? 0)} live quotes`;
  $('#cash-signal-progress').textContent = scanRunning ? `${scan.phase ?? 'Refreshing market snapshot'} · ${quoteProgress}` : scanQueued ? 'Preparing fast market scan' : scan.status === 'failed' ? `Scan failed: ${scan.lastError ?? 'Unknown error'}` : scanComplete ? `${scan.phase} · ${scan.succeeded ?? 0} selected${historyBusy ? ` · caching ${number.format(history.cached ?? 0)}/${number.format(mappedCount)} histories` : ''}` : historyBusy ? `Caching daily histories · ${number.format(history.cached ?? 0)}/${number.format(mappedCount)}` : state.cashSignals.length ? 'Stored Cash picks · Refresh for a new snapshot' : 'Ready — 0 active signals (Score ≥ 50 filter)';
  $('#cash-signal-updated').textContent = scanRunning ? `${scan.levelsCached ?? 0} cached levels · ${scan.levelsRebuilt ?? 0} levels rebuilt · ${scan.quoteBatches ?? 0} bulk quote batches` : historyBusy ? `${mapped}${unresolved} · ${history.fetched ?? 0} histories fetched · fast scan stays active` : scan.completedAt ? `Updated ${formatTime(scan.completedAt)} · ${scan.historyReady ?? 0} stored levels · ${quoteProgress}` : 'Precomputed daily levels · 3 bulk quote calls';
  const button = $('#scan-cash-signals'); button.disabled = scanRunning || scanQueued; button.textContent = scanRunning ? 'Refreshing snapshots…' : scanQueued ? 'Preparing scan…' : 'Refresh Cash signals';
  const swingRows = state.cashSignals.filter((row) => (row.strategyKey === 'SWING') || row.signal === 'Momentum building');
  const btstRows = state.cashSignals.filter((row) => (row.strategyKey === 'BTST') || row.signal === 'Momentum now');
  const trendRows = state.cashSignals.filter((row) => row.strategyKey === 'TREND');
  $('#cash-signal-count').textContent = `${state.cashSignals.length} SIGNALS`;
  $('#rail-cash-signal-count').textContent = String(state.cashSignals.length);
  $('#cash-signal-subtitle').textContent = scanRunning ? 'Evaluating all 3 Cash strategies against bulk quotes…' : 'Non-duplicate setups across Swing Base Breakout, BTST Strong Close, and Pullback Buy.';
  const group = (title, rows, kind) => rows.length ? `<section class="cash-signal-group ${kind}"><div class="cash-signal-group-heading"><div><h3>${title}</h3></div><span>${rows.length} selected</span></div><div class="cash-signal-grid">${rows.map(cashSignalCard).join('')}</div></section>` : '';
  const html = [
    group('1. Swing — Base Breakout', swingRows, 'now'),
    group('2. BTST — Strong Close', btstRows, 'now'),
    group('3. Pullback Buy — EMA Dip & Retest', trendRows, 'building')
  ].filter(Boolean).join('');
  $('#cash-signal-grid').innerHTML = html || `<p class="signals-empty">${scanRunning || scanQueued ? 'Refreshing full-universe quotes against 3 Cash strategy gates…' : historyBusy ? 'Building the local daily-candle cache across the Cash universe…' : 'No stocks qualified across the 3 Cash strategies today (empty results allowed).'}</p>`;
}
async function loadCashSignals({ force = false } = {}) {
  const validSignals = new Set(['Swing — Base Breakout', 'BTST — Strong Close', 'Pullback Buy — EMA Dip & Retest', 'BTST — Momentum Breakout', 'Swing — Consolidation Breakout', 'Ride the Trend — EMA Pullback', 'Momentum now', 'Momentum building']);
  const apply = (signals, status = state.cashSignalStatus ?? {}) => {
    const prevScan = state.cashSignalStatus?.scan?.status ?? state.cashSignalStatus?.status;
    const nextScan = status.scan?.status ?? status.status;
    if (['running', 'queued'].includes(prevScan) && nextScan === 'complete') {
      invalidateClientCache('/api/cash/signals', '/api/cash/strategies', '/api/data/breadth', '/api/watchlist');
    }
    state.cashSignals = (signals ?? []).filter((signal) => validSignals.has(signal.signal));
    state.cashSignalStatus = status;
    const sig = JSON.stringify([status.scan?.status, status.scan?.completed, status.history?.status, status.history?.cached, state.cashSignals.length, state.cashSignals.map((s) => [s.symbol, s.close, s.strategyKey, s.stopLoss, Boolean(s.exchangeToken)])]);
    if (changedRender('cashSignals', sig)) renderCashSignals();
  };
  try {
    const [signals, status] = await Promise.all([
      cachedApi('/api/cash/signals?limit=100', { ttlMs: 5_000, persist: true, force, onUpdate: (fresh) => apply(fresh, state.cashSignalStatus ?? {}) }),
      api('/api/cash/signals/status')
    ]);
    apply(signals, status);
  } catch (error) {
    if (state.activeView === 'cash-signals') toast(`Cash scanner unavailable: ${error.message}`);
  }
}
async function startCashSignalScan() {
  try { await api('/api/cash/signals/scan', { method: 'POST' }); await loadCashSignals(); } catch (error) { toast(error.message); }
}
function playIntradayAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [880, 1174.66].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.06, ctx.currentTime + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.12 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.12);
      osc.stop(ctx.currentTime + i * 0.12 + 0.19);
    });
  } catch { /* ignore audio policy restriction */ }
}
function filteredIntradayRows() {
  const { rows = [] } = state.cashIntraday ?? {};
  const query = state.intradaySearch.trim().toLowerCase();
  const minRvol = Number(state.intradayMinRvol ?? 0);
  return rows.filter((row) => {
    const m = row.metrics ?? {};
    if (state.intradayFilter === 'TRADE_READY' && !((row.score ?? 0) >= 4 || row.tier === 'TRADE_READY')) return false;
    if (state.intradayFilter === 'ORB_TRIGGERED' && !m.orbBreakoutTriggered) return false;
    if (state.intradayFilter === 'NEWS' && !m.hasNews) return false;
    if (minRvol > 0 && (m.volumeRatio ?? 0) < minRvol) return false;
    if (query) {
      const hay = `${row.symbol} ${row.displayName} ${row.businessTheme} ${row.strategy} ${row.reason} ${row.newsHeadline ?? ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}
function downloadCsvFile(filename, headers, rowArrays) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [headers.map(esc).join(','), ...rowArrays.map((arr) => arr.map(esc).join(','))];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.style.display = 'none';
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(objectUrl);
  }, 1500);
  toast(`Exported ${filename}`);
}
function exportIntradayCsv() {
  const rows = filteredIntradayRows();
  if (!rows.length) { toast('No intraday rows to export.'); return; }
  const headers = ['Symbol', 'Tier', 'Score/5', 'LTP', 'Gap%', '1D%', '5mVolSpike', 'RVOL', 'ORH', 'ORL', 'VWAP', 'StopLoss', 'Risk%', 'T1(+2%)', 'T2(+3.5%)', 'Trail5mLow', 'BreakTime', 'TurnoverCr'];
  const rowArrays = rows.map((r) => {
    const m = r.metrics ?? {};
    return [r.symbol, r.tier ?? 'WATCHLIST', r.score, m.ltp, m.gapPct ?? '', m.changePct, m.volSpike5m ?? '', m.volumeRatio ?? '', m.orbHigh ?? '', m.orbLow ?? '', m.vwap ?? '', m.stopRef ?? '', m.riskPct ?? '', m.target1 ?? '', m.target2 ?? '', m.trailStop5m ?? '', m.orbBreakoutTime ?? '', m.avgTurnoverCrores ?? m.tradedValueCrores ?? ''];
  });
  const dateTag = state.exportStatus?.dataDate ?? new Date().toISOString().slice(0, 10);
  downloadCsvFile(`intraday-15m-orb-${dateTag}.csv`, headers, rowArrays);
}
function exportCashSignalsCsv() {
  const rows = state.cashSignals ?? [];
  if (!rows.length) { toast('No Cash signals to export.'); return; }
  const dateTag = state.exportStatus?.cashSignalDate || state.exportStatus?.dataDate || new Date().toISOString().slice(0, 10);
  const headers = ['Symbol', 'Company', 'Strategy', 'Price', '1D %', '5D %', '20D %', 'RVOL', 'RSI14', 'CLV %', 'Score', 'Theme', 'Specialization', 'Scanned'];
  const rowArrays = rows.map((r) => [
    r.symbol,
    r.displayName ?? '',
    r.signal ?? r.strategyKey ?? '',
    r.close ?? '',
    r.dailyChange ?? '',
    r.fiveDayReturn ?? '',
    r.twentyDayReturn ?? r.tenDayReturn ?? '',
    r.volumeRatio ?? '',
    r.rsi14 ?? '',
    r.closePosition ?? '',
    r.rankScore ?? r.score ?? '',
    r.businessTheme ?? '',
    r.businessSpecialization ?? '',
    r.scannedAt ? new Date(r.scannedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : ''
  ]);
  downloadCsvFile(`cash-signals-${dateTag}.csv`, headers, rowArrays);
}
function exportFnoSignalsCsv() {
  const setups = state.signals ?? [];
  const btst = state.btst ?? [];
  if (!setups.length && !btst.length) { toast('No FnO signals to export.'); return; }
  const dateTag = state.exportStatus?.fnoSignalDate || state.exportStatus?.dataDate || new Date().toISOString().slice(0, 10);
  const headers = ['Symbol', 'Type', 'Signal', 'Confidence', 'Price', 'Score', 'PCR', 'Support', 'Resistance', 'Chart Bias', 'Option Bias / Reason', 'Scanned'];
  const rowArrays = [
    ...setups.map((r) => [
      r.symbol, 'Combined Setup', r.signal, r.confidence, r.spot, r.score, r.pcr, r.supportStrike, r.resistanceStrike, r.chartBias, r.optionBias,
      r.scannedAt ? new Date(r.scannedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : ''
    ]),
    ...btst.map((r) => [
      r.symbol, 'BTST Option Watch', r.signal, r.confidence, r.spot, r.checks, r.pcr, r.supportStrike, r.resistanceStrike, '', r.reason,
      r.scannedAt ? new Date(r.scannedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : ''
    ])
  ];
  downloadCsvFile(`fno-signals-${dateTag}.csv`, headers, rowArrays);
}
async function exportHistoryCsv() {
  const button = $('#export-history-csv');
  const strategy = $('#history-strategy-filter')?.value ?? 'cash';
  if (button) { button.disabled = true; button.textContent = 'Exporting…'; }
  try {
    const data = await api(`/api/signals/history?strategy=${encodeURIComponent(strategy)}&perDay=250&maxDays=90`);
    const rows = data?.rows ?? [];
    if (!rows.length) { toast('No Hit-Rate & Log rows to export.'); return; }
    const latestTag = data?.overall?.latestDate || state.exportStatus?.dataDate || new Date().toISOString().slice(0, 10);
    const headers = ['Session Date', 'Symbol', 'Strategy', 'Signal', 'Score', 'Day Close', 'Today Close', 'Today Date', 'Close to Today %', 'Next Open', 'Open to Today %', '+1D %', '+3D %', '+5D %'];
    const rowArrays = rows.map((r) => [
      r.sessionDate,
      r.symbol,
      strategyNames[r.strategy] ?? r.strategy,
      r.signal,
      r.rankScore ?? r.score ?? '',
      r.dayClose ?? r.entryPrice ?? '',
      r.latestClose ?? r.latestPrice ?? '',
      r.latestDate ?? '',
      r.retLatest ?? '',
      r.nextDayOpen ?? '',
      r.retOpenToLatest ?? '',
      r.ret1d ?? '',
      r.ret3d ?? '',
      r.ret5d ?? ''
    ]);
    downloadCsvFile(`hit-rate-log-${strategy.toLowerCase()}-${latestTag}.csv`, headers, rowArrays);
  } catch (error) {
    toast(error.message);
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Export CSV'; }
  }
}
function intradaySignalCard(row, rank) {
  const m = row.metrics ?? {};
  const isTradeReady = row.tier === 'TRADE_READY' || ((row.score ?? 0) >= 4 && m.orbBreakoutTriggered);
  const pct = Number(m.changePct);
  const gap = Number(m.gapPct);
  const percent = (value) => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(2)}%` : '—';
  const stageLabel = m.orbBreakoutTriggered
    ? `15M ORB · BREAKOUT ${m.orbBreakoutTime ?? ''}`.trim()
    : `15M ORB · ${isTradeReady ? 'READY' : 'FORMING'}`;
  const theme = row.businessTheme || 'Unclassified sector';
  const sectorSuffix = m.sectorStrong ? ` · Sector ${m.sectorAboveVwapPct ?? ''}% > VWAP` : '';
  const checklistText = row.newsHeadline
    ? `News: ${row.newsHeadline}`
    : (row.reason || 'Pre-open gap + liquidity qualified');
  const riskLabel = m.riskPct != null ? `${number.format(m.riskPct)}% (${price(m.stopRef)})` : price(m.stopRef);
  const targetLabel = m.target1 != null && m.target2 != null ? `${price(m.target1)} / ${price(m.target2)}` : '+2% / +3.5%';
  const volLabel = m.volSpike5m != null ? `${number.format(m.volSpike5m)}× 5m` : (m.volumeRatio == null ? '—' : `${number.format(m.volumeRatio)}× RVOL`);
  const footLeft = [
    m.orbHigh != null ? `ORH ${price(m.orbHigh)}` : null,
    m.trailStop5m != null ? `Trail ${price(m.trailStop5m)}` : (m.vwap != null ? `VWAP ${price(m.vwap)}` : null)
  ].filter(Boolean).join(' · ') || 'SL ≤ 1.5%';
  const footRight = m.timeStopStalled
    ? '45m +0.75% stalled · Review exit'
    : '1/3 +2% · 1/3 +3.5% · 3:15 exit';
  return `<article class="cash-signal-card ${isTradeReady ? 'higher' : 'building'}" data-copy-symbol="${escapeHtml(row.symbol)}" role="button" tabindex="0" title="Click card to copy ${escapeHtml(row.symbol)}"><span class="cash-signal-card-top"><span class="cash-signal-stage">${escapeHtml(stageLabel)}</span><span class="card-top-actions">${cardActionsHtml(row.symbol, row.exchangeToken)}<b>${row.score ?? 0}/5</b></span></span><span class="cash-signal-identity"><span><h3>${escapeHtml(row.symbol)}</h3><p class="cash-signal-company">${escapeHtml(row.displayName)} · ${price(m.ltp)}</p></span><span class="cash-signal-rank">#${String(rank + 1).padStart(2, '0')}</span></span><span class="cash-signal-theme"><span>${escapeHtml(theme + sectorSuffix)}</span><small>${escapeHtml(checklistText)}</small></span><span class="cash-signal-metrics"><span><small>GAP% / 1D%</small><strong class="${pct >= 0 ? 'up' : 'down'}">${percent(gap)} / ${percent(pct)}</strong></span><span><small>VOLUME</small><strong>${escapeHtml(volLabel)}</strong></span><span><small>SL (≤1.5%)</small><strong>${escapeHtml(riskLabel)}</strong></span><span><small>+2% / +3.5%</small><strong class="up">${escapeHtml(targetLabel)}</strong></span></span><span class="cash-signal-footer"><span>${escapeHtml(footLeft)}</span><span>${escapeHtml(footRight)}</span></span></article>`;
}
function renderCashIntraday() {
  const { rows = [], meta = null } = state.cashIntraday ?? {};
  const bench = meta?.benchmarkChange;
  const benchCls = (bench ?? 0) >= 0 ? 'up' : 'down';
  const niftyVwapNote = meta?.marketAboveVwap == null
    ? 'Benchmark VWAP check'
    : meta.marketAboveVwap
      ? `Above VWAP${meta.niftyVwap ? ` (${price(meta.niftyVwap)})` : ''} · Buyers in control`
      : `Below VWAP${meta?.niftyVwap ? ` (${price(meta.niftyVwap)})` : ''} · Skip or size small`;
  const adv = meta?.advancing ?? 0;
  const dec = meta?.declining ?? 0;
  const advPct = adv + dec > 0 ? Math.round((adv / (adv + dec)) * 100) : null;
  const tradeReadyAll = rows.filter((r) => r.tier === 'TRADE_READY' || (r.score ?? 0) >= 4);
  $('#rail-intraday-count').textContent = tradeReadyAll.length ? String(tradeReadyAll.length) : (rows.length ? String(rows.length) : '—');
  $('#intraday-summary').innerHTML = `
    <article><span>NIFTY 50 &amp; VWAP</span><strong class="${bench == null ? '' : benchCls}">${bench == null ? '—' : formatSignedPct(bench)}</strong><small>${escapeHtml(niftyVwapNote)}</small></article>
    <article><span>TRADE READY (4–5/5 · MAX 3)</span><strong>${meta ? `${tradeReadyAll.length} ready (${rows.length} total)` : '—'}</strong><small>0.5% risk · 3 stops/day max</small></article>
    <article><span>SECTOR &amp; BREADTH</span><strong>${advPct == null ? '—' : `${advPct}% Advancing`}</strong><small>${meta?.strongSectors ?? 0} sectors &gt; VWAP · ${number.format(adv)}↑ ${number.format(dec)}↓</small></article>
    <article><span>LAST SCAN (15M ORB)</span><strong>${meta?.scannedAt ? formatTime(meta.scannedAt) : '—'}</strong><small>Window 09:30–10:45 IST · ${number.format(meta?.evaluated ?? 0)} scanned</small></article>
  `;

  const filtered = filteredIntradayRows();
  if (state.intradayView === 'table') {
    const valOf = (r, col) => col === 'rankScore' ? ((r.score ?? 0) * 100 + (r.rankScore ?? 0)) : col === 'changePct' ? (r.metrics?.changePct ?? -999) : col === 'gapPct' ? (r.metrics?.gapPct ?? -999) : col === 'volSpike5m' ? (r.metrics?.volSpike5m ?? 0) : col === 'volumeRatio' ? (r.metrics?.volumeRatio ?? 0) : col === 'vwapSpreadPct' ? (r.metrics?.vwapSpreadPct ?? -999) : (r.metrics?.avgTurnoverCrores ?? r.metrics?.tradedValueCrores ?? 0);
    const { col, dir } = state.intradaySort;
    const sorted = filtered.slice().sort((a, b) => (dir === 'asc' ? 1 : -1) * (valOf(a, col) - valOf(b, col)));
    const arrow = (c) => col === c ? (dir === 'asc' ? ' ▲' : ' ▼') : '';
    $('#intraday-board').innerHTML = sorted.length ? `
      <div class="intraday-table-wrap">
        <table class="intraday-table">
          <thead><tr>
            <th>#</th><th>Symbol</th><th>Score</th><th>LTP</th>
            <th data-intraday-sort="gapPct">Gap%${arrow('gapPct')}</th>
            <th data-intraday-sort="changePct">1D%${arrow('changePct')}</th>
            <th data-intraday-sort="volSpike5m">5m Vol${arrow('volSpike5m')}</th>
            <th data-intraday-sort="volumeRatio">RVOL${arrow('volumeRatio')}</th>
            <th data-intraday-sort="vwapSpreadPct">VWAP%${arrow('vwapSpreadPct')}</th>
            <th>15m ORB Window</th><th>SL (≤1.5%) → T1 / T2</th>
            <th data-intraday-sort="tradedValueCrores">Turnover${arrow('tradedValueCrores')}</th>
          </tr></thead>
          <tbody>${sorted.map((r, i) => {
            const m = r.metrics ?? {};
            const orbText = m.orbBreakoutTriggered ? `Break ${m.orbBreakoutTime ?? ''} (> ${price(m.orbHigh)})` : `${(m.orbState ?? 'FORMING').replace('_', ' ')}`;
            return `<tr>
              <td>${i + 1}</td>
              <td><button type="button" class="backtest-symbol-btn" data-copy-symbol="${escapeHtml(r.symbol)}" title="Click to copy">${escapeHtml(r.symbol)}</button> <a class="card-action-link chart" href="${escapeHtml(upstoxChartUrl(r.symbol, r.exchangeToken))}" target="_blank" rel="noopener noreferrer">Chart</a> <button type="button" class="card-action-link" data-analyze-symbol="${escapeHtml(r.symbol)}">Analyse</button></td>
              <td><strong>${r.score ?? 0}/5</strong></td>
              <td>${price(m.ltp)}</td>
              <td class="up">${formatSignedPct(m.gapPct)}</td>
              <td class="${(m.changePct ?? 0) >= 0 ? 'up' : 'down'}">${formatSignedPct(m.changePct)}</td>
              <td>${m.volSpike5m == null ? '—' : `${m.volSpike5m}×`}</td>
              <td>${m.volumeRatio == null ? '—' : `${number.format(m.volumeRatio)}×`}</td>
              <td class="${(m.vwapSpreadPct ?? 0) >= 0 ? 'up' : 'down'}">${formatSignedPct(m.vwapSpreadPct)}</td>
              <td>${escapeHtml(orbText)}</td>
              <td>${price(m.stopRef)} (${m.riskPct ?? '—'}%) → <span class="up">${price(m.target1)} / ${price(m.target2)}</span></td>
              <td>₹${number.format(m.avgTurnoverCrores ?? m.tradedValueCrores ?? 0)} Cr</td>
            </tr>`;
          }).join('')}</tbody>
        </table>
      </div>
    ` : '<p class="signals-empty">No 15m ORB setups match the active filters.</p>';
    return;
  }

  const readyRows = filtered.filter((r) => r.tier === 'TRADE_READY' || (r.score ?? 0) >= 4);
  const watchRows = filtered.filter((r) => !(r.tier === 'TRADE_READY' || (r.score ?? 0) >= 4));
  const group = (title, list, kind) => list.length
    ? `<section class="cash-signal-group ${kind}"><div class="cash-signal-group-heading"><div><h3>${title}</h3></div><span>${list.length} selected</span></div><div class="cash-signal-grid">${list.map((item, idx) => intradaySignalCard(item, idx)).join('')}</div></section>`
    : '';
  $('#intraday-board').innerHTML = filtered.length
    ? `${group('Top Picks · Trade Ready (4–5/5 · Take Top 2–3)', readyRows, 'now')}${group('15m ORB Watchlist & Forming Setups', watchRows, 'building')}`
    : `<p class="signals-empty">${rows.length ? 'No 15m ORB setups match the active filters.' : 'No stocks currently pass ₹100+ · ₹100 Cr+ · Gap +0.5–4% · 15m ORB (09:30–10:45 IST) · SL ≤ 1.5%.'}</p>`;
}
async function loadCashIntraday({ autoScanIfEmpty = false, force = false } = {}) {
  const apply = (data) => {
    if (!data) return;
    state.cashIntraday = data;
    for (const r of data.rows ?? []) state.intradaySeenTop.add(`${r.symbol}:${r.strategy}`);
    const sig = JSON.stringify([data.meta?.scannedAt, data.scanning, (data.rows ?? []).map((r) => [r.symbol, r.strategy, r.score, r.lastPrice, r.orbStage])]);
    if (changedRender('cashIntradayData', sig)) renderCashIntraday();
  };
  try {
    const data = await cachedApi('/api/cash/intraday', { ttlMs: 5_000, persist: true, force, onUpdate: apply });
    apply(data);
    if (!IS_DEMO_MODE && autoScanIfEmpty && (!data.rows?.length || (data.meta?.scannedAt && Date.now() - data.meta.scannedAt > 300_000))) {
      await scanCashIntraday({ silent: true });
    }
  } catch (error) {
    if (state.activeView === 'intraday') toast(`Intraday scanner unavailable: ${error.message}`);
  }
}
async function scanCashIntraday({ silent = false } = {}) {
  const btn = $('#scan-intraday');
  if (btn) { btn.disabled = true; btn.textContent = 'Scanning 5m…'; }
  try {
    const data = await api('/api/cash/intraday/scan', { method: 'POST' });
    const freshHits = (data.rows ?? []).filter((r) => (r.tier === 'TRADE_READY' || (r.score ?? 0) >= 4) && !state.intradaySeenTop.has(`${r.symbol}:${r.strategy}`));
    if (state.intradaySeenTop.size > 0 && freshHits.length) {
      if (state.intradaySound) playIntradayAlertChime();
      toast(`⚡ New 15m ORB (${freshHits[0].score}/5): ${freshHits.map((h) => h.symbol).slice(0, 3).join(', ')}`);
    }
    for (const r of data.rows ?? []) state.intradaySeenTop.add(`${r.symbol}:${r.strategy}`);
    writeSectionCache('/api/cash/intraday', data, true);
    state.cashIntraday = data;
    renderCashIntraday();
    if (!silent) toast(`15m ORB scan ready: ${data.meta?.tradeReadyCount ?? 0} trade-ready (${data.meta?.longCount ?? 0} total).`);
  } catch (error) {
    if (!silent && state.activeView === 'intraday') toast(`Intraday scan failed: ${error.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Scan Intraday Now'; }
  }
}
function renderCashHistorySettings() {
  const settings = state.cashHistorySettings;
  if (!settings) return;
  const coverage = settings.coverage ?? {};
  const status = state.cashHistoryStatus ?? {};
  const sync = status.history ?? status;
  $('#cash-history-start').value = settings.startDate ?? '';
  const ready = coverage.importedFromStart ?? 0;
  const mappedCoverage = coverage.mapped ?? coverage.instruments ?? 0;
  $('#cash-history-coverage').textContent = mappedCoverage ? `${number.format(ready)} / ${number.format(mappedCoverage)} READY` : 'NO CACHE';
  const stored = coverage.earliestDate && coverage.latestDate
    ? `${number.format(coverage.count ?? 0)} daily candles stored · ${number.format(ready)}/${number.format(mappedCoverage)} mapped stocks reach ${settings.startDate}. ${number.format(coverage.partial ?? 0)} have only partial history. Cache range: ${coverage.earliestDate} to ${coverage.latestDate}. New backfills only request uncovered dates.`
    : 'No Cash history is stored yet. Saving a start date defines the first backfill boundary.';
  const inProgress = state.cashHistoryBackfillRequested || ['running', 'queued'].includes(sync.status);
  const mapped = sync.mapped ?? sync.total ?? coverage.instruments ?? 0;
  const fullyImported = sync.cached ?? 0;
  const progress = mapped ? Math.min(100, Math.round((fullyImported / mapped) * 100)) : 0;
  const progressPanel = $('#cash-history-progress');
  progressPanel.hidden = !inProgress;
  if (inProgress) {
    $('#cash-history-progress-eyebrow').textContent = sync.phase === 'rate-limit-safe pause' ? 'NEXT BATCH SCHEDULED' : sync.phase === 'preparing local cache' ? 'CHECKING LOCAL CACHE' : 'IMPORTING CASH HISTORY';
    $('#cash-history-progress-count').textContent = mapped ? `${number.format(fullyImported)} of ${number.format(mapped)} stocks fully imported` : 'Checking local coverage…';
    $('#cash-history-progress-range').textContent = `${formatDate(settings.startDate)} → ${formatDate(coverage.latestDate)}`;
    $('#cash-history-progress-fill').style.width = `${progress}%`;
    $('.cash-history-meter').setAttribute('aria-valuenow', String(progress));
    $('#cash-history-progress-detail').textContent = sync.phase === 'preparing local cache'
      ? 'Checking which stock histories are already complete. Covered sessions are never downloaded again.'
      : `${number.format(sync.fetched ?? 0)} new history requests in this batch · only uncovered sessions are requested.`;
  }
  $('#cash-history-status').textContent = ['running', 'queued'].includes(sync.status)
    ? `${sync.phase ?? 'Backfilling'} · ${number.format(sync.cached ?? 0)}/${number.format(sync.mapped ?? sync.total ?? 0)} fully imported. ${stored}`
    : stored;
}
function renderAutoScanSettings() {
  const cfg = state.autoScan;
  if (!cfg) return;
  const enabledEl = $('#auto-scan-enabled');
  if (enabledEl) enabledEl.checked = Boolean(cfg.enabled);
  const fiiEl = $('#auto-scan-fii');
  if (fiiEl) fiiEl.checked = Boolean(cfg.syncFiiDiiAfterClose);
  const alertsEl = $('#auto-scan-alerts');
  if (alertsEl) alertsEl.checked = Boolean(cfg.browserAlerts);
  const cashSel = $('#auto-scan-cash-interval');
  if (cashSel) cashSel.value = String(cfg.cashIntervalMinutes ?? 15);
  const fnoSel = $('#auto-scan-fno-interval');
  if (fnoSel) fnoSel.value = String(cfg.fnoIntervalMinutes ?? 30);
  const badge = $('#auto-scan-badge');
  if (badge) {
    badge.textContent = !cfg.enabled ? 'PAUSED' : cfg.marketOpen ? 'LIVE MARKET ON' : 'WAITING FOR OPEN';
  }
  const statusEl = $('#auto-scan-status');
  if (statusEl) {
    const parts = [
      `Clock: ${cfg.istClock ?? '—'}`,
      cfg.marketOpen ? 'Market live (09:15–15:30 IST)' : 'Outside live NSE hours',
      cfg.lastCashRunAt ? `Last Cash auto: ${formatTime(cfg.lastCashRunAt)}` : 'No Cash auto-run yet',
      cfg.lastFnoRunAt ? `Last FnO auto: ${formatTime(cfg.lastFnoRunAt)}` : 'No FnO auto-run yet'
    ];
    if (cfg.lastAction) parts.push(cfg.lastAction);
    statusEl.textContent = parts.join(' · ');
  }
}
async function loadAutoScanSettings() {
  try {
    state.autoScan = await api('/api/settings/auto-scan');
    renderAutoScanSettings();
  } catch (error) {
    if (state.activeView === 'settings') toast(`Auto-scan scheduler unavailable: ${error.message}`);
  }
}
async function saveAutoScanSettings() {
  const button = $('#save-auto-scan');
  button.disabled = true; button.textContent = 'Saving…';
  try {
    const payload = {
      enabled: Boolean($('#auto-scan-enabled')?.checked),
      cashIntervalMinutes: Number($('#auto-scan-cash-interval')?.value ?? 15),
      fnoIntervalMinutes: Number($('#auto-scan-fno-interval')?.value ?? 30),
      syncFiiDiiAfterClose: Boolean($('#auto-scan-fii')?.checked),
      browserAlerts: Boolean($('#auto-scan-alerts')?.checked)
    };
    if (payload.browserAlerts && typeof Notification === 'function' && Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => {});
    }
    state.autoScan = await api('/api/settings/auto-scan', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    renderAutoScanSettings();
    toast(state.autoScan.enabled ? 'Market-hours auto-scan schedule saved.' : 'Auto-scan paused.');
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false; button.textContent = 'Save schedule';
  }
}
async function loadCashHistorySettings() {
  try { const [settings, status] = await Promise.all([api('/api/settings/cash-history'), api('/api/cash/signals/status')]); state.cashHistorySettings = settings; state.cashHistoryStatus = status; const sync = status.history ?? status; if (state.cashHistoryBackfillRequested && ['complete', 'failed', 'idle'].includes(sync.status)) state.cashHistoryBackfillRequested = false; renderCashHistorySettings(); } catch (error) { if (state.activeView === 'settings') toast(`Settings unavailable: ${error.message}`); }
}
async function saveCashHistorySettings() {
  const button = $('#save-cash-history'); const startDate = $('#cash-history-start').value;
  button.disabled = true; button.textContent = 'Saving…';
  try { state.cashHistorySettings = await api('/api/settings/cash-history', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ startDate }) }); renderCashHistorySettings(); toast(`Cash history start saved: ${startDate}.`); } catch (error) { toast(error.message); } finally { button.disabled = false; button.textContent = 'Save date'; }
}
async function backfillCashHistory() {
  const button = $('#backfill-cash-history'); button.disabled = true; button.textContent = 'Checking cache…';
  try { await saveCashHistorySettings(); state.cashHistoryBackfillRequested = true; state.cashHistoryStatus = { ...(state.cashHistoryStatus ?? {}), status: 'queued', phase: 'preparing local cache' }; renderCashHistorySettings(); const status = await api('/api/cash/history/backfill', { method: 'POST' }); state.cashHistoryStatus = status; toast('Checking which Cash histories are already fully imported.'); await loadCashHistorySettings(); } catch (error) { state.cashHistoryBackfillRequested = false; renderCashHistorySettings(); toast(error.message); } finally { button.disabled = false; button.textContent = 'Backfill missing history'; }
}
async function loadStockFields({ force = false } = {}) {
  try {
    const [fields, summary] = await Promise.all([
      cachedApi('/api/settings/stock-fields', { ttlMs: 120_000, persist: true, force }),
      cachedApi('/api/cash/summary', { ttlMs: 60_000, persist: true, force }).catch(() => null)
    ]);
    state.stockFields = fields;
    if (summary) $('#stock-manage-count').textContent = `${number.format(summary.total)} STOCKS`;
  } catch (error) {
    if (state.activeView === 'settings') toast(`Unable to load classification fields: ${error.message}`);
  }
}
function renderFieldSuggestions(field, query = '') {
  const list = document.querySelector(`[data-field-list="${field}"]`);
  if (!list) return;
  const values = state.stockFields?.[field] ?? [];
  const normalized = query.trim().toLowerCase();
  const matches = (normalized ? values.filter((item) => item.toLowerCase().includes(normalized)) : values).slice(0, 80);
  if (!matches.length) {
    list.hidden = true;
    list.innerHTML = '';
    return;
  }
  list.innerHTML = matches.map((value) => `<button type="button" data-field-pick="${escapeHtml(field)}" data-field-value="${escapeHtml(value)}">${escapeHtml(value)}</button>`).join('');
  list.hidden = false;
  list.querySelectorAll('[data-field-pick]').forEach((button) => button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    const input = document.querySelector(`[data-field-input="${field}"]`);
    if (input) input.value = button.dataset.fieldValue;
    list.hidden = true;
  }));
}
function closeFieldSuggestions(field) {
  const list = document.querySelector(`[data-field-list="${field}"]`);
  if (list) list.hidden = true;
}
async function addStock(event) {
  event.preventDefault();
  const button = $('#add-stock-submit');
  button.disabled = true;
  button.textContent = 'Adding stock…';
  const payload = {
    symbol: $('#stock-add-symbol').value.trim().toUpperCase(),
    displayName: $('#stock-add-name').value.trim(),
    segment: $('#stock-add-segment').value,
    sector: $('#stock-add-sector').value.trim(),
    industry: $('#stock-add-industry').value.trim(),
    basicIndustry: $('#stock-add-basic-industry').value.trim(),
    businessTheme: $('#stock-add-theme').value.trim(),
    businessSpecialization: $('#stock-add-specialization').value.trim(),
    ownership: $('#stock-add-ownership').value.trim()
  };
  try {
    const result = await api('/api/settings/stocks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    state.stockFields = result.fields ?? state.stockFields;
    state.cashLoaded = false;
    $('#add-stock-form').reset();
    const mappingNote = result.mapped ? `Mapped to ${result.stock.instrumentKey}.` : (result.mappingError ? `Saved (mapping pending: ${result.mappingError}).` : 'Saved to database.');
    $('#stock-add-status').textContent = `Added ${result.stock.symbol} (${result.allowlistSegment}). ${mappingNote}`;
    toast(`Added ${result.stock.symbol}`);
    await loadCashHistorySettings();
    if (state.watchlistLoaded) await loadWatchlist();
    await loadStockFields();
  } catch (error) {
    $('#stock-add-status').textContent = `Could not add stock: ${error.message}`;
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Add stock to database';
  }
}
function renderDeleteSuggestions() {
  const holder = $('#delete-stock-suggestions'); const input = $('#delete-stock-symbol');
  const suggestions = state.deleteSuggestions;
  holder.hidden = suggestions.length === 0;
  input.setAttribute('aria-expanded', String(suggestions.length > 0));
  holder.innerHTML = suggestions.map((row) => `<button type="button" role="option" data-delete-pick="${escapeHtml(row.symbol)}"><strong>${escapeHtml(row.symbol)}</strong><span>${escapeHtml(row.displayName)}</span><small>${escapeHtml(row.segment)}</small></button>`).join('');
  holder.querySelectorAll('[data-delete-pick]').forEach((button) => button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    $('#delete-stock-symbol').value = button.dataset.deletePick;
    state.deleteSuggestions = [];
    renderDeleteSuggestions();
  }));
}
async function searchDeleteSymbols(query) {
  const normalized = query.trim();
  if (!normalized) { state.deleteSuggestions = []; renderDeleteSuggestions(); return; }
  try {
    const matches = await cachedApi(`/api/cash/symbols?q=${encodeURIComponent(normalized)}&limit=10`, { ttlMs: 120_000 });
    if ($('#delete-stock-symbol').value === query) { state.deleteSuggestions = matches; renderDeleteSuggestions(); }
  } catch { state.deleteSuggestions = []; renderDeleteSuggestions(); }
}
async function deleteStock() {
  const symbol = $('#delete-stock-symbol').value.trim().toUpperCase();
  if (!symbol) return toast('Enter or select a stock symbol to delete.');
  if (!window.confirm(`Delete ${symbol} and ALL of its stored quotes, 1m/daily candles, momentum levels, signals, and news from SQLite?`)) return;
  const button = $('#delete-stock-button');
  button.disabled = true;
  button.textContent = 'Deleting…';
  try {
    const result = await api(`/api/settings/stocks?symbol=${encodeURIComponent(symbol)}`, { method: 'DELETE' });
    state.stockFields = result.fields ?? state.stockFields;
    state.cashLoaded = false;
    $('#delete-stock-symbol').value = '';
    state.deleteSuggestions = [];
    renderDeleteSuggestions();
    const removedTotal = Object.values(result.removedRows ?? {}).reduce((sum, count) => sum + Number(count || 0), 0);
    $('#stock-delete-status').textContent = `Deleted ${result.symbol} (${result.displayName}) and removed ${number.format(removedTotal)} database rows across all tables.`;
    toast(`Deleted ${result.symbol}`);
    await loadCashHistorySettings();
    if (state.watchlistLoaded) await loadWatchlist();
    await loadStockFields();
  } catch (error) {
    $('#stock-delete-status').textContent = `Could not delete ${symbol}: ${error.message}`;
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Delete stock & all data';
  }
}
async function shutdownMarketScope() {
  if (!window.confirm('Stop MarketScope? This closes the local collector, live feed, and active or scheduled data tasks. Saved data will remain intact.')) return;
  const button = $('#shutdown-marketscope');
  button.disabled = true;
  button.textContent = 'Stopping MarketScope…';
  try {
    await api('/api/system/shutdown', { method: 'POST' });
    state.serviceStopped = true;
    clearInterval(dashboardRefreshTimer);
    clearInterval(workspaceRefreshTimer);
    $('#shutdown-status').textContent = 'MarketScope has stopped. You can close this tab; run python3 start.py in the project folder when you want to reopen it.';
    button.textContent = 'MarketScope stopped';
    toast('MarketScope stopped.');
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Stop all MarketScope tasks';
    toast(error.message);
  }
}
function renderSignals() {
  const status = state.signalStatus ?? {}; const complete = status.status === 'complete'; const running = status.status === 'running';
  const fnoStale = Boolean(state.exportStatus?.fnoStale);
  const fnoDate = state.exportStatus?.fnoSignalDate;
  $('#signals-progress').textContent = running ? `Scanning ${status.completed}/${status.total} · ${status.currentSymbol ?? 'preparing'}` : complete ? `${status.succeeded}/${status.total} setups ready${status.failed ? ` · ${status.failed} unavailable` : ''}` : fnoStale ? `FnO signals are stale (${fnoDate ?? 'older session'})` : 'F&O scan not run';
  $('#signals-updated').textContent = running ? (status.startedAt ? `Started ${formatTime(status.startedAt)}` : 'Scanning live option chains…') : fnoStale ? `Last FnO scan: ${fnoDate ?? 'unknown'} · latest market data: ${state.exportStatus?.dataDate ?? '—'} · refresh recommended` : status.completedAt ? `Updated ${formatTime(status.completedAt)}` : (fnoDate ? `Latest scan session: ${fnoDate}` : 'Full chain + one-month chart');
  $('#scan-signals').disabled = running; $('#scan-signals').textContent = running ? 'Scanning…' : 'Refresh';
  const btstCard = (row, rank) => {
    const tone = row.signal.startsWith('CALL') ? 'positive' : 'negative';
    const label = row.isIndex ? 'F&O INDEX' : 'F&O UNDERLYING';
    return `<article class="fno-signal-card fno-btst-card ${tone}" data-symbol="${escapeHtml(row.symbol)}" role="button" tabindex="0" title="Click card to copy ${escapeHtml(row.symbol)}"><div class="fno-signal-card-top"><span>${label}</span><span class="card-top-actions">${cardActionsHtml(row.symbol, row.exchangeToken, { allowAnalyze: !row.isIndex, allowChart: !row.isIndex })}<b>${escapeHtml(row.confidence ?? '—')}</b></span></div><div class="fno-signal-identity"><h3>${escapeHtml(row.symbol)}</h3><span>#${String(rank).padStart(2, '0')}</span></div><p class="fno-signal-direction">${escapeHtml(row.signal)}</p><div class="fno-signal-metrics"><span><small>CHECKS</small><strong>${number.format(row.checks ?? 0)}/3</strong></span><span><small>OI BAND</small><strong>${number.format(row.oiBreadth ?? 0)}/3</strong></span><span><small>PCR</small><strong>${row.pcr == null ? '—' : number.format(row.pcr)}</strong></span><span><small>SUPPORT</small><strong>${escapeHtml(row.supportStrike ?? '—')}</strong></span></div><div class="fno-signal-footer"><span>OI · ${number.format(row.oiBreadth ?? 0)}/3 ATM strikes</span><span>Next-session watch</span></div></article>`;
  };
  const calls = state.btst.filter((row) => row.signal.startsWith('CALL')).slice(0, Math.min(state.signalLimit, 10)); const puts = state.btst.filter((row) => row.signal.startsWith('PUT')).slice(0, Math.min(state.signalLimit, 10));
  const btstGroup = (title, copy, rows, tone) => rows.length ? `<section class="fno-signal-group ${tone}"><div class="fno-signal-group-heading"><div><h3>${title}</h3><p>${copy}</p></div><span>${rows.length} shown</span></div><div class="fno-signal-grid">${rows.map(btstCard).join('')}</div></section>` : '';
  $('#btst-grid').innerHTML = state.btst.length ? `${btstGroup('Call watches', 'Live OI conditions that support a next-session call-option research watch.', calls, 'positive')}${btstGroup('Put watches', 'Live OI conditions that support a next-session put-option research watch.', puts, 'negative')}` : `<p class="signals-empty">${running ? 'Checking live OI conditions across the universe…' : 'No F&O symbol currently clears all 3 live OI BTST checks.'}</p>`;
  const eligible = state.signals.filter((row) => row.confidence !== 'Low');
  const card = (row, rank) => {
    const tone = row.signal.startsWith('Bullish') ? 'positive' : row.signal.startsWith('Bearish') ? 'negative' : 'neutral';
    const label = row.isIndex ? 'F&O INDEX' : 'F&O UNDERLYING';
    return `<article class="fno-signal-card ${tone}" data-symbol="${escapeHtml(row.symbol)}" role="button" tabindex="0" title="Click card to copy ${escapeHtml(row.symbol)}"><div class="fno-signal-card-top"><span>${label}</span><span class="card-top-actions">${cardActionsHtml(row.symbol, row.exchangeToken, { allowAnalyze: !row.isIndex, allowChart: !row.isIndex })}<b>${escapeHtml(row.confidence ?? '—')}</b></span></div><div class="fno-signal-identity"><h3>${escapeHtml(row.symbol)}</h3><span>#${String(rank).padStart(2, '0')}</span></div><p class="fno-signal-direction">${escapeHtml(row.signal)}</p><div class="fno-signal-metrics"><span><small>PCR</small><strong>${row.pcr == null ? '—' : number.format(row.pcr)}</strong></span><span><small>STRIKES</small><strong>${number.format(row.chainRows ?? 0)}</strong></span><span><small>SUPPORT</small><strong>${escapeHtml(row.supportStrike ?? '—')}</strong></span><span><small>RESIST.</small><strong>${escapeHtml(row.resistanceStrike ?? '—')}</strong></span></div><div class="fno-signal-footer"><span>Chart · ${escapeHtml(row.chartBias ?? '—')}</span><span>Options · ${escapeHtml(row.optionBias ?? '—')}</span></div></article>`;
  };
  const bullish = eligible.filter((row) => row.signal.startsWith('Bullish')).slice(0, state.signalLimit); const bearish = eligible.filter((row) => row.signal.startsWith('Bearish')).slice(0, state.signalLimit);
  const group = (title, copy, rows, tone) => rows.length ? `<section class="fno-signal-group ${tone}"><div class="fno-signal-group-heading"><div><h3>${title}</h3><p>${copy}</p></div><span>${rows.length} shown</span></div><div class="fno-signal-grid">${rows.map(card).join('')}</div></section>` : '';
  $('#signals-count').textContent = `Showing the top ${state.signalLimit} bullish and bearish setups by current confidence.`; $('#rail-signal-count').textContent = eligible.length || '—';
  $('#signals-grid').innerHTML = eligible.length ? `${group('Bullish setups', 'Option-chain and chart research candidates with a bullish directional bias.', bullish, 'positive')}${group('Bearish setups', 'Option-chain and chart research candidates with a bearish directional bias.', bearish, 'negative')}` || '<p class="signals-empty">No moderate or higher-confidence signals in the latest scan.</p>' : `<p class="signals-empty">${running ? 'Collecting full chains and one-month chart history…' : 'No moderate or higher-confidence signals in the latest scan.'}</p>`;
}
function openStockAnalysis(symbol) {
  if (!symbol) return;
  $('#analysis-symbol').value = symbol;
  state.analysisSuggestions = [];
  renderAnalysisSuggestions();
  openView('analysis');
  loadStockAnalysis();
}
async function openOptionsFor(symbol, expiry = null) {
  if (!symbol) return;
  await selectSymbol(symbol);
  const select = $('#option-symbol');
  if ([...select.options].some((opt) => opt.value === symbol)) select.value = symbol;
  if (expiry && [...$('#option-expiry').options].some((opt) => opt.value === expiry)) $('#option-expiry').value = expiry;
  openView('options');
  await loadChain();
}

async function loadSignals({ force = false } = {}) {
  const apply = (signals, btst, status = state.signalStatus ?? {}) => {
    if (state.signalStatus?.status === 'running' && status.status === 'complete') {
      invalidateClientCache('/api/signals', '/api/btst', '/api/watchlist');
    }
    state.signals = signals ?? []; state.btst = btst ?? []; state.signalStatus = status;
    const sig = JSON.stringify([status.status, status.completed, state.signalLimit, state.exportStatus?.fnoStale, state.signals.length, state.signals.slice(0, 6).map((s) => [s.symbol, s.score, s.spot, Boolean(s.exchangeToken)]), state.btst.length]);
    if (changedRender('fnoSignals', sig)) renderSignals();
  };
  try {
    const [signals, btst, status] = await Promise.all([
      cachedApi('/api/signals?limit=220', { ttlMs: 5_000, persist: true, force, onUpdate: (fresh) => apply(fresh, state.btst, state.signalStatus ?? {}) }),
      cachedApi('/api/btst?limit=40', { ttlMs: 5_000, persist: true, force, onUpdate: (fresh) => apply(state.signals, fresh, state.signalStatus ?? {}) }),
      api('/api/signals/status')
    ]);
    apply(signals, btst, status);
  } catch (error) { $('#signals-progress').textContent = `Scanner unavailable: ${error.message}`; }
}
async function startSignalScan() { try { await api('/api/signals/scan', { method: 'POST' }); await loadSignals({ force: true }); } catch (error) { toast(error.message); } }
async function selectSymbol(symbol) { state.selected = state.quotes.find((quote) => quote.symbol === symbol) ?? state.selected; if (!state.selected) return; renderSelectedQuote(); }
async function inspectSymbol(symbol) { await selectSymbol(symbol); openView('options'); if (!state.selected?.isIndex) await loadChain(); }
async function loadChain({ force = false } = {}) {
  const symbol = $('#option-symbol').value; const expiry = $('#option-expiry').value; if (!symbol) return toast('Select a mapped F&O underlying first.');
  const reqId = ++state.chainReq;
  const path = `/api/fno/options/signal?symbol=${encodeURIComponent(symbol)}&expiry=${encodeURIComponent(expiry)}`;
  const hasCache = !force && Boolean(readSectionCache(path));
  const button = $('#load-chain');
  if (!hasCache) { button.disabled = true; button.textContent = 'Loading…'; }
  const apply = (payload) => {
    if (reqId !== state.chainReq || !payload) return;
    const chain = payload.chain; const analysis = payload.optionAnalysis; const spot = analysis.metrics?.spot ?? chain[0]?.underlying_spot_price;
    const ordered = chain.slice().sort((a, b) => a.strike_price - b.strike_price);
    const atm = ordered.reduce((best, row) => !best || Math.abs(row.strike_price - spot) < Math.abs(best.strike_price - spot) ? row : best, null);
    const pcr = analysis.metrics?.pcr; const activePcr = analysis.metrics?.activePcr;
    const atmStrike = analysis.levels?.atmStrike; const maxPain = analysis.levels?.maxPain;
    const oiEl = $('#metric-oi-chg'); const oiImb = analysis.metrics?.oiImbalance ?? 0;
    $('#option-subtitle').textContent = `${symbol} · ${chain[0]?.expiry ?? expiry} · full live chain · ${chain.length} strikes analysed`;
    $('#metric-spot').textContent = spot == null ? '—' : price(spot);
    $('#metric-pcr').textContent = pcr == null ? '—' : `${number.format(pcr)}${activePcr != null && Math.abs(activePcr - pcr) >= 0.03 ? ` / ${number.format(activePcr)}` : ''}`;
    $('#metric-atm').textContent = atmStrike == null ? '—' : `${atmStrike}${maxPain == null ? '' : ` · ${maxPain}`}`;
    $('#metric-range').textContent = formatExpectedRange(analysis);
    oiEl.textContent = analysis.available ? `${formatCompactOi(analysis.metrics?.putOiChange)} / ${formatCompactOi(analysis.metrics?.callOiChange)}` : '—';
    oiEl.className = oiImb >= 0.15 ? 'up' : oiImb <= -0.15 ? 'down' : '';
    oiEl.title = analysis.available ? `Put OI chg: ${number.format(analysis.metrics?.putOiChange ?? 0)} | Call OI chg: ${number.format(analysis.metrics?.callOiChange ?? 0)} | Weighted imbalance: ${(oiImb * 100).toFixed(1)}%` : '';
    $('#metric-rows').textContent = `${chain.length} / ${chain.length}`;
    renderCombinedSignal(payload.signal); renderAnalysis(analysis); renderBtstAnalysis(payload.btst);
    $('#option-chain-body').innerHTML = ordered.map((row) => renderOptionRow(row, atm)).join('');
  };
  try {
    const payload = await cachedApi(path, { ttlMs: 4_000, staleMs: 120_000, force, onUpdate: apply });
    apply(payload);
  } catch (error) {
    if (reqId === state.chainReq) toast(error.message);
  } finally {
    if (reqId === state.chainReq) { button.disabled = false; button.textContent = 'Load chain'; }
  }
}
function activeExportScope() {
  if (state.activeView === 'backtest') return 'hitrate';
  if (state.activeView === 'cash-signals') return 'cash';
  if (state.activeView === 'strategies') return 'strategies';
  if (state.activeView === 'signals') return 'fno';
  return 'all';
}
function renderExportStatus(exportStatus) {
  state.exportStatus = exportStatus ?? null;
  const button = $('#export-signals');
  if (!button || button.disabled) return;
  const scope = activeExportScope();
  const staleParts = [];
  if ((scope === 'all' || scope === 'cash') && exportStatus?.cashStale) staleParts.push(`Cash (${exportStatus.cashSignalDate ?? 'none'})`);
  if ((scope === 'all' || scope === 'fno') && exportStatus?.fnoStale) staleParts.push(`FnO (${exportStatus.fnoSignalDate ?? 'none'})`);
  const isStale = staleParts.length > 0;
  const labelByScope = { hitrate: 'Export Hit-Rate', cash: 'Export Cash', fno: 'Export FnO', strategies: 'Export Strategies', all: 'Export' };
  button.classList.toggle('is-stale', isStale);
  button.textContent = isStale ? `${labelByScope[scope]} · stale` : labelByScope[scope];
  button.title = isStale
    ? `Stale export: ${staleParts.join(' & ')} older than market data (${exportStatus.dataDate}).`
    : `${labelByScope[scope]} (${exportStatus?.dataDate ?? 'latest'}).`;
}
async function exportSignals(forcedScope = null, triggerBtn = null) {
  const scope = typeof forcedScope === 'string' && forcedScope ? forcedScope : activeExportScope();
  if (IS_DEMO_MODE) {
    if (scope === 'strategies') return exportStrategiesCsv();
    if (scope === 'hitrate') return exportHistoryCsv();
    if (scope === 'cash') {
      const rows = (state.cashSignals ?? []).map((r) => [r.symbol, r.strategyKey, r.signal, r.rankScore ?? r.score, r.close, r.dailyChange, r.volumeRatio, r.fiveDayReturn, r.twentyDayReturn]);
      if (!rows.length) { toast('No Cash signals in snapshot.'); return; }
      return downloadCsvFile('demo-cash-signals.csv', ['Symbol', 'Strategy', 'Signal', 'Score', 'Close', '1D%', 'RVOL', '5D%', '20D%'], rows);
    }
    const fnoRows = (state.signals ?? []).slice(0, 220).map((r) => [r.symbol, r.signal, r.confidence, r.pcr, r.supportStrike, r.resistanceStrike, r.chartBias, r.optionBias]);
    if (!fnoRows.length) { toast('No FnO signals in snapshot.'); return; }
    return downloadCsvFile('demo-fno-signals.csv', ['Symbol', 'Signal', 'Confidence', 'PCR', 'Support', 'Resistance', 'Chart Bias', 'Option Bias'], fnoRows);
  }
  const stale = state.exportStatus;
  const checkCash = (scope === 'all' || scope === 'cash') && stale?.cashStale;
  const checkFno = (scope === 'all' || scope === 'fno') && stale?.fnoStale;
  if (checkCash || checkFno) {
    const parts = [];
    if (checkCash) parts.push(`Cash signals are from ${stale.cashSignalDate ?? 'no scan'}`);
    if (checkFno) parts.push(`FnO signals are from ${stale.fnoSignalDate ?? 'no scan'}`);
    if (!window.confirm(`${parts.join(' and ')}, while latest stock data is ${stale.dataDate}.\n\nClick OK to export anyway, or Cancel to refresh stale signals first.`)) {
      return;
    }
  }
  const button = triggerBtn ?? $('#export-signals');
  const prevLabel = button?.textContent;
  if (button) { button.disabled = true; button.textContent = 'Exporting…'; }
  try {
    const qs = new URLSearchParams({ scope });
    if (scope === 'strategies') {
      const stratKey = state.strategyCategory === 'IPO'
        ? (state.ipoYearFilter && state.ipoYearFilter !== 'ALL' ? `IPO:${state.ipoYearFilter}` : 'IPO')
        : (state.activeStrategyKey ?? 'ALL');
      qs.set('strategyKey', stratKey);
      qs.set('minTurnoverCr', String(state.strategiesMinTurnover ?? 10));
      qs.set('minCleanliness', String(state.strategiesMinClean ?? 'auto'));
      qs.set('minQuantScore', String(state.strategiesMinScore ?? 65));
      if (state.strategiesStrict) qs.set('strictEligibility', '1');
    }
    const response = await fetch(`/api/signals/export?${qs.toString()}`);
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.errors?.[0]?.message ?? 'Export failed.');
    }
    const disposition = response.headers.get('Content-Disposition') ?? '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] ?? `export-${scope}.xlsx`;
    const fnoWasStale = response.headers.get('X-Export-Fno-Stale') === 'true';
    const cashWasStale = response.headers.get('X-Export-Cash-Stale') === 'true';
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.style.display = 'none';
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      link.remove();
      URL.revokeObjectURL(objectUrl);
    }, 1500);
    const warnStale = (scope === 'all' && (fnoWasStale || cashWasStale)) || (scope === 'cash' && cashWasStale) || (scope === 'fno' && fnoWasStale);
    toast(warnStale ? `Exported ${filename} (contains stale signals)` : `Exported ${filename}`);
  } catch (error) {
    toast(error.message);
  } finally {
    if (button) {
      button.disabled = false;
      if (button.id === 'export-signals') renderExportStatus(state.exportStatus);
      else button.textContent = prevLabel ?? 'Export';
    }
  }
}
async function refresh() { const button = $('#refresh-button'); button.disabled = true; button.textContent = 'Refreshing…'; try { const result = await api('/api/market/refresh', { method: 'POST' }); await loadDashboard(); await loadOverviewIndexes(); await loadSignals(); if (state.watchlistLoaded) await loadWatchlist(); toast(`${number.format(result.cash.received)} Cash and ${number.format(result.fno.received)} FnO quotes refreshed. Missing daily sessions are syncing.`); } catch (error) { toast(error.message); } finally { button.disabled = false; button.textContent = 'Refresh quotes'; } }
async function loadDashboard() {
  if (state.serviceStopped) return;
  try {
    const [health, indexes, stocks] = await Promise.all([api('/api/health'), api('/api/fno/indexes'), api('/api/fno/quotes')]);
    const priorSymbol = state.selected?.symbol;
    state.indexQuotes = indexes;
    state.stockQuotes = stocks.map((quote) => ({ ...quote, isIndex: false }));
    state.quotes = [...state.indexQuotes, ...state.stockQuotes];
    $('#stat-quotes').textContent = state.quotes.filter((quote) => isPrice(quote.lastPrice)).length;
    $('#last-sync').textContent = IS_DEMO_MODE ? `Portfolio Demo · Snapshot ${health.snapshotDate ?? ''}`.trim() : `Local sync ${formatTime(Math.max(...state.quotes.map((quote) => quote.receivedAt ?? 0)))}`;
    setFeed(health.liveFeed, health.counts);
    renderExportStatus(health.exportStatus);
    if (health.autoScan) state.autoScan = health.autoScan;
    if (health.latestAlertAt && health.latestAlertAt > state.lastSeenAlertAt) await loadAlerts({ notify: state.lastSeenAlertAt > 0 });
    const symbols = state.stockQuotes.map((quote) => quote.symbol);
    if (changedRender('optionSymbols', symbols.join(','))) {
      $('#option-symbol').innerHTML = symbols.map((sym) => `<option value="${sym}">${sym}</option>`).join('');
    }
    state.selected = state.quotes.find((quote) => quote.symbol === priorSymbol) ?? state.selected ?? state.indexQuotes[0] ?? state.stockQuotes[0];
    renderSelectedQuote();
    if (!priorSymbol && state.selected) await selectSymbol(state.selected.symbol);
  } catch (error) {
    if (!state.serviceStopped) toast(`Local service unavailable: ${error.message}`);
  }
}

function closeAllPopovers() {
  const alertsPop = $('#alerts-popover');
  const alertsBtn = $('#alerts-button');
  if (alertsPop && !alertsPop.hidden) { alertsPop.hidden = true; alertsBtn?.setAttribute('aria-expanded', 'false'); }
  state.analysisSuggestions = []; renderAnalysisSuggestions();
  state.fundamentalSuggestions = []; renderFundamentalSuggestions();
  state.deleteSuggestions = []; renderDeleteSuggestions();
  document.querySelectorAll('.field-suggestions').forEach((list) => { list.hidden = true; });
}
function refreshActiveView() {
  if (state.activeView === 'overview') return loadOverviewIndexes({ force: true });
  if (state.activeView === 'watchlist') return refreshWatchlist();
  if (state.activeView === 'analysis') return $('#analysis-symbol')?.value.trim() ? loadStockAnalysis({ force: true }) : toast('Enter a symbol to analyze.');
  if (state.activeView === 'signals') return loadSignals({ force: true });
  if (state.activeView === 'options') return $('#option-symbol')?.value ? loadChain({ force: true }) : toast('Select an F&O symbol.');
  if (state.activeView === 'cash-signals') return loadCashSignals({ force: true });
  if (state.activeView === 'intraday') return scanCashIntraday({ silent: false });
  if (state.activeView === 'strategies') return scanCashStrategiesLive();
  if (state.activeView === 'backtest') return loadSignalHistory({ force: true });
  if (state.activeView === 'data') { loadFiiDii({ force: true }); return loadBreadthHeatmap({ force: true }); }
  if (state.activeView === 'industry') return loadBreadthHeatmap({ force: true }).then(() => loadIndustryView());
  if (state.activeView === 'news') return loadNews({ force: true });
  if (state.activeView === 'settings') { loadCashHistorySettings(); return loadAutoScanSettings(); }
}

document.querySelectorAll('[data-view]').forEach((link) => link.addEventListener('click', (event) => { event.preventDefault(); openView(link.dataset.view); }));
document.querySelectorAll('[data-open-view]').forEach((button) => button.addEventListener('click', () => openView(button.dataset.openView)));
document.querySelectorAll('[data-signal-limit]').forEach((button) => button.addEventListener('click', () => { state.signalLimit = Number(button.dataset.signalLimit); document.querySelectorAll('[data-signal-limit]').forEach((control) => { const active = Number(control.dataset.signalLimit) === state.signalLimit; control.classList.toggle('active', active); control.setAttribute('aria-pressed', String(active)); }); renderSignals(); }));
window.addEventListener('hashchange', () => openView(location.hash.slice(1), { updateHash: false }));
$('#symbol-search').addEventListener('input', () => { clearTimeout(state.watchSearchTimer); state.watchSearchTimer = setTimeout(renderWatchlist, 60); });
$('#refresh-watchlist').addEventListener('click', refreshWatchlist);
$('#sort-watch-change').addEventListener('click', () => { state.watchChangeSort = state.watchChangeSort === null ? 'desc' : state.watchChangeSort === 'desc' ? 'asc' : null; renderWatchlist(); });
$('#option-symbol').addEventListener('change', () => selectSymbol($('#option-symbol').value));
$('#overview-interval').addEventListener('change', () => loadOverviewIndexes({ force: true }));
$('#overview-expiry').addEventListener('change', () => loadOverviewIndexes({ force: true }));
$('#signals').addEventListener('click', (event) => {
  if (event.target.closest('a[href], [data-pin-symbol]')) return;
  const analyzeLink = event.target.closest('[data-analyze-symbol]');
  if (analyzeLink) { event.stopPropagation(); openStockAnalysis(analyzeLink.dataset.analyzeSymbol); return; }
  const card = event.target.closest('.fno-signal-card');
  if (card) copySymbol(card.dataset.symbol, card);
});
$('#signals').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const analyzeLink = event.target.closest('[data-analyze-symbol]');
  if (analyzeLink) { event.preventDefault(); event.stopPropagation(); openStockAnalysis(analyzeLink.dataset.analyzeSymbol); return; }
  const card = event.target.closest('.fno-signal-card');
  if (card && event.target === card) { event.preventDefault(); copySymbol(card.dataset.symbol, card); }
}); $('#load-chain').addEventListener('click', loadChain); $('#export-signals').addEventListener('click', () => exportSignals()); $('#export-fno-csv')?.addEventListener('click', (e) => exportSignals('fno', e.currentTarget)); $('#refresh-button').addEventListener('click', refresh); $('#scan-signals').addEventListener('click', startSignalScan); $('#scan-cash-signals').addEventListener('click', startCashSignalScan); $('#export-cash-csv')?.addEventListener('click', (e) => exportSignals('cash', e.currentTarget)); $('#export-history-csv')?.addEventListener('click', (e) => exportSignals('hitrate', e.currentTarget));
$('#load-fundamentals').addEventListener('click', loadFundamentals); $('#fundamentals-symbol').addEventListener('keydown', (event) => { if (event.key === 'Enter') { state.fundamentalSuggestions = []; renderFundamentalSuggestions(); loadFundamentals(); } if (event.key === 'Escape') { state.fundamentalSuggestions = []; renderFundamentalSuggestions(); } });
$('#fundamentals-symbol').addEventListener('input', (event) => { clearTimeout(state.fundamentalSearchTimer); const query = event.target.value; state.fundamentalSearchTimer = setTimeout(() => searchFundamentalSymbols(query), 120); });
$('#fundamentals-symbol').addEventListener('blur', () => setTimeout(() => { state.fundamentalSuggestions = []; renderFundamentalSuggestions(); }, 120));
$('#load-analysis').addEventListener('click', loadStockAnalysis);
$('#analysis-type').addEventListener('change', () => { if (state.analysis) loadStockAnalysis(); });
$('#analysis-period').addEventListener('change', () => { if (state.analysis) loadStockAnalysis(); });
$('#analysis-expiry').addEventListener('change', () => { if (state.analysis?.isFno) loadStockAnalysis(); });
$('#analysis-symbol').addEventListener('keydown', (event) => { if (event.key === 'Enter') { state.analysisSuggestions = []; renderAnalysisSuggestions(); loadStockAnalysis(); } if (event.key === 'Escape') { state.analysisSuggestions = []; renderAnalysisSuggestions(); } });
$('#analysis-symbol').addEventListener('input', (event) => { clearTimeout(state.analysisSearchTimer); const query = event.target.value; state.analysisSearchTimer = setTimeout(() => searchAnalysisSymbols(query), 120); });
$('#analysis-symbol').addEventListener('blur', () => setTimeout(() => { state.analysisSuggestions = []; renderAnalysisSuggestions(); }, 120));
$('#scan-news').addEventListener('click', startNewsScan); $('#news-search').addEventListener('input', () => { clearTimeout(state.newsSearchTimer); state.newsSearchTimer = setTimeout(loadNews, 160); });
$('#sync-fii-dii').addEventListener('click', startFiiDiiSync);
document.querySelectorAll('[data-breadth-mode]').forEach((button) => button.addEventListener('click', () => {
  state.breadthMode = button.dataset.breadthMode;
  state.breadthSelectedGroup = null;
  document.querySelectorAll('[data-breadth-mode]').forEach((item) => item.classList.toggle('active', item === button));
  renderBreadthHeatmap();
}));
$('#breadth-heatmap').addEventListener('click', (event) => {
  const leader = event.target.closest('[data-analyze-symbol]');
  if (leader) { event.stopPropagation(); openStockAnalysis(leader.dataset.analyzeSymbol); return; }
  const tile = event.target.closest('[data-cash-drill]');
  if (tile) openIndustryView(tile.dataset.cashDrill);
});
$('#breadth-heatmap').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  if (event.target.closest('button[data-analyze-symbol]')) return;
  const tile = event.target.closest('[data-cash-drill]');
  if (!tile) return;
  event.preventDefault();
  openIndustryView(tile.dataset.cashDrill);
});
$('#industry-back-btn')?.addEventListener('click', () => openView('data'));
$('#industry-prev-btn')?.addEventListener('click', () => stepIndustryGroup(-1));
$('#industry-next-btn')?.addEventListener('click', () => stepIndustryGroup(1));
$('#industry-stock-grid')?.addEventListener('click', (event) => {
  if (state.breadthDragging || event.target.closest('a[href], [data-pin-symbol]')) return;
  const analyzeLink = event.target.closest('[data-analyze-symbol]');
  if (analyzeLink) { event.stopPropagation(); openStockAnalysis(analyzeLink.dataset.analyzeSymbol); return; }
  const card = event.target.closest('[data-copy-symbol]');
  if (card) copySymbol(card.dataset.copySymbol, card);
});
(() => {
  const page = $('#industry');
  if (!page) return;
  let touchX = 0;
  let touchY = 0;
  let dragX = 0;
  let dragY = 0;
  let wheelLockUntil = 0;
  page.addEventListener('touchstart', (e) => {
    touchX = e.touches?.[0]?.clientX ?? 0;
    touchY = e.touches?.[0]?.clientY ?? 0;
  }, { passive: true });
  page.addEventListener('touchend', (e) => {
    const dx = (e.changedTouches?.[0]?.clientX ?? touchX) - touchX;
    const dy = (e.changedTouches?.[0]?.clientY ?? touchY) - touchY;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      stepIndustryGroup(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
  page.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('a[href], button, [data-pin-symbol]')) return;
    dragX = e.clientX;
    dragY = e.clientY;
    state.breadthDragging = false;
    const onUp = (up) => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const dx = up.clientX - dragX;
      const dy = up.clientY - dragY;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        state.breadthDragging = true;
        stepIndustryGroup(dx < 0 ? 1 : -1);
        setTimeout(() => { state.breadthDragging = false; }, 60);
      }
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  page.addEventListener('wheel', (e) => {
    const now = Date.now();
    if (now < wheelLockUntil) return;
    if (Math.abs(e.deltaX) > 45 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.4) {
      wheelLockUntil = now + 420;
      stepIndustryGroup(e.deltaX > 0 ? 1 : -1);
    }
  }, { passive: true });
})();
document.querySelectorAll('[data-backtest-mode]').forEach((button) => button.addEventListener('click', () => {
  state.backtestMode = button.dataset.backtestMode;
  document.querySelectorAll('[data-backtest-mode]').forEach((item) => item.classList.toggle('active', item === button));
  state.historyExpandedDates.clear();
  state.historyShowAllDays = false;
  const filter = $('#history-strategy-filter');
  if (filter) filter.value = state.backtestMode === 'fno' ? 'fno' : 'cash';
  loadSignalHistory();
}));
$('#run-backtest').addEventListener('click', loadSignalBacktest);
$('#snapshot-signals-now').addEventListener('click', snapshotSignalsNow);
$('#clear-signal-history')?.addEventListener('click', clearSignalHistoryLog);
$('#history-strategy-filter').addEventListener('change', (event) => {
  const val = event.target.value;
  const targetMode = ['fno', 'FNO_COMBINED', 'FNO_BTST'].includes(val) ? 'fno' : 'cash';
  state.historyExpandedDates.clear();
  state.historyShowAllDays = false;
  if (state.backtestMode !== targetMode) {
    state.backtestMode = targetMode;
    document.querySelectorAll('[data-backtest-mode]').forEach((item) => item.classList.toggle('active', item.dataset.backtestMode === targetMode));
  }
  loadSignalHistory();
});
$('#backtest').addEventListener('click', (event) => {
  const showDaysBtn = event.target.closest('[data-show-all-days]');
  if (showDaysBtn) {
    state.historyShowAllDays = !state.historyShowAllDays;
    renderSignalHistory();
    return;
  }
  const expandButton = event.target.closest('[data-expand-date]');
  if (expandButton) {
    const sessionDate = expandButton.dataset.expandDate;
    if (state.historyExpandedDates.has(sessionDate)) state.historyExpandedDates.delete(sessionDate);
    else state.historyExpandedDates.add(sessionDate);
    expandButton.disabled = true;
    loadSignalHistory();
    return;
  }
  const symbolButton = event.target.closest('[data-analyze-symbol]');
  if (symbolButton) openStockAnalysis(symbolButton.dataset.analyzeSymbol);
});
$('#save-auto-scan').addEventListener('click', saveAutoScanSettings);
$('#save-cash-history').addEventListener('click', saveCashHistorySettings); $('#backfill-cash-history').addEventListener('click', backfillCashHistory);
$('#add-stock-form').addEventListener('submit', addStock);
$('#stock-add-symbol').addEventListener('input', (event) => { event.target.value = event.target.value.toUpperCase(); });
document.querySelectorAll('[data-field-input]').forEach((input) => {
  const field = input.dataset.fieldInput;
  input.addEventListener('focus', () => renderFieldSuggestions(field, input.value));
  input.addEventListener('input', () => renderFieldSuggestions(field, input.value));
  input.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeFieldSuggestions(field); });
  input.addEventListener('blur', () => setTimeout(() => closeFieldSuggestions(field), 120));
});
$('#delete-stock-symbol').addEventListener('input', (event) => { clearTimeout(state.deleteSearchTimer); const query = event.target.value; state.deleteSearchTimer = setTimeout(() => searchDeleteSymbols(query), 120); });
$('#delete-stock-symbol').addEventListener('keydown', (event) => { if (event.key === 'Escape') { state.deleteSuggestions = []; renderDeleteSuggestions(); } });
$('#delete-stock-symbol').addEventListener('blur', () => setTimeout(() => { state.deleteSuggestions = []; renderDeleteSuggestions(); }, 120));
$('#delete-stock-button').addEventListener('click', deleteStock);
$('#shutdown-marketscope').addEventListener('click', shutdownMarketScope);
$('#analysis-open-options').addEventListener('click', () => {
  if (state.analysis?.isFno) openOptionsFor(state.analysis.instrument.symbol, $('#analysis-expiry').value);
});
$('#watch-rows').addEventListener('click', (event) => {
  const pin = event.target.closest('[data-pin-symbol]');
  if (pin) { event.stopPropagation(); togglePin(pin.dataset.pinSymbol); return; }
  const row = event.target.closest('[data-analyze-symbol]');
  if (row) openStockAnalysis(row.dataset.analyzeSymbol);
});
document.querySelectorAll('[data-watch-mode]').forEach((button) => button.addEventListener('click', () => {
  state.pinnedOnly = button.dataset.watchMode === 'pinned';
  document.querySelectorAll('[data-watch-mode]').forEach((item) => {
    const active = item === button;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  renderWatchlist();
}));
document.addEventListener('click', (event) => {
  const pin = event.target.closest('[data-pin-symbol]');
  if (pin && !pin.closest('#watch-rows')) {
    event.preventDefault();
    event.stopPropagation();
    togglePin(pin.dataset.pinSymbol);
    return;
  }
  if (!event.target.closest('.alerts-wrap')) {
    const pop = $('#alerts-popover');
    if (pop && !pop.hidden) { pop.hidden = true; $('#alerts-button')?.setAttribute('aria-expanded', 'false'); }
  }
});
$('#alerts-button').addEventListener('click', (event) => {
  event.stopPropagation();
  const pop = $('#alerts-popover');
  const nextHidden = !pop.hidden;
  pop.hidden = nextHidden;
  $('#alerts-button').setAttribute('aria-expanded', String(!nextHidden));
  if (!nextHidden) loadAlerts({ notify: false });
});
$('#alerts-list').addEventListener('click', (event) => {
  const item = event.target.closest('[data-analyze-symbol]');
  if (!item) return;
  $('#alerts-popover').hidden = true;
  $('#alerts-button').setAttribute('aria-expanded', 'false');
  openStockAnalysis(item.dataset.analyzeSymbol);
});
document.addEventListener('keydown', (event) => {
  const tag = document.activeElement?.tagName;
  const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
  if (event.key === 'Escape') {
    closeAllPopovers();
    if (state.activeView === 'industry') openView('data');
    return;
  }
  if (inField || event.metaKey || event.ctrlKey || event.altKey) return;
  if (state.activeView === 'industry' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault();
    stepIndustryGroup(event.key === 'ArrowRight' ? 1 : -1);
    return;
  }
  if (event.key === '/') {
    event.preventDefault();
    const map = { watchlist: '#symbol-search', analysis: '#analysis-symbol', cash: '#cash-search', intraday: '#intraday-search', strategies: '#strategies-search', fundamentals: '#fundamentals-symbol', news: '#news-search' };
    const selector = map[state.activeView];
    if (selector && $(selector)) { $(selector).focus(); $(selector).select?.(); }
    else { openView('analysis'); requestAnimationFrame(() => $('#analysis-symbol')?.focus()); }
  } else if (event.key === 'r') {
    event.preventDefault();
    refreshActiveView();
  }
});
$('#cash-signal-grid').addEventListener('click', (event) => {
  if (event.target.closest('a[href], [data-pin-symbol]')) return;
  const analyzeLink = event.target.closest('[data-analyze-symbol]');
  if (analyzeLink) { event.stopPropagation(); openStockAnalysis(analyzeLink.dataset.analyzeSymbol); return; }
  const card = event.target.closest('[data-copy-symbol]');
  if (card) copySymbol(card.dataset.copySymbol, card);
});
$('#cash-signal-grid').addEventListener('keydown', (event) => {
  if ((event.key !== 'Enter' && event.key !== ' ') || !event.target.matches('[data-copy-symbol]')) return;
  event.preventDefault();
  copySymbol(event.target.dataset.copySymbol, event.target);
});
$('#scan-intraday').addEventListener('click', () => scanCashIntraday({ silent: false }));
$('#export-intraday-csv').addEventListener('click', exportIntradayCsv);
$('#intraday-sound-toggle').addEventListener('change', (event) => { state.intradaySound = Boolean(event.target.checked); });
document.querySelectorAll('[data-intraday-filter]').forEach((button) => button.addEventListener('click', () => {
  state.intradayFilter = button.dataset.intradayFilter;
  document.querySelectorAll('[data-intraday-filter]').forEach((item) => item.classList.toggle('active', item === button));
  renderCashIntraday();
}));
document.querySelectorAll('[data-intraday-view]').forEach((button) => button.addEventListener('click', () => {
  state.intradayView = button.dataset.intradayView;
  document.querySelectorAll('[data-intraday-view]').forEach((item) => {
    const active = item === button;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  renderCashIntraday();
}));
$('#intraday-min-rvol').addEventListener('change', (event) => { state.intradayMinRvol = Number(event.target.value ?? 0); renderCashIntraday(); });
$('#intraday-search').addEventListener('input', (event) => { state.intradaySearch = event.target.value; renderCashIntraday(); });
$('#intraday-auto-refresh').addEventListener('change', (event) => { state.intradayAutoRefresh = Boolean(event.target.checked); });
$('#intraday-board').addEventListener('click', (event) => {
  if (event.target.closest('a[href], [data-pin-symbol]')) return;
  const sortHead = event.target.closest('[data-intraday-sort]');
  if (sortHead) {
    const col = sortHead.dataset.intradaySort;
    state.intradaySort = { col, dir: state.intradaySort.col === col && state.intradaySort.dir === 'desc' ? 'asc' : 'desc' };
    renderCashIntraday();
    return;
  }
  const analyzeLink = event.target.closest('[data-analyze-symbol]');
  if (analyzeLink) { event.stopPropagation(); openStockAnalysis(analyzeLink.dataset.analyzeSymbol); return; }
  const card = event.target.closest('[data-copy-symbol]');
  if (card) copySymbol(card.dataset.copySymbol, card);
});
$('#intraday-board').addEventListener('keydown', (event) => {
  if ((event.key !== 'Enter' && event.key !== ' ') || !event.target.matches('[data-copy-symbol]')) return;
  event.preventDefault();
  copySymbol(event.target.dataset.copySymbol, event.target);
});
$('#cash-search').addEventListener('input', (event) => { clearTimeout(state.cashSearchTimer); const query = event.target.value; state.cashSearchTimer = setTimeout(() => searchCash(query), 180); });
const strategyCategories = [
  { key: 'ALL', label: 'All Top Setups', cats: null },
  { key: 'COILS', label: 'Pre-breakout & Coils', cats: ['Pre-breakout', 'Volatility expansion'] },
  { key: 'BREAKOUTS', label: 'Breakouts & Leaders', cats: ['Breakout', 'Early leadership', 'Early momentum', 'Trend initiation', 'Explosive momentum', 'Relative momentum', 'Event momentum'] },
  { key: 'PULLBACKS', label: 'Pullbacks & Reversals', cats: ['Continuation', 'Reversal', 'Confirmation'] },
  { key: 'IPO', label: 'IPO', cats: null, isIpo: true }
];
function strategyGroupKeys(data, groupKey) {
  const group = strategyCategories.find((g) => g.key === groupKey);
  if (!group?.cats) return (data?.catalog ?? []).map((c) => c.key);
  const allowed = new Set(group.cats);
  return (data?.catalog ?? []).filter((c) => allowed.has(c.category)).map((c) => c.key);
}
function strategyGroupCount(data, groupKey) {
  if (!data) return 0;
  if (groupKey === 'IPO') return data.ipo?.totalHits ?? 0;
  if (groupKey === 'ALL') return data.topAll?.length ?? 0;
  const counts = data.counts ?? {};
  return strategyGroupKeys(data, groupKey).reduce((sum, key) => sum + (counts[key] ?? 0), 0);
}
function filteredStrategyRows() {
  const data = state.cashStrategies;
  if (!data) return [];
  let source = [];
  if (state.strategyCategory === 'IPO') {
    const ipo = data.ipo ?? {};
    const yr = state.ipoYearFilter ?? 'ALL';
    const pat = state.ipoPatternKey ?? 'ALL';
    if (pat === 'ALL') {
      source = (yr === 'ALL' ? ipo.topAll : ipo.byYear?.[yr]) ?? [];
    } else {
      const seen = new Set();
      source = [];
      for (const row of (ipo.matches ?? [])) {
        if (yr !== 'ALL' && row.ipoYear !== yr) continue;
        if (row.strategyKey !== pat) continue;
        if (seen.has(row.symbol)) continue;
        seen.add(row.symbol);
        source.push(row);
      }
    }
  } else if (state.activeStrategyKey !== 'ALL') {
    source = data.byStrategy?.[state.activeStrategyKey] ?? [];
  } else if (state.strategyCategory === 'ALL') {
    source = data.topAll ?? [];
  } else {
    const keys = strategyGroupKeys(data, state.strategyCategory);
    const bestBySym = new Map();
    for (const k of keys) {
      for (const row of (data.byStrategy?.[k] ?? [])) {
        const prev = bestBySym.get(row.symbol);
        if (!prev || (row.quantScore ?? row.rankScore ?? 0) > (prev.quantScore ?? prev.rankScore ?? 0)) bestBySym.set(row.symbol, row);
      }
    }
    source = Array.from(bestBySym.values()).sort((a, b) => (b.quantScore ?? b.rankScore ?? 0) - (a.quantScore ?? a.rankScore ?? 0)).slice(0, 24);
  }
  const q = state.strategiesSearch.trim().toLowerCase();
  if (!q) return source;
  return source.filter((r) => `${r.symbol} ${r.displayName} ${r.strategy} ${r.pattern} ${r.category ?? ''} ${r.sector ?? ''} ${r.stage ?? ''} ${r.classification ?? ''} ${r.businessTheme} ${r.ipoYear ?? ''} ${r.listingDate ?? ''}`.toLowerCase().includes(q));
}
function exportStrategiesCsv() {
  const rows = filteredStrategyRows();
  if (!rows.length) { toast('No strategy setups to export.'); return; }
  const isIpo = state.strategyCategory === 'IPO';
  const headers = ['Symbol', 'Strategy', 'Category', 'Pattern', 'Sector', 'QuantScore', 'Tier', 'Stage', 'Clean%', 'VolRatio', 'Close', '1D%', '20D%', 'TurnoverCr', ...(isIpo ? ['IPOYear', 'ListingDate', 'ListedSessions', 'Day1High', 'VsDay1High%'] : []), 'Date'];
  const rowArrays = rows.map((r) => {
    const ind = r.indicators ?? {};
    return [r.symbol, r.strategy, r.category, r.pattern, r.sector ?? ind.sector, r.quantScore ?? r.rankScore, r.classification, r.stage, ind.cleanliness, ind.volRatio, ind.close, ind.dailyPct, ind.ret20d, ind.turnoverCr, ...(isIpo ? [r.ipoYear ?? ind.ipoYear ?? '', r.listingDate ?? ind.listingDate ?? '', r.listedSessions ?? ind.listedSessions ?? '', ind.day1High ?? '', ind.diffFromDay1HighPct ?? ''] : []), ind.date];
  });
  const dateTag = state.cashStrategies?.latestCandleDate || state.exportStatus?.dataDate || new Date().toISOString().slice(0, 10);
  const tag = isIpo ? `ipo-${String(state.ipoYearFilter ?? 'all').toLowerCase()}` : state.activeStrategyKey.toLowerCase();
  downloadCsvFile(`daily-strategies-${tag}-${dateTag}.csv`, headers, rowArrays);
}
function renderCashStrategies() {
  const data = state.cashStrategies;
  const counts = data?.counts ?? {};
  const totalAll = data?.totalHits ?? 0;
  $('#rail-strategies-count').textContent = data ? String(data?.topAll?.length ?? totalAll) : '—';

  $('#strategies-category-pills').innerHTML = strategyCategories.map((cat) => {
    const count = strategyGroupCount(data, cat.key);
    const active = state.strategyCategory === cat.key;
    return `<button type="button" class="strategy-cat-pill ${active ? 'active' : ''}" data-strategy-cat="${escapeHtml(cat.key)}" role="tab" aria-selected="${active}"><span>${escapeHtml(cat.label)}</span><b>${number.format(count)}</b></button>`;
  }).join('');

  const patChips = $('#strategies-pattern-chips');
  if (patChips && data) {
    if (state.strategyCategory === 'IPO') {
      const ipo = data.ipo ?? {};
      const years = ipo.years ?? [];
      if (state.ipoYearFilter !== 'ALL' && !years.includes(state.ipoYearFilter)) state.ipoYearFilter = 'ALL';
      const yrMatches = (ipo.matches ?? []).filter((m) => state.ipoYearFilter === 'ALL' || m.ipoYear === state.ipoYearFilter);
      const patCounts = new Map();
      for (const m of yrMatches) patCounts.set(m.strategyKey, (patCounts.get(m.strategyKey) ?? 0) + 1);
      const patDefs = (ipo.catalog ?? []).filter((c) => (patCounts.get(c.key) ?? 0) > 0 || c.key === state.ipoPatternKey);
      if (state.ipoPatternKey !== 'ALL' && !patDefs.some((c) => c.key === state.ipoPatternKey)) state.ipoPatternKey = 'ALL';

      const yearHtml = `<button type="button" class="strategy-pat-chip ipo-year-chip ${state.ipoYearFilter === 'ALL' ? 'active' : ''}" data-ipo-year="ALL"><span>All IPOs</span><b>${number.format(ipo.totalHits ?? 0)}</b></button>`
        + years.map((yr) => `<button type="button" class="strategy-pat-chip ipo-year-chip ${state.ipoYearFilter === yr ? 'active' : ''}" data-ipo-year="${escapeHtml(yr)}" title="${number.format(ipo.universeCountsByYear?.[yr] ?? 0)} mapped ${escapeHtml(yr)} listings"><span>${escapeHtml(yr)} IPOs</span><b>${number.format(ipo.countsByYear?.[yr] ?? 0)}</b></button>`).join('');
      const patHtml = patDefs.length
        ? `<span class="strategies-chip-sep" aria-hidden="true"></span>`
          + `<button type="button" class="strategy-pat-chip ${state.ipoPatternKey === 'ALL' ? 'active' : ''}" data-ipo-pat="ALL"><span>All IPO Setups</span><b>${number.format(state.ipoYearFilter === 'ALL' ? (ipo.totalHits ?? 0) : (ipo.countsByYear?.[state.ipoYearFilter] ?? 0))}</b></button>`
          + patDefs.map((c) => `<button type="button" class="strategy-pat-chip ${state.ipoPatternKey === c.key ? 'active' : ''}" data-ipo-pat="${escapeHtml(c.key)}"><span>${escapeHtml(String(c.label).replace(/^\d+\.\s*/, ''))}</span><b>${number.format(patCounts.get(c.key) ?? 0)}</b></button>`).join('')
        : '';
      patChips.innerHTML = yearHtml + patHtml;
    } else {
      const allowedSet = new Set(strategyGroupKeys(data, state.strategyCategory));
      const allowed = (data.catalog ?? [])
        .filter((c) => allowedSet.has(c.key))
        .map((c) => ({ ...c, cleanLabel: String(c.label).replace(/^\d+\.\s*/, ''), hitCount: counts[c.key] ?? 0 }))
        .filter((c) => c.hitCount > 0 || c.key === state.activeStrategyKey);
      if (!allowed.some((c) => c.key === state.activeStrategyKey)) state.activeStrategyKey = 'ALL';
      const topCount = state.strategyCategory === 'ALL' ? (data.topAll?.length ?? 0) : strategyGroupCount(data, state.strategyCategory);
      const allLabel = state.strategyCategory === 'ALL' ? 'Top Quant Picks' : 'All in Category';
      patChips.innerHTML = `<button type="button" class="strategy-pat-chip ${state.activeStrategyKey === 'ALL' ? 'active' : ''}" data-strategy-pat="ALL"><span>${escapeHtml(allLabel)}</span><b>${number.format(topCount)}</b></button>` +
        allowed.map((c) => `<button type="button" class="strategy-pat-chip ${state.activeStrategyKey === c.key ? 'active' : ''}" data-strategy-pat="${escapeHtml(c.key)}"><span>${escapeHtml(c.cleanLabel)}</span><b>${number.format(c.hitCount)}</b></button>`).join('');
    }
  }

  const strip = $('#strategies-market-strip');
  if (strip && data) {
    if (state.strategyCategory === 'IPO' && data.ipo) {
      const ipo = data.ipo;
      const yearBreakdown = (ipo.years ?? []).map((yr) => `${yr}: ${number.format(ipo.universeCountsByYear?.[yr] ?? 0)}`).join(' · ');
      strip.hidden = false;
      strip.innerHTML = `
        <div class="strategies-strip-group">
          <span>IPO UNIVERSE: <strong>${number.format(ipo.totalIpoUniverse ?? 0)}</strong> (${escapeHtml(yearBreakdown || 'none')})</span>
          <span>ELIGIBLE LIQUID: <strong>${number.format(ipo.eligibleCount ?? 0)}</strong></span>
          <span>DAY-1 HIGH ±20%: <strong class="up">${number.format(ipo.day1RangeCount ?? 0)}</strong></span>
        </div>
        <div class="strategies-strip-group">
          <span>LISTED AFTER: <strong>${escapeHtml(ipo.cutoffDate ?? '—')}</strong></span>
          <span>TOTAL HITS: <strong class="up">${number.format(ipo.totalHits ?? 0)}</strong></span>
        </div>
      `;
    } else {
      const b50 = data.marketBreadth50;
      const mScore = data.marketScore;
      const topSectors = (data.topSectors ?? []).slice(0, 4);
      strip.hidden = false;
      strip.innerHTML = `
        <div class="strategies-strip-group">
          <span>MARKET BREADTH >50EMA: <strong class="${(b50 ?? 0) >= 55 ? 'up' : 'down'}">${b50 == null ? '—' : `${b50}%`}</strong></span>
          <span>REGIME SCORE: <strong>${mScore ?? '—'}/10</strong></span>
        </div>
        <div class="strategies-strip-group">
          <span>LEADING SECTORS:</span>
          ${topSectors.map((s) => `<button type="button" class="strategies-sector-chip" data-sector-filter="${escapeHtml(s.sector)}">${escapeHtml(s.sector)} <b>${s.percentile}pct</b></button>`).join('')}
        </div>
      `;
    }
  }

  if (!data) return;
  if (state.strategyCategory === 'IPO' && data.ipo) {
    $('#strategies-meta').textContent = `${number.format(data.ipo.eligibleCount ?? 0)} liquid IPOs (${number.format(data.ipo.totalIpoUniverse ?? 0)} total) · ${number.format(data.ipo.totalHits ?? 0)} hits · ${data.latestCandleDate ?? 'latest'}`;
  } else {
    $('#strategies-meta').textContent = `${number.format(data.evaluated)} stocks · ${number.format(totalAll)} hits · ${data.latestCandleDate ?? 'latest'}${data.liveBlendedCount ? ` · ${data.liveBlendedCount} live` : ''}`;
  }
  const rows = filteredStrategyRows();

  const card = (r, rank) => {
    const ind = r.indicators ?? {};
    const isConfirmed = r.stage === 'BREAKOUT_CONFIRMED' || r.stage === 'CONTINUATION';
    const sector = r.sector || r.businessTheme || 'NSE Equity';
    const d1Info = r.isIpo && ind.day1High != null
      ? `Day-1 High ${price(ind.day1High)} (${formatSignedPct(ind.diffFromDay1HighPct)}) · `
      : '';
    const spec = r.isIpo ? `${d1Info}Listed ${r.listingDate ?? ind.listingDate ?? ''} (${r.listedSessions ?? ind.listedSessions ?? '—'}d)` : (r.businessSpecialization || r.pattern || 'Daily setup');
    const daily = Number(ind.dailyPct);
    const ret20 = Number(ind.ret20d);
    const stageText = String(r.stage ?? 'READY').replace('BREAKOUT_', '').replace(/_/g, ' ');
    const tierText = String(r.classification ?? 'RADAR').replace(/_/g, ' ');
    const footerLeft = r.isIpo ? `${tierText} · IPO ${r.ipoYear ?? ind.ipoYear ?? ''}` : tierText;
    const upDown = (v) => Number.isFinite(v) ? (v >= 0 ? 'up' : 'down') : '';
    return `<article class="cash-signal-card ${isConfirmed ? 'higher' : 'building'}" data-copy-symbol="${escapeHtml(r.symbol)}" role="button" tabindex="0" title="Click card to copy ${escapeHtml(r.symbol)}"><span class="cash-signal-card-top"><span class="cash-signal-stage" title="${escapeHtml(r.strategy)}">${escapeHtml(r.strategy.toUpperCase())}</span><span class="card-top-actions">${cardActionsHtml(r.symbol, r.exchangeToken)}<b>${r.quantScore ?? '—'}pt</b></span></span><span class="cash-signal-identity"><span><h3>${escapeHtml(r.symbol)}</h3><p class="cash-signal-company">${escapeHtml(r.displayName)}</p></span><span class="cash-signal-rank">#${String(rank + 1).padStart(2, '0')}</span></span><span class="cash-signal-theme"><span>${escapeHtml(sector)}</span><small>${escapeHtml(spec)}</small></span><span class="cash-signal-metrics"><span><small>PRICE</small><strong>${price(ind.close)}</strong></span><span><small>1D%</small><strong class="${upDown(daily)}">${formatSignedPct(ind.dailyPct)}</strong></span><span><small>20D%</small><strong class="${upDown(ret20)}">${formatSignedPct(ind.ret20d)}</strong></span><span><small>TURNOVER</small><strong>₹${number.format(ind.turnoverCr ?? 0)} Cr</strong></span></span><span class="cash-signal-footer"><span>${escapeHtml(footerLeft)}</span><span>${escapeHtml(stageText)}</span></span></article>`;
  };

  $('#strategies-board').innerHTML = rows.length
    ? `<div class="cash-signal-grid">${rows.map(card).join('')}</div>`
    : `<p class="signals-empty">${state.strategyCategory === 'IPO' ? 'No recent IPO setups cleared this quant filter. Try lowering Min Score (55+) or switching IPO year.' : 'No buy-side setups cleared this quant filter. Try lowering Min Score or switching Category.'}</p>`;
}
async function loadCashStrategies({ force = false } = {}) {
  const minTurnoverCr = state.strategiesMinTurnover;
  const minCleanliness = state.strategiesMinClean;
  const minQuantScore = state.strategiesMinScore;
  const strictEligibility = state.strategiesStrict;
  const qs = `minTurnoverCr=${encodeURIComponent(minTurnoverCr)}&minCleanliness=${encodeURIComponent(minCleanliness)}&minQuantScore=${encodeURIComponent(minQuantScore)}&strictEligibility=${strictEligibility}`;
  const path = `/api/cash/strategies?${qs}`;
  const apply = (data) => {
    if (!data) return;
    if (state.strategiesMinTurnover !== minTurnoverCr || state.strategiesMinClean !== minCleanliness || state.strategiesMinScore !== minQuantScore || state.strategiesStrict !== strictEligibility) return;
    state.cashStrategies = data;
    const sig = JSON.stringify([qs, data.latestCandleDate, data.evaluated, data.totalHits, (data.topAll ?? []).slice(0, 8).map((r) => [r.symbol, r.quantScore ?? r.rankScore, r.pattern])]);
    if (changedRender('cashStrategiesData', sig)) renderCashStrategies();
  };
  try {
    const data = await cachedApi(path, {
      ttlMs: 60_000,
      staleMs: 600_000,
      persist: qs === 'minTurnoverCr=10&minCleanliness=auto&minQuantScore=65&strictEligibility=0',
      force,
      onUpdate: apply
    });
    apply(data);
  } catch (error) {
    if (state.activeView === 'strategies') toast(`Strategies unavailable: ${error.message}`);
  }
}
async function scanCashStrategiesLive() {
  const btn = $('#scan-strategies-live');
  if (btn) { btn.disabled = true; btn.textContent = 'Scanning live…'; }
  try {
    state.cashStrategies = await api('/api/cash/strategies/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        minTurnoverCr: state.strategiesMinTurnover,
        minCleanliness: state.strategiesMinClean,
        minQuantScore: state.strategiesMinScore,
        strictEligibility: Boolean(state.strategiesStrict)
      })
    });
    const qs = `minTurnoverCr=${encodeURIComponent(state.strategiesMinTurnover)}&minCleanliness=${encodeURIComponent(state.strategiesMinClean)}&minQuantScore=${encodeURIComponent(state.strategiesMinScore)}&strictEligibility=${state.strategiesStrict}`;
    writeSectionCache(`/api/cash/strategies?${qs}`, state.cashStrategies, qs === 'minTurnoverCr=10&minCleanliness=auto&minQuantScore=65&strictEligibility=0');
    renderCashStrategies();
    toast(`Quant strategies refreshed across ${number.format(state.cashStrategies?.evaluated ?? 0)} stocks (${number.format(state.cashStrategies?.totalHits ?? 0)} hits).`);
  } catch (error) {
    toast(`Strategy scan failed: ${error.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Blend Live Today & Scan'; }
  }
}
$('#strategies-category-pills').addEventListener('click', (event) => {
  const pill = event.target.closest('[data-strategy-cat]');
  if (!pill) return;
  state.strategyCategory = pill.dataset.strategyCat;
  state.activeStrategyKey = 'ALL';
  renderCashStrategies();
});
$('#strategies-market-strip')?.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-sector-filter]');
  if (!chip) return;
  const sector = chip.dataset.sectorFilter;
  const input = $('#strategies-search');
  state.strategiesSearch = state.strategiesSearch === sector ? '' : sector;
  if (input) input.value = state.strategiesSearch;
  renderCashStrategies();
});
$('#strategies-pattern-chips')?.addEventListener('click', (event) => {
  const ipoYr = event.target.closest('[data-ipo-year]');
  if (ipoYr) {
    state.ipoYearFilter = ipoYr.dataset.ipoYear;
    renderCashStrategies();
    return;
  }
  const ipoPat = event.target.closest('[data-ipo-pat]');
  if (ipoPat) {
    state.ipoPatternKey = ipoPat.dataset.ipoPat;
    renderCashStrategies();
    return;
  }
  const chip = event.target.closest('[data-strategy-pat]');
  if (!chip) return;
  state.activeStrategyKey = chip.dataset.strategyPat;
  renderCashStrategies();
});
document.querySelectorAll('[data-filter-score]').forEach((btn) => btn.addEventListener('click', () => {
  state.strategiesMinScore = Number(btn.dataset.filterScore ?? 55);
  document.querySelectorAll('[data-filter-score]').forEach((b) => b.classList.toggle('active', b === btn));
  loadCashStrategies();
}));
document.querySelectorAll('[data-filter-clean]').forEach((btn) => btn.addEventListener('click', () => {
  const raw = btn.dataset.filterClean ?? 'auto';
  state.strategiesMinClean = raw === 'auto' ? 'auto' : Number(raw);
  document.querySelectorAll('[data-filter-clean]').forEach((b) => b.classList.toggle('active', b === btn));
  loadCashStrategies();
}));
document.querySelectorAll('[data-filter-strict]').forEach((btn) => btn.addEventListener('click', () => {
  state.strategiesStrict = Number(btn.dataset.filterStrict ?? 0);
  document.querySelectorAll('[data-filter-strict]').forEach((b) => b.classList.toggle('active', b === btn));
  loadCashStrategies();
}));
$('#strategies-search').addEventListener('input', (event) => { state.strategiesSearch = event.target.value; renderCashStrategies(); });
$('#scan-strategies-live').addEventListener('click', scanCashStrategiesLive);
$('#export-strategies-csv').addEventListener('click', (e) => exportSignals('strategies', e.currentTarget));
$('#strategies-board').addEventListener('click', (event) => {
  if (event.target.closest('a[href], [data-pin-symbol]')) return;
  const analyzeLink = event.target.closest('[data-analyze-symbol]');
  if (analyzeLink) { event.stopPropagation(); openStockAnalysis(analyzeLink.dataset.analyzeSymbol); return; }
  const card = event.target.closest('[data-copy-symbol]');
  if (card) copySymbol(card.dataset.copySymbol, card);
});
$('#strategies-board').addEventListener('keydown', (event) => {
  if ((event.key !== 'Enter' && event.key !== ' ') || !event.target.matches('[data-copy-symbol]')) return;
  event.preventDefault();
  copySymbol(event.target.dataset.copySymbol, event.target);
});
let intradayTickCounter = 0;
renderOptionChainHeaders(); openView(location.hash.slice(1), { updateHash: false }); loadDashboard(); loadPinnedWatchlist(); loadAlerts({ notify: false }); loadOverviewIndexes(); loadSignals(); loadCashSignals(); const dashboardRefreshTimer = IS_DEMO_MODE ? null : setInterval(loadDashboard, 5_000); const workspaceRefreshTimer = IS_DEMO_MODE ? null : setInterval(() => { if (state.activeView === 'overview') loadOverviewIndexes(); if (state.activeView === 'signals') loadSignals(); if (state.activeView === 'cash-signals') loadCashSignals(); if (state.activeView === 'intraday' && state.intradayAutoRefresh && (++intradayTickCounter % 60 === 0)) scanCashIntraday({ silent: true }); if (state.activeView === 'backtest') loadSignalHistory(); if (state.activeView === 'news') loadNews(); if (state.activeView === 'data') { loadFiiDii(); loadBreadthHeatmap(); } if (state.activeView === 'settings') { loadCashHistorySettings(); loadAutoScanSettings(); } }, 5_000);
