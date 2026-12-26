export function createLruCache(maxEntries = 300) {
  const store = new Map();

  function pruneExpired(now = Date.now()) {
    for (const [k, item] of store) {
      if (now > item.expiresAt) store.delete(k);
    }
  }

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
      const now = Date.now();
      pruneExpired(now);
      if (store.has(key)) store.delete(key);
      if (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        store.delete(oldestKey);
      }
      store.set(key, { value, expiresAt: now + ttlMs });
    },
    get size() {
      return store.size;
    },
    clear() {
      store.clear();
    },
  };
}

export function createRateLimiter({ maxKeys = 5000 } = {}) {
  const ipHits = new Map();
  let calls = 0;

  function pruneExpired(windowStart) {
    for (const [k, v] of ipHits) {
      if (v.every((t) => t <= windowStart)) ipHits.delete(k);
    }
  }

  return {
    check(key, maxPerMin = 40) {
      const now = Date.now();
      const windowStart = now - 60_000;
      calls += 1;
      if (calls % 100 === 0 || ipHits.size > Math.min(500, maxKeys)) {
        pruneExpired(windowStart);
      }
      const prev = ipHits.get(key);
      const arr = prev ? prev.filter((t) => t > windowStart) : [];
      if (arr.length >= maxPerMin) {
        if (prev) {
          ipHits.delete(key);
          ipHits.set(key, arr);
        }
        return false;
      }
      arr.push(now);
      if (prev) ipHits.delete(key);
      while (ipHits.size >= maxKeys) {
        const oldestKey = ipHits.keys().next().value;
        if (oldestKey === undefined) break;
        ipHits.delete(oldestKey);
      }
      ipHits.set(key, arr);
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
    refund() {
      const today = new Date().toISOString().slice(0, 10);
      if (state.day === today && state.count > 0) {
        state.count -= 1;
      }
    },
  };
}
