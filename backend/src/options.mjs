const RELATIVE_EXPIRIES = new Set(['current_week', 'next_week', 'far_week', 'current_month', 'next_month', 'far_month']);
const DATE_EXPIRY = /^\d{4}-\d{2}-\d{2}$/;

export function validateExpiry(expiry, { required = false } = {}) {
  if (expiry == null || expiry === '') {
    if (required) throw Object.assign(new Error('expiry is required for an option chain.'), { statusCode: 400, code: 'LOCAL400' });
    return null;
  }
  if (RELATIVE_EXPIRIES.has(expiry) || DATE_EXPIRY.test(expiry)) return expiry;
  throw Object.assign(new Error('expiry must be YYYY-MM-DD or a supported relative expiry keyword.'), { statusCode: 400, code: 'LOCAL400' });
}

export function createOptionResponseCache({ maxEntries = 250 } = {}) {
  const entries = new Map();
  const inFlight = new Map();
  function pruneExpired(ttlMs, now = Date.now()) {
    for (const [key, item] of entries) {
      if (now - item.savedAt >= Math.max(ttlMs, item.ttlMs ?? ttlMs)) entries.delete(key);
    }
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }
  return {
    async get(key, ttlMs, load) {
      const now = Date.now();
      const previous = entries.get(key);
      if (previous && now - previous.savedAt < ttlMs) return previous.value;
      if (inFlight.has(key)) return inFlight.get(key);
      const pending = Promise.resolve().then(load).then((value) => {
        entries.set(key, { value, savedAt: Date.now(), ttlMs });
        if (entries.size > maxEntries) pruneExpired(ttlMs);
        return value;
      }).finally(() => {
        inFlight.delete(key);
      });
      inFlight.set(key, pending);
      return pending;
    },
    invalidateMatching(substring) {
      if (!substring) return 0;
      let removed = 0;
      for (const key of entries.keys()) {
        if (key.includes(substring)) {
          entries.delete(key);
          removed += 1;
        }
      }
      return removed;
    }
  };
}
