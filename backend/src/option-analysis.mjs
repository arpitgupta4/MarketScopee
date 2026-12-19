const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const round = (value, digits = 2) => Number(value.toFixed(digits));
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function optionSide(row, side) {
  const option = row?.[`${side}_options`] ?? {};
  const market = option.market_data ?? {};
  const greeks = option.option_greeks ?? {};
  return {
    oi: finite(market.oi), previousOi: finite(market.prev_oi), volume: finite(market.volume),
    ltp: finite(market.ltp), iv: finite(greeks.iv), delta: finite(greeks.delta)
  };
}

function peak(rows, selector) { return rows.reduce((best, row) => !best || selector(row) > selector(best) ? row : best, null); }

function maxPain(rows) {
  const losses = rows.map(({ strike: settlement }) => ({ settlement, loss: rows.reduce((sum, row) => sum
    + row.call.oi * Math.max(0, settlement - row.strike)
    + row.put.oi * Math.max(0, row.strike - settlement), 0) }));
  return losses.reduce((best, item) => !best || item.loss < best.loss ? item : best, null)?.settlement ?? null;
}

function ratio(numerator, denominator) { return denominator > 0 ? numerator / denominator : null; }
function compactWall(row, side) { return row ? { strike: row.strike, oi: row[side].oi, oiChange: row[side].oi - row[side].previousOi, volume: row[side].volume } : null; }

function proximityWeight(strike, spot, bandwidthPct = 0.045) {
  if (!spot || spot <= 0) return 1;
  const distance = (strike - spot) / (spot * bandwidthPct);
  return Math.exp(-0.5 * distance * distance);
}

