export const PINNED_INDEXES = Object.freeze([
  { symbol: 'NIFTY50', displayName: 'NIFTY 50', instrumentKey: 'NSE_INDEX|Nifty 50', exchange: 'NSE', segment: 'NSE_INDEX', sortOrder: 1 },
  { symbol: 'BANKNIFTY', displayName: 'NIFTY BANK', instrumentKey: 'NSE_INDEX|Nifty Bank', exchange: 'NSE', segment: 'NSE_INDEX', sortOrder: 2 },
  { symbol: 'SENSEX', displayName: 'SENSEX', instrumentKey: 'BSE_INDEX|SENSEX', exchange: 'BSE', segment: 'BSE_INDEX', sortOrder: 3 }
]);

export const INDIA_VIX_INDEX = Object.freeze({
  symbol: 'INDIAVIX',
  displayName: 'INDIA VIX',
  instrumentKey: 'NSE_INDEX|India VIX',
  exchange: 'NSE',
  segment: 'NSE_INDEX'
});

export function pinnedIndexForSymbol(symbol) {
  return PINNED_INDEXES.find((index) => index.symbol === String(symbol ?? '').trim().toUpperCase()) ?? null;
}
