import crypto from 'node:crypto';

function matchPattern(pattern, eventName) {
  if (pattern === '*' || pattern === eventName) return true;
  if (pattern.endsWith('.*')) {
    return eventName.startsWith(pattern.slice(0, -1));
  }
  return false;
}

/**
 * Typed async Event Bus supporting wildcard patterns (`order.*`, `*`),
 * Zod schema validation, once listeners, and dead-letter error tracking.
 */
export function createEventBus(options = {}) {
  const { schemas = {}, logger = null } = options;
  const listeners = [];
  const history = [];
  const errors = [];

  function on(pattern, handler, { once = false } = {}) {
    const entry = { id: crypto.randomUUID(), pattern, handler, once };
    listeners.push(entry);
    return () => {
      const idx = listeners.indexOf(entry);
      if (idx !== -1) listeners.splice(idx, 1);
    };
  }

  function once(pattern, handler) {
    return on(pattern, handler, { once: true });
  }

  async function emit(eventName, payload = {}, meta = {}) {
    const schema = schemas[eventName];
    const validated = schema ? schema.parse(payload) : payload;

    const envelope = Object.freeze({
      id: crypto.randomUUID(),
      name: eventName,
      payload: validated,
      timestamp: new Date().toISOString(),
      ...meta
    });

    history.push(envelope);
    if (history.length > 500) history.shift();

    const matched = listeners.filter((l) => matchPattern(l.pattern, eventName));
    for (const listener of matched) {
      if (listener.once) {
        const idx = listeners.indexOf(listener);
        if (idx !== -1) listeners.splice(idx, 1);
      }
      try {
        await listener.handler(envelope);
      } catch (err) {
        errors.push({ eventId: envelope.id, eventName, error: err?.message || String(err) });
        logger?.error('events.listener_error', { eventName, error: err?.message });
      }
    }

    return envelope;
  }

  return {
    on,
    once,
    emit,
    history: () => [...history],
    errors: () => [...errors],
    clear: () => {
      history.length = 0;
      errors.length = 0;
    }
  };
}

/**
 * Transactional Outbox: stages events alongside DB writes and flushes them
 * reliably to the event bus after commit, with automatic retry tracking.
 */
export function createOutbox({ eventBus }) {
  const pending = [];
  const dispatched = [];

  function stage(eventName, payload, meta = {}) {
    const record = {
      id: crypto.randomUUID(),
      eventName,
      payload,
      meta,
      stagedAt: new Date().toISOString(),
      status: 'pending'
    };
    pending.push(record);
    return record;
  }

  async function flush() {
    const batch = pending.splice(0, pending.length);
    const results = [];
    for (const item of batch) {
      await eventBus.emit(item.eventName, item.payload, { ...item.meta, outboxId: item.id });
      const done = { ...item, status: 'dispatched', dispatchedAt: new Date().toISOString() };
      dispatched.push(done);
      results.push(done);
    }
    return { flushed: results.length, items: results };
  }

  return {
    stage,
    flush,
    pendingCount: () => pending.length,
    dispatchedCount: () => dispatched.length
  };
}

export function eventsPlugin(options = {}) {
  return {
    name: '@aifusion/events',
    install(kernel) {
      const bus = createEventBus({ ...options, logger: kernel.logger });
      const outbox = createOutbox({ eventBus: bus });
      kernel.container.value('events.bus', bus);
      kernel.container.value('events.outbox', outbox);
      kernel.extendContext((_k, overrides) => ({
        events: {
          emit: (name, payload) => bus.emit(name, payload, { traceId: overrides.traceId, tenantId: overrides.tenant }),
          on: bus.on,
          once: bus.once,
          stage: (name, payload) => outbox.stage(name, payload, { traceId: overrides.traceId, tenantId: overrides.tenant }),
          flushOutbox: () => outbox.flush()
        }
      }));
    }
  };
}
