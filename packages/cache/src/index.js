/**
 * Smart LRU cache with TTL, tag-based invalidation, Stale-While-Revalidate (SWR),
 * and single-flight stampede locks (`withLock`).
 */
export function createSmartCache(options = {}) {
  const { maxEntries = 1000, defaultTtlMs = 60_000 } = options;
  const store = new Map(); // key -> { value, freshUntil, staleUntil, tags: Set }
  const inflight = new Map(); // key -> Promise
  let hits = 0;
  let staleHits = 0;
  let misses = 0;

  function touchLRU(key, entry) {
    store.delete(key);
    store.set(key, entry);
  }

  function evictIfNeeded() {
    while (store.size > maxEntries) {
      const oldestKey = store.keys().next().value;
      store.delete(oldestKey);
    }
  }

  function set(key, value, { ttlMs = defaultTtlMs, swrMs = 0, tags = [] } = {}) {
    const now = Date.now();
    const entry = {
      value: structuredClone(value),
      freshUntil: now + ttlMs,
      staleUntil: now + ttlMs + swrMs,
      tags: new Set(tags)
    };
    touchLRU(key, entry);
    evictIfNeeded();
    return value;
  }

  function get(key) {
    const entry = store.get(key);
    if (!entry) {
      misses += 1;
      return undefined;
    }
    const now = Date.now();
    if (now > entry.staleUntil) {
      store.delete(key);
      misses += 1;
      return undefined;
    }
    touchLRU(key, entry);
    hits += 1;
    return structuredClone(entry.value);
  }

  /**
   * Cache-aside with Stale-While-Revalidate + single-flight stampede protection.
   */
  async function getOrSet(key, loader, opts = {}) {
    const now = Date.now();
    const entry = store.get(key);

    if (entry && now <= entry.freshUntil) {
      touchLRU(key, entry);
      hits += 1;
      return structuredClone(entry.value);
    }

    if (entry && now <= entry.staleUntil) {
      staleHits += 1;
      // Refresh asynchronously in background
      if (!inflight.has(key)) {
        const refresh = Promise.resolve()
          .then(() => loader())
          .then((val) => set(key, val, opts))
          .catch(() => {})
          .finally(() => inflight.delete(key));
        inflight.set(key, refresh);
      }
      return structuredClone(entry.value);
    }

    misses += 1;
    if (inflight.has(key)) {
      return structuredClone(await inflight.get(key));
    }

    const work = Promise.resolve()
      .then(() => loader())
      .then((val) => {
        set(key, val, opts);
        return val;
      })
      .finally(() => inflight.delete(key));

    inflight.set(key, work);
    return structuredClone(await work);
  }

  function del(key) {
    return store.delete(key);
  }

  function invalidateTag(tag) {
    let removed = 0;
    for (const [k, entry] of store.entries()) {
      if (entry.tags.has(tag)) {
        store.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  function clear() {
    store.clear();
  }

  return {
    get,
    set,
    getOrSet,
    del,
    invalidateTag,
    clear,
    stats: () => ({ size: store.size, maxEntries, hits, staleHits, misses })
  };
}

export function cachePlugin(options = {}) {
  const cache = createSmartCache(options);
  return {
    name: '@aifusion/cache',
    install(kernel) {
      kernel.container.value('cache.smart', cache);
      kernel.extendContext(() => ({ cache }));
    }
  };
}
