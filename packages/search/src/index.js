function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 99;
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightText(text, queryTokens) {
  let safe = escapeHtml(text);
  for (const tok of queryTokens) {
    if (tok.length < 2) continue;
    const re = new RegExp(`(${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    safe = safe.replace(re, '<mark>$1</mark>');
  }
  return safe;
}

/**
 * Full-text search engine with weighted fields, fuzzy typo tolerance,
 * tenant scoping, facet counts, and safe HTML highlighting.
 */
export function createSearchEngine() {
  const indexes = new Map(); // indexName -> Map<docId, { doc, tenantId }>

  function getIndex(name) {
    if (!indexes.has(name)) indexes.set(name, new Map());
    return indexes.get(name);
  }

  function index(indexName, doc, { tenantId = 'default' } = {}) {
    if (!doc?.id) throw new Error('Search document requires an "id" field.');
    getIndex(indexName).set(doc.id, { doc: structuredClone(doc), tenantId });
    return doc;
  }

  function indexMany(indexName, docs = [], opts = {}) {
    for (const d of docs) index(indexName, d, opts);
    return docs.length;
  }

  function remove(indexName, docId) {
    return getIndex(indexName).delete(docId);
  }

  function query(
    indexName,
    {
      q = '',
      tenantId = 'default',
      fields = null,
      weights = {},
      filters = {},
      facets = [],
      fuzzy = true,
      highlightField = null,
      limit = 20
    } = {}
  ) {
    const idx = indexes.get(indexName);
    if (!idx) return { hits: [], total: 0, facets: {} };

    const qTokens = tokenize(q);
    const facetCounts = {};
    for (const f of facets) facetCounts[f] = {};

    const scored = [];

    for (const entry of idx.values()) {
      if (entry.tenantId !== tenantId) continue;
      const doc = entry.doc;

      // Exact metadata filters
      let passes = true;
      for (const [fk, fv] of Object.entries(filters)) {
        if (doc[fk] !== fv) {
          passes = false;
          break;
        }
      }
      if (!passes) continue;

      let score = 0;
      if (qTokens.length === 0) {
        score = 1;
      } else {
        const searchFields = fields || Object.keys(doc).filter((k) => typeof doc[k] === 'string' || Array.isArray(doc[k]));
        for (const field of searchFields) {
          const val = Array.isArray(doc[field]) ? doc[field].join(' ') : String(doc[field] ?? '');
          const docTokens = tokenize(val);
          const weight = weights[field] ?? 1;

          for (const qt of qTokens) {
            if (docTokens.includes(qt)) {
              score += 2 * weight;
            } else if (docTokens.some((dt) => dt.startsWith(qt))) {
              score += 1.5 * weight;
            } else if (fuzzy && qt.length >= 4 && docTokens.some((dt) => levenshtein(qt, dt) <= 1)) {
              score += 1 * weight;
            }
          }
        }
      }

      if (score > 0) {
        for (const f of facets) {
          const fVal = doc[f];
          if (fVal !== undefined && fVal !== null) {
            facetCounts[f][String(fVal)] = (facetCounts[f][String(fVal)] || 0) + 1;
          }
        }
        const hit = {
          score: Number(score.toFixed(3)),
          doc: structuredClone(doc),
          ...(highlightField && doc[highlightField]
            ? { highlight: highlightText(doc[highlightField], qTokens) }
            : {})
        };
        scored.push(hit);
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return {
      total: scored.length,
      hits: scored.slice(0, limit),
      facets: facetCounts
    };
  }

  return { index, indexMany, remove, query };
}

export function searchPlugin() {
  const engine = createSearchEngine();
  return {
    name: '@aifusion/search',
    install(kernel) {
      kernel.container.value('search.engine', engine);
      kernel.extendContext((_k, overrides) => {
        const tenantId = overrides.tenant || 'default';
        return {
          search: {
            index: (idx, doc) => engine.index(idx, doc, { tenantId }),
            indexMany: (idx, docs) => engine.indexMany(idx, docs, { tenantId }),
            remove: engine.remove,
            query: (idx, opts = {}) => engine.query(idx, { tenantId, ...opts })
          }
        };
      });
    }
  };
}
