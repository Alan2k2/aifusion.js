function toTokenSet(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1)
  );
}

function jaccardSimilarity(setA, setB) {
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Tenant-scoped semantic response cache that matches near-identical prompts
 * using token similarity, slashing latency and LLM token costs.
 */
export function createSemanticCache(options = {}) {
  const { threshold = 0.82, ttlMs = 300_000, maxEntries = 500 } = options;
  const entries = [];
  let hits = 0;
  let misses = 0;
  let estimatedSavedUsd = 0;

  function pruneExpired() {
    const now = Date.now();
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (now >= entries[i].expiresAt) entries.splice(i, 1);
    }
  }

  function lookup({ tenantId = null, model, promptText }) {
    pruneExpired();
    const targetTokens = toTokenSet(promptText);
    let best = null;
    let bestScore = 0;

    for (const entry of entries) {
      if (entry.tenantId !== (tenantId || 'default') || entry.model !== model) continue;
      const score = jaccardSimilarity(targetTokens, entry.tokens);
      if (score >= threshold && score > bestScore) {
        best = entry;
        bestScore = score;
      }
    }

    if (best) {
      hits += 1;
      estimatedSavedUsd = Number((estimatedSavedUsd + (best.response.usage?.estimatedCostUsd || 0)).toFixed(6));
      return { hit: true, similarity: Number(bestScore.toFixed(4)), response: structuredClone(best.response) };
    }

    misses += 1;
    return { hit: false, similarity: 0, response: null };
  }

  function store({ tenantId = null, model, promptText, response }) {
    pruneExpired();
    if (entries.length >= maxEntries) entries.shift();
    entries.push({
      tenantId: tenantId || 'default',
      model,
      tokens: toTokenSet(promptText),
      response: structuredClone(response),
      expiresAt: Date.now() + ttlMs
    });
  }

  function clear(tenantId = null) {
    if (!tenantId) {
      entries.length = 0;
      return;
    }
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].tenantId === tenantId) entries.splice(i, 1);
    }
  }

  return {
    lookup,
    store,
    clear,
    stats: () => ({ entries: entries.length, hits, misses, estimatedSavedUsd })
  };
}
