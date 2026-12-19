function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value, digits = 2) {
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function splitThemes(rawTheme) {
  const parts = String(rawTheme ?? '')
    .split(/[;|]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? [...new Set(parts)] : ['Unclassified'];
}

export function institutionalRegime(series = []) {
  const rows = Array.isArray(series) ? series : [];
  const latest = rows.at(-1) ?? null;
  const last5 = rows.slice(-5);
  const sum = (list, field) => round(list.reduce((total, row) => total + (finite(row?.[field]) ?? 0), 0), 2);
  const fiiLatestNet = latest ? finite(latest.fiiNet) : null;
  const diiLatestNet = latest ? finite(latest.diiNet) : null;
  const combinedLatestNet = fiiLatestNet != null && diiLatestNet != null ? round(fiiLatestNet + diiLatestNet, 2) : null;
  const fii5dNet = last5.length ? sum(last5, 'fiiNet') : null;
  const dii5dNet = last5.length ? sum(last5, 'diiNet') : null;
  const combined5dNet = fii5dNet != null && dii5dNet != null ? round(fii5dNet + dii5dNet, 2) : null;

  let regime = 'Awaiting institutional sync';
  let tone = 'neutral';
  if (fiiLatestNet != null && diiLatestNet != null) {
    if (fiiLatestNet > 0 && diiLatestNet > 0) {
      regime = 'Dual institutional buying';
      tone = 'positive';
    } else if (fiiLatestNet < 0 && diiLatestNet > Math.abs(fiiLatestNet) * 0.85) {
      regime = 'DII absorbing FII supply';
      tone = 'neutral';
    } else if (fiiLatestNet > 0 && diiLatestNet <= 0) {
      regime = 'FII-led inflow';
      tone = 'positive';
    } else if (fiiLatestNet < 0 && diiLatestNet <= 0) {
      regime = 'Dual institutional selling';
      tone = 'negative';
    } else {
      regime = 'Net institutional supply';
      tone = 'negative';
    }
  }

  return {
    latestDate: latest?.tradingDate ?? null,
    fiiLatestNet,
    diiLatestNet,
    combinedLatestNet,
    fii5dNet,
    dii5dNet,
    combined5dNet,
    regime,
    tone
  };
}

function summarizeGroup(name, members, totalMembers) {
  const withChange = members.filter((member) => member.dayPct != null);
  const withFiveDay = members.filter((member) => member.fiveDayPct != null);
  const advancing = withChange.filter((member) => member.dayPct > 0.05).length;
  const declining = withChange.filter((member) => member.dayPct < -0.05).length;
  const unchanged = Math.max(0, withChange.length - advancing - declining);
  const breadthPct = withChange.length ? round((advancing / withChange.length) * 100, 1) : null;
  const avgChangePct = withChange.length
    ? round(withChange.reduce((sum, member) => sum + member.dayPct, 0) / withChange.length, 2)
    : null;
  const avgFiveDayPct = withFiveDay.length
    ? round(withFiveDay.reduce((sum, member) => sum + member.fiveDayPct, 0) / withFiveDay.length, 2)
    : null;
  const momentumNowCount = members.filter((member) => ['Momentum now', 'BTST — Momentum Breakout', 'BTST — Strong Close', 'Swing — Base Breakout'].includes(member.signal)).length;
  const momentumBuildingCount = members.filter((member) => ['Momentum building', 'Swing — Consolidation Breakout', 'Ride the Trend — EMA Pullback', 'Pullback Buy — EMA Dip & Retest', 'Breakout Retest'].includes(member.signal)).length;

  const sortedByMove = members.slice().sort((left, right) => {
    const lPct = left.dayPct ?? -9999;
    const rPct = right.dayPct ?? -9999;
    return rPct - lPct || left.symbol.localeCompare(right.symbol);
  });
  const leaders = withChange
    .slice()
    .sort((left, right) => right.dayPct - left.dayPct)
    .slice(0, 3)
    .map((item) => ({
      symbol: item.symbol,
      displayName: item.displayName,
      dayPct: round(item.dayPct, 2),
      signal: item.signal ?? null
    }));
  const stocks = sortedByMove.slice(0, 120).map((item) => ({
    symbol: item.symbol,
    displayName: item.displayName,
    sector: item.sector,
    industry: item.industry,
    businessTheme: item.businessTheme,
    businessSpecialization: item.businessSpecialization,
    segment: item.segment,
    ...(item.exchangeToken ? { exchangeToken: item.exchangeToken } : {}),
    lastPrice: item.lastPrice,
    dayPct: round(item.dayPct, 2),
    fiveDayPct: round(item.fiveDayPct, 2),
    signal: item.signal ?? null,
    rankScore: item.rankScore ?? null
  }));
  const heatScore = round(
    ((breadthPct ?? 50) - 50) * 0.8
    + (avgChangePct ?? 0) * 10
    + momentumNowCount * 4
    + momentumBuildingCount * 2,
    2
  );

  return {
    name,
    total: totalMembers ?? members.length,
    priced: withChange.length,
    advancing,
    declining,
    unchanged,
    breadthPct,
    avgChangePct,
    avgFiveDayPct,
    momentumNowCount,
    momentumBuildingCount,
    signalCount: momentumNowCount + momentumBuildingCount,
    heatScore,
    leaders,
    stocks
  };
}

function aggregateByKey(rows, keysSelector, minMembers = 2, limit = 36) {
  const buckets = new Map();
  for (const row of rows) {
    for (const key of keysSelector(row)) {
      const normalized = String(key ?? '').trim() || 'Unclassified';
      const list = buckets.get(normalized) ?? [];
      list.push(row);
      buckets.set(normalized, list);
    }
  }
  const groups = [];
  for (const [name, members] of buckets.entries()) {
    if (members.length < minMembers || name === 'Unclassified') continue;
    groups.push(summarizeGroup(name, members, members.length));
  }
  return groups
    .sort((left, right) => (
      ((right.breadthPct ?? -1) - (left.breadthPct ?? -1))
      || ((right.avgChangePct ?? -99) - (left.avgChangePct ?? -99))
      || (right.signalCount - left.signalCount)
      || (right.total - left.total)
    ))
    .slice(0, limit);
}

/** Builds Sector and Business Theme breadth heatmaps alongside FII/DII institutional flow context. */
export function computeMarketBreadth({ stocks = [], fiiDii = [] }) {
  const enriched = stocks.map((row) => {
    const lastPrice = finite(row.lastPrice);
    const prevClose = finite(row.previousClose);
    const fiveBase = finite(row.fiveSessionBase);
    const dayPct = lastPrice != null && prevClose != null && prevClose > 0
      ? ((lastPrice - prevClose) / prevClose) * 100
      : null;
    const fiveDayPct = lastPrice != null && fiveBase != null && fiveBase > 0
      ? ((lastPrice - fiveBase) / fiveBase) * 100
      : null;
    return {
      symbol: row.symbol,
      displayName: row.displayName,
      sector: String(row.sector ?? '').trim() || 'Unclassified',
      industry: String(row.industry ?? '').trim() || 'Unclassified',
      businessTheme: String(row.businessTheme ?? '').trim(),
      businessSpecialization: String(row.businessSpecialization ?? '').trim(),
      segment: row.segment ?? 'CASH',
      ...(row.exchangeToken ? { exchangeToken: row.exchangeToken } : {}),
      lastPrice: round(lastPrice, 2),
      signal: row.signal ?? null,
      rankScore: row.rankScore ?? null,
      dayPct,
      fiveDayPct
    };
  });

  const priced = enriched.filter((item) => item.dayPct != null);
  const advancing = priced.filter((item) => item.dayPct > 0.05).length;
  const declining = priced.filter((item) => item.dayPct < -0.05).length;
  const unchanged = Math.max(0, priced.length - advancing - declining);
  const medianChangePct = priced.length ? round(median(priced.map((item) => item.dayPct)), 2) : null;
  const breadthPct = priced.length ? round((advancing / priced.length) * 100, 1) : null;

  return {
    updatedAt: Date.now(),
    marketBreadth: {
      total: enriched.length,
      priced: priced.length,
      advancing,
      declining,
      unchanged,
      breadthPct,
      medianChangePct,
      momentumNowCount: enriched.filter((item) => ['Momentum now', 'BTST — Momentum Breakout', 'BTST — Strong Close', 'Swing — Base Breakout'].includes(item.signal)).length,
      momentumBuildingCount: enriched.filter((item) => ['Momentum building', 'Swing — Consolidation Breakout', 'Ride the Trend — EMA Pullback', 'Pullback Buy — EMA Dip & Retest', 'Breakout Retest'].includes(item.signal)).length
    },
    institutionalContext: institutionalRegime(fiiDii),
    themes: aggregateByKey(enriched, (row) => splitThemes(row.businessTheme), 2, 36),
    industries: aggregateByKey(enriched, (row) => [row.industry], 1, 80),
    sectors: aggregateByKey(enriched, (row) => [row.sector], 2, 30)
  };
}
