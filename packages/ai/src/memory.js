import { redactValue } from '@aifusion/observability';

/**
 * Tenant-isolated durable conversation memory with automatic PII/secret redaction,
 * sliding-window trimming, and optional summarization hook.
 */
export function createConversationMemory(options = {}) {
  const { maxMessages = 30, redactPII = true, summarizer = null } = options;
  const sessions = new Map(); // `${tenantId}:${conversationId}` -> Array<{ role, content, timestamp }>

  function keyOf(tenantId, conversationId) {
    return `${tenantId || 'default'}:${conversationId}`;
  }

  function getHistory(conversationId, tenantId = null) {
    return [...(sessions.get(keyOf(tenantId, conversationId)) || [])];
  }

  async function append(conversationId, message, tenantId = null) {
    const key = keyOf(tenantId, conversationId);
    const list = sessions.get(key) || [];
    const safeMsg = {
      role: message.role,
      content: redactValue(String(message.content || ''), { redactPII }),
      timestamp: new Date().toISOString()
    };
    list.push(safeMsg);

    if (list.length > maxMessages) {
      const overflow = list.splice(0, list.length - maxMessages);
      if (typeof summarizer === 'function') {
        const summary = await summarizer(overflow);
        list.unshift({
          role: 'system',
          content: `Conversation summary: ${redactValue(String(summary), { redactPII })}`,
          timestamp: new Date().toISOString()
        });
      }
    }

    sessions.set(key, list);
    return safeMsg;
  }

  function clear(conversationId, tenantId = null) {
    sessions.delete(keyOf(tenantId, conversationId));
  }

  function listConversations(tenantId = null) {
    const prefix = `${tenantId || 'default'}:`;
    const ids = [];
    for (const k of sessions.keys()) {
      if (k.startsWith(prefix)) ids.push(k.slice(prefix.length));
    }
    return ids;
  }

  return { getHistory, append, clear, listConversations };
}
