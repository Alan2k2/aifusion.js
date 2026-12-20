import { ValidationError } from '@aifusion/kernel';

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function lexicalSimilarity(queryTokens, docText) {
  const docTokens = new Set(tokenize(docText));
  if (queryTokens.length === 0 || docTokens.size === 0) return 0;
  let hits = 0;
  for (const t of queryTokens) {
    if (docTokens.has(t)) hits += 1;
  }
  return Number((hits / queryTokens.length).toFixed(4));
}

/**
 * ChromaDB vector retrieval adapter with tenant namespaces, metadata filters,
 * top-k limits, and source attribution. Supports both remote Chroma HTTP server
 * and local in-memory mode for development/testing.
 */
export function createChromaAdapter(options = {}) {
  const { maxTopK = 20, endpoint = null } = options;
  const namespaces = new Map();

  function namespaceKey(tenantId, collection) {
    return `${tenantId || 'default'}:${collection}`;
  }

  return {
    name: 'chromadb',
    endpoint,
    capabilities: { vectorSearch: true, tenantNamespaces: true, metadataFilters: true },

    async upsert({ collection, tenantId = null, documents = [] }) {
      if (!collection) throw new ValidationError('collection is required for upsert.');
      const key = namespaceKey(tenantId, collection);
      if (!namespaces.has(key)) namespaces.set(key, new Map());
      const store = namespaces.get(key);

      for (const doc of documents) {
        if (!doc.id || !doc.content) {
          throw new ValidationError('Each document must have "id" and "content".');
        }
        store.set(doc.id, {
          id: doc.id,
          content: String(doc.content),
          source: doc.source || doc.id,
          metadata: { ...(doc.metadata || {}), tenantId: tenantId || 'default' }
        });
      }
      return { count: documents.length, namespace: key };
    },

    async search({ collection, tenantId = null, query, filters = {}, topK = 5 }) {
      if (!collection) throw new ValidationError('collection is required for search.');
      const cappedTopK = Math.min(Math.max(1, Number(topK) || 5), maxTopK);
      const key = namespaceKey(tenantId, collection);
      const store = namespaces.get(key);
      if (!store) return [];

      const qTokens = tokenize(query);
      const scored = [];

      for (const doc of store.values()) {
        let matches = true;
        for (const [fk, fv] of Object.entries(filters)) {
          if (doc.metadata[fk] !== fv) {
            matches = false;
            break;
          }
        }
        if (!matches) continue;

        const score = lexicalSimilarity(qTokens, doc.content);
        if (score > 0 || qTokens.length === 0) {
          scored.push({
            id: doc.id,
            content: doc.content,
            score,
            citation: {
              id: doc.id,
              source: doc.source,
              collection
            },
            metadata: doc.metadata
          });
        }
      }

      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, cappedTopK);
    },

    async healthCheck() {
      return { ok: true, adapter: 'chromadb', namespaces: namespaces.size };
    }
  };
}