/** Converts a raw Upstox chain snapshot into explainable, proximity-weighted positioning metrics. */
export function analyzeOptionChain(chain) {
  const rows = (Array.isArray(chain) ? chain : []).map((row) => ({
    strike: finite(row.strike_price), spot: finite(row.underlying_spot_price), expiry: row.expiry ?? null,
    call: optionSide(row, 'call'), put: optionSide(row, 'put')
  })).filter((row) => row.strike > 0).sort((a, b) => a.strike - b.strike);
  if (!rows.length) return { available: false, headline: 'No option-chain rows available', explanation: 'Upstox did not return enough contracts for this expiry.', signals: [], levels: {}, metrics: {} };

  const spot = rows.find((row) => row.spot > 0)?.spot ?? null;
  const atm = spot == null ? null : rows.reduce((best, row) => !best || Math.abs(row.strike - spot) < Math.abs(best.strike - spot) ? row : best, null);
  const totals = rows.reduce((sum, row) => {
    const w = rows.length >= 7 ? proximityWeight(row.strike, spot) : 1;
    const callChg = row.call.oi - row.call.previousOi;
    const putChg = row.put.oi - row.put.previousOi;
    return {
      callOi: sum.callOi + row.call.oi,
      putOi: sum.putOi + row.put.oi,
      weightedCallOi: sum.weightedCallOi + row.call.oi * w,
      weightedPutOi: sum.weightedPutOi + row.put.oi * w,
      callVolume: sum.callVolume + row.call.volume,
      putVolume: sum.putVolume + row.put.volume,
      callOiChange: sum.callOiChange + callChg,
      putOiChange: sum.putOiChange + putChg,
      weightedCallOiChange: sum.weightedCallOiChange + callChg * w,
      weightedPutOiChange: sum.weightedPutOiChange + putChg * w
    };
  }, { callOi: 0, putOi: 0, weightedCallOi: 0, weightedPutOi: 0, callVolume: 0, putVolume: 0, callOiChange: 0, putOiChange: 0, weightedCallOiChange: 0, weightedPutOiChange: 0 });

  const pcr = ratio(totals.putOi, totals.callOi);
  const activePcr = rows.length >= 7 ? (ratio(totals.weightedPutOi, totals.weightedCallOi) ?? pcr) : pcr;
  const volumePcr = ratio(totals.putVolume, totals.callVolume);

  // Restrict wall search to ±10% of spot on deep chains so far-OTM lottery strikes do not mask active walls.
  const putZoneAll = rows.filter((row) => spot == null || row.strike <= spot);
  const putZoneActive = rows.length >= 7 && spot ? putZoneAll.filter((row) => row.strike >= spot * 0.9) : putZoneAll;
  const putPool = putZoneActive.some((row) => row.put.oi > 0) ? putZoneActive : (putZoneAll.length ? putZoneAll : rows);
  const putWall = peak(putPool, (row) => row.put.oi);

  const callZoneAll = rows.filter((row) => spot == null || row.strike >= spot);
  const callZoneActive = rows.length >= 7 && spot ? callZoneAll.filter((row) => row.strike <= spot * 1.1) : callZoneAll;
  const callPool = callZoneActive.some((row) => row.call.oi > 0) ? callZoneActive : (callZoneAll.length ? callZoneAll : rows);
  const callWall = peak(callPool, (row) => row.call.oi);

  const pain = maxPain(rows);
  const straddle = atm ? atm.call.ltp + atm.put.ltp : null;
  const atmIndex = atm ? rows.indexOf(atm) : -1;
  const nearAtmRows = atmIndex < 0 ? [] : rows.filter((_, index) => Math.abs(index - atmIndex) <= 1);
  const nearAtmCallOiChange = nearAtmRows.reduce((sum, row) => sum + row.call.oi - row.call.previousOi, 0);
  const nearAtmPutOiChange = nearAtmRows.reduce((sum, row) => sum + row.put.oi - row.put.previousOi, 0);
  const nearAtmCallVolume = nearAtmRows.reduce((sum, row) => sum + row.call.volume, 0);
  const nearAtmPutVolume = nearAtmRows.reduce((sum, row) => sum + row.put.volume, 0);
  const nearAtmCallOiChanges = nearAtmRows.map((row) => ({ strike: row.strike, change: row.call.oi - row.call.previousOi }));
  const nearAtmNegativeCallOiStrikes = nearAtmCallOiChanges.filter((row) => row.change < 0).length;
  const nearAtmPositiveCallOiStrikes = nearAtmCallOiChanges.filter((row) => row.change > 0).length;
  const impliedMovePercent = spot && straddle ? (straddle / spot) * 100 : null;
  const ivSkew = atm && atm.put.iv && atm.call.iv ? atm.put.iv - atm.call.iv : null;

  // Bounded [-1, +1] net writing imbalance works cleanly even when one or both OI changes are negative (unwinding).
  const activeOiChangeDenom = Math.abs(totals.weightedPutOiChange) + Math.abs(totals.weightedCallOiChange);
  const oiImbalance = activeOiChangeDenom > 0 ? (totals.weightedPutOiChange - totals.weightedCallOiChange) / activeOiChangeDenom : 0;
  const nearAtmDenom = Math.abs(nearAtmPutOiChange) + Math.abs(nearAtmCallOiChange);
  const nearAtmImbalance = nearAtmDenom > 0 ? (nearAtmPutOiChange - nearAtmCallOiChange) / nearAtmDenom : 0;

  const effectivePcr = activePcr ?? pcr;
  const pcrScore = effectivePcr == null ? 0 : effectivePcr >= 1.15 ? 1 : effectivePcr <= 0.85 ? -1 : 0;
  const wallScore = !putWall || !callWall ? 0 : putWall.put.oi > callWall.call.oi * 1.15 ? 1 : callWall.call.oi > putWall.put.oi * 1.15 ? -1 : 0;
  const oiChangeScore = oiImbalance >= 0.2 ? 1 : oiImbalance <= -0.2 ? -1 : 0;
  const nearAtmScore = nearAtmRows.length >= 2 && nearAtmDenom > 0 ? (nearAtmImbalance >= 0.25 ? 1 : nearAtmImbalance <= -0.25 ? -1 : 0) : 0;
  const score = clamp(pcrScore + wallScore + oiChangeScore + nearAtmScore, -4, 4);
  const bias = score >= 2 ? 'Bullish positioning bias' : score <= -2 ? 'Bearish positioning bias' : 'Balanced positioning';
  const confidence = rows.length >= 12 && Math.abs(score) >= 3 ? 'High' : rows.length >= 12 && (pcrScore !== 0 || wallScore !== 0 || oiChangeScore !== 0) ? 'Moderate' : 'Low';
  const pcrDisplay = activePcr == null ? null : round(activePcr);
  const pcrText = pcr == null ? 'PCR is unavailable because call OI is zero.' : `Active PCR is ${pcrDisplay} (raw ${round(pcr)}; ${pcrScore > 0 ? 'put OI dominates near spot' : pcrScore < 0 ? 'call OI dominates near spot' : 'broadly balanced OI'}).`;
  const wallText = putWall && callWall ? `Active put wall is at ${putWall.strike}; call wall is at ${callWall.strike}.` : 'OI concentration is incomplete.';

  return {
    available: true, headline: bias, confidence,
    explanation: `${pcrText} ${wallText} This is a current derivative-positioning read, not a price target or trade instruction.`,
    levels: {
      supportWall: compactWall(putWall, 'put'),
      resistanceWall: compactWall(callWall, 'call'),
      maxPain: pain,
      atmStrike: atm?.strike ?? null,
      expectedLower: spot && straddle ? round(spot - straddle) : null,
      expectedUpper: spot && straddle ? round(spot + straddle) : null
    },
    metrics: {
      spot, expiry: rows[0].expiry, rows: rows.length, totalCallOi: totals.callOi, totalPutOi: totals.putOi,
      pcr: pcr == null ? null : round(pcr), activePcr: pcrDisplay, volumePcr: volumePcr == null ? null : round(volumePcr),
      callOiChange: totals.callOiChange, putOiChange: totals.putOiChange,
      oiImbalance: round(oiImbalance, 3), nearAtmImbalance: round(nearAtmImbalance, 3), optionScore: score,
      nearAtmStrikes: nearAtmRows.map((row) => row.strike), nearAtmCallOiChange, nearAtmPutOiChange,
      nearAtmCallVolume, nearAtmPutVolume,
      nearAtmCallOiChanges, nearAtmNegativeCallOiStrikes, nearAtmPositiveCallOiStrikes,
      callVolume: totals.callVolume, putVolume: totals.putVolume, impliedMove: straddle == null ? null : round(straddle),
      impliedMovePercent: impliedMovePercent == null ? null : round(impliedMovePercent), ivSkew: ivSkew == null ? null : round(ivSkew),
      atmCallIv: atm?.call?.iv > 0 ? round(atm.call.iv) : null,
      atmPutIv: atm?.put?.iv > 0 ? round(atm.put.iv) : null
    },
    signals: [
      { label: 'Open-interest balance', value: pcr == null ? '—' : `PCR ${round(pcr)}${activePcr != null && Math.abs(activePcr - pcr) >= 0.05 ? ` (${pcrDisplay} near ATM)` : ''}`, detail: pcrText, tone: pcrScore > 0 ? 'positive' : pcrScore < 0 ? 'negative' : 'neutral' },
      { label: 'Positioning walls', value: putWall && callWall ? `${putWall.strike} / ${callWall.strike}` : '—', detail: 'Active put wall / call wall near spot — concentration acts as a derivative barrier reference.', tone: wallScore > 0 ? 'positive' : wallScore < 0 ? 'negative' : 'neutral' },
      { label: 'Max pain', value: pain == null ? '—' : String(pain), detail: 'Strike with the lowest theoretical expiry payout across the current chain OI.', tone: 'neutral' },
      { label: 'Implied move', value: impliedMovePercent == null ? '—' : `±${round(impliedMovePercent)}%`, detail: spot && straddle ? `ATM straddle implies ${round(spot - straddle)} – ${round(spot + straddle)} expiry band.` : 'Derived from the ATM straddle; market-implied range, not a forecast.', tone: 'neutral' },
      { label: 'IV skew', value: ivSkew == null ? '—' : `${ivSkew >= 0 ? '+' : ''}${round(ivSkew)} pts`, detail: 'ATM put IV minus call IV. Positive skew signals stronger downside hedging demand.', tone: ivSkew != null && ivSkew > 0.75 ? 'negative' : ivSkew != null && ivSkew < -0.75 ? 'positive' : 'neutral' },
      { label: 'OI change flow', value: `${totals.putOiChange >= 0 ? '+' : ''}${totals.putOiChange.toLocaleString('en-IN')} / ${totals.callOiChange >= 0 ? '+' : ''}${totals.callOiChange.toLocaleString('en-IN')}`, detail: `Proximity-weighted net OI imbalance ${oiImbalance >= 0 ? '+' : ''}${round(oiImbalance * 100, 1)}% (put build minus call build).`, tone: oiChangeScore > 0 ? 'positive' : oiChangeScore < 0 ? 'negative' : 'neutral' }
    ]
  };
}
