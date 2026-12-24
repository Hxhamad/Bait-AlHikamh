export function createLruCache(maxEntries = 300) {
  const store = new Map();

  return {
    get(key) {
      const item = store.get(key);
      if (!item) return null;
      if (Date.now() > item.expiresAt) {
        store.delete(key);
        return null;
      }
      store.delete(key);
      store.set(key, item);
      return item.value;
    },
    set(key, value, ttlMs) {
      if (store.has(key)) store.delete(key);
      if (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        store.delete(oldestKey);
      }
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    get size() {
      return store.size;
    },
    clear() {
      store.clear();
    },
  };
}

export function createRateLimiter() {
  const ipHits = new Map();

  return {
    check(key, maxPerMin = 40) {
      const now = Date.now();
      const windowStart = now - 60_000;
      const arr = (ipHits.get(key) || []).filter((t) => t > windowStart);
      if (arr.length >= maxPerMin) {
        return false;
      }
      arr.push(now);
      ipHits.set(key, arr);
      if (ipHits.size > 500) {
        for (const [k, v] of ipHits) {
          if (v.every((t) => t <= windowStart)) ipHits.delete(k);
        }
      }
      return true;
    },
  };
}

export function createDailyBudget(getLimit) {
  let state = { day: new Date().toISOString().slice(0, 10), count: 0 };

  return {
    consume() {
      const limit = Math.max(0, Number(getLimit() || 0));
      if (limit === 0) return true;
      const today = new Date().toISOString().slice(0, 10);
      if (state.day !== today) {
        state = { day: today, count: 0 };
      }
      if (state.count >= limit) return false;
      state.count += 1;
      return true;
    },
  };
}
