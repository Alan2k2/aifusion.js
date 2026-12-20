/**
 * Splits long documents into overlapping, citation-ready chunks for RAG ingestion.
 */
export function chunkDocument({
  idPrefix = 'chunk',
  source = 'document',
  text = '',
  chunkSize = 400,
  overlap = 60,
  metadata = {}
}) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  const safeSize = Math.max(50, Number(chunkSize) || 400);
  const safeOverlap = Math.min(safeSize - 10, Math.max(0, Number(overlap) || 0));
  const step = safeSize - safeOverlap;

  const chunks = [];
  let index = 0;
  let cursor = 0;

  while (cursor < clean.length) {
    let end = Math.min(clean.length, cursor + safeSize);
    // Prefer breaking on whitespace if not at end of document
    if (end < clean.length) {
      const lastSpace = clean.lastIndexOf(' ', end);
      if (lastSpace > cursor + Math.floor(safeSize * 0.6)) {
        end = lastSpace;
      }
    }
    const slice = clean.slice(cursor, end).trim();
    if (slice) {
      chunks.push({
        id: `${idPrefix}-${index}`,
        source,
        content: slice,
        metadata: {
          ...metadata,
          source,
          chunkIndex: index,
          charStart: cursor,
          charEnd: end
        }
      });
      index += 1;
    }
    if (end >= clean.length) break;
    cursor = Math.max(cursor + 1, end - safeOverlap);
    if (cursor >= clean.length) break;
    // Safety bound
    if (index > 10_000) break;
  }

  return chunks;
}
