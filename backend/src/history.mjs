const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UNITS = new Set(['minutes', 'hours', 'days', 'weeks', 'months']);

function requestError(message) {
  return Object.assign(new Error(message), { statusCode: 400, code: 'LOCAL400' });
}

function parseDate(value, name) {
  if (!DATE.test(value)) throw requestError(`${name} must use YYYY-MM-DD.`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw requestError(`${name} must be a valid calendar date.`);
  return parsed;
}

function dateString(value) { return value.toISOString().slice(0, 10); }

export function validateHistoryRequest({ unit = 'minutes', interval = '15', from, to }) {
  if (!UNITS.has(unit)) throw requestError('unit must be minutes, hours, days, weeks, or months.');
  const numericInterval = Number(interval);
  const validInterval = (unit === 'minutes' && Number.isInteger(numericInterval) && numericInterval >= 1 && numericInterval <= 15)
    || (unit === 'hours' && Number.isInteger(numericInterval) && numericInterval >= 1 && numericInterval <= 5)
    || (['days', 'weeks', 'months'].includes(unit) && numericInterval === 1);
  if (!validInterval) throw requestError('interval is not supported for the selected unit.');

  const toDate = to ? parseDate(to, 'to') : new Date();
  const fromDate = from ? parseDate(from, 'from') : new Date(toDate.getTime() - 30 * 86_400_000);
  const duration = toDate.getTime() - fromDate.getTime();
  if (duration < 0) throw requestError('to must be on or after from.');
  const maximumDuration = unit === 'minutes' && numericInterval <= 15 ? 31 * 86_400_000
    : unit === 'hours' || (unit === 'minutes' && numericInterval > 15) ? 93 * 86_400_000
      : unit === 'days' ? 3_660 * 86_400_000
        : Infinity;
  if (duration > maximumDuration) throw requestError(unit === 'minutes' && numericInterval <= 15 ? 'Historical requests are limited to the latest one month.' : 'The requested range exceeds the Upstox limit for this interval.');
  return { unit, interval: String(numericInterval), from: dateString(fromDate), to: dateString(toDate) };
}

export function normalizeHistoricalCandles(candles = []) {
  return candles.map(([timestamp, open, high, low, close, volume, openInterest]) => ({
    timestamp, open, high, low, close, volume, openInterest
  })).sort((left, right) => new Date(left.timestamp) - new Date(right.timestamp));
}
