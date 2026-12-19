import { analyzeOptionChain } from './option-analysis.mjs';
import { analyzePriceHistory, buildBtstSignal, buildCombinedSignal } from './market-signal.mjs';

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function compactSignalRecord(instrument, optionAnalysis, chartAnalysis, signal, scannedAt = Date.now()) {
  return {
    symbol: instrument.symbol, displayName: instrument.displayName, instrumentKey: instrument.instrumentKey,
    isIndex: Boolean(instrument.isIndex), signal: signal.headline, confidence: signal.confidence, score: signal.score ?? 0,
    chartBias: chartAnalysis.bias ?? 'Unavailable', optionBias: optionAnalysis.headline ?? 'Unavailable',
    spot: optionAnalysis.metrics?.spot ?? null, pcr: optionAnalysis.metrics?.pcr ?? null,
    supportStrike: optionAnalysis.levels?.supportWall?.strike ?? null, resistanceStrike: optionAnalysis.levels?.resistanceWall?.strike ?? null,
    expiry: optionAnalysis.metrics?.expiry ?? null, chainRows: optionAnalysis.metrics?.rows ?? 0, scannedAt
  };
}

export function createSignalScanner({ getUniverse, getChain, getHistory, getBenchmarkHistory = null, saveRecord, clearRecords, intervalMs = 145, onComplete = null }) {
  const state = { status: 'idle', total: 0, completed: 0, succeeded: 0, failed: 0, startedAt: null, completedAt: null, currentSymbol: null, lastError: null };
  let nextRequestAt = 0;

  async function pace() {
    const now = Date.now();
    const scheduledAt = Math.max(now, nextRequestAt);
    nextRequestAt = scheduledAt + intervalMs;
    if (scheduledAt > now) await wait(scheduledAt - now);
  }
  async function request(load) {
    await pace();
    try { return await load(); }
    catch (error) {
      if (error?.status === 429) { await wait(1_500); return load(); }
      throw error;
    }
  }
  async function inspect(instrument, benchmarkChart = null) {
    const chain = await request(() => getChain(instrument));
    const candles = await request(() => getHistory(instrument));
    const optionAnalysis = analyzeOptionChain(chain);
    const chartAnalysis = analyzePriceHistory(candles);
    const signal = buildCombinedSignal(optionAnalysis, chartAnalysis, benchmarkChart);
    if (!signal.available) throw new Error('Insufficient option-chain or daily-chart data for a combined signal.');
    return { ...compactSignalRecord(instrument, optionAnalysis, chartAnalysis, signal), rankScore: signal.rankScore ?? null, btst: buildBtstSignal(optionAnalysis) };
  }
  async function run() {
    const universe = getUniverse();
    Object.assign(state, { status: 'running', total: universe.length, completed: 0, succeeded: 0, failed: 0, startedAt: Date.now(), completedAt: null, currentSymbol: null, lastError: null });
    clearRecords();
    let benchmarkChart = null;
    if (typeof getBenchmarkHistory === 'function') {
      try {
        const benchCandles = await getBenchmarkHistory();
        const analysis = analyzePriceHistory(benchCandles);
        if (analysis.available) benchmarkChart = analysis;
      } catch { /* Proceed cleanly if benchmark history unavailable */ }
    }
    for (const instrument of universe) {
      state.currentSymbol = instrument.symbol;
      try { saveRecord(await inspect(instrument, benchmarkChart)); state.succeeded += 1; }
      catch (error) { state.failed += 1; state.lastError = `${instrument.symbol}: ${error.message}`; }
      finally { state.completed += 1; }
    }
    Object.assign(state, { status: 'complete', completedAt: Date.now(), currentSymbol: null });
    if (typeof onComplete === 'function') {
      try { onComplete({ succeeded: state.succeeded, completed: state.completed }); } catch { /* Best-effort post-scan snapshot */ }
    }
  }
  return {
    start() { if (state.status !== 'running') void run(); return this.status(); },
    status() { return { ...state }; }
  };
}
