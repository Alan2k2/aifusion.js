export function createMetrics() {
  const counters = new Map();
  const histograms = new Map();

  function keyOf(name, labels = {}) {
    const sorted = Object.entries(labels)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    return sorted ? `${name}{${sorted}}` : name;
  }

  return {
    increment(name, value = 1, labels = {}) {
      const k = keyOf(name, labels);
      counters.set(k, (counters.get(k) || 0) + value);
    },
    observe(name, value, labels = {}) {
      const k = keyOf(name, labels);
      const bucket = histograms.get(k) || { count: 0, sum: 0, min: Infinity, max: -Infinity };
      bucket.count += 1;
      bucket.sum += value;
      bucket.min = Math.min(bucket.min, value);
      bucket.max = Math.max(bucket.max, value);
      histograms.set(k, bucket);
    },
    snapshot() {
      const c = Object.fromEntries(counters.entries());
      const h = {};
      for (const [k, v] of histograms.entries()) {
        h[k] = {
          count: v.count,
          sum: v.sum,
          avg: v.count > 0 ? Number((v.sum / v.count).toFixed(3)) : 0,
          min: v.min === Infinity ? 0 : v.min,
          max: v.max === -Infinity ? 0 : v.max
        };
      }
      return { counters: c, histograms: h };
    },
    reset() {
      counters.clear();
      histograms.clear();
    }
  };
}
