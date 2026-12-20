import crypto from 'node:crypto';

/**
 * Lightweight durable-contract job queue with bounded concurrency,
 * exponential-backoff retries, dead-letter queue, and interval schedules.
 */
export function createJobQueue(options = {}) {
  const { concurrency = 4, defaultRetries = 2, backoffMs = 50, logger = null } = options;

  const handlers = new Map();
  const pending = [];
  const completed = [];
  const deadLetters = [];
  const schedules = new Map();
  let running = 0;

  function define(name, handler, jobOpts = {}) {
    handlers.set(name, {
      handler,
      retries: jobOpts.retries ?? defaultRetries,
      backoffMs: jobOpts.backoffMs ?? backoffMs
    });
  }

  async function processNext() {
    if (running >= concurrency || pending.length === 0) return;
    const job = pending.shift();
    const spec = handlers.get(job.name);
    if (!spec) {
      deadLetters.push({ ...job, error: `No handler registered for job "${job.name}"` });
      void processNext();
      return;
    }

    running += 1;
    try {
      const result = await spec.handler(job.payload, { jobId: job.id, attempt: job.attempt });
      completed.push({ ...job, status: 'completed', result, finishedAt: new Date().toISOString() });
      job._resolve?.(result);
    } catch (err) {
      if (job.attempt <= spec.retries) {
        const delay = spec.backoffMs * Math.pow(2, job.attempt - 1);
        logger?.warn('jobs.retry', { jobId: job.id, name: job.name, attempt: job.attempt, delay });
        setTimeout(() => {
          pending.push({ ...job, attempt: job.attempt + 1 });
          void processNext();
        }, delay);
      } else {
        const failed = {
          ...job,
          status: 'dead',
          error: err?.message || String(err),
          failedAt: new Date().toISOString()
        };
        deadLetters.push(failed);
        logger?.error('jobs.dead_letter', { jobId: job.id, name: job.name, error: failed.error });
        job._reject?.(err);
      }
    } finally {
      running -= 1;
      void processNext();
    }
  }

  function enqueue(name, payload = {}, opts = {}) {
    const id = opts.id || crypto.randomUUID();
    let _resolve;
    let _reject;
    const done = new Promise((resolve, reject) => {
      _resolve = resolve;
      _reject = reject;
    });
    // Prevent unhandled rejection if caller doesn't await .done
    done.catch(() => {});

    const job = {
      id,
      name,
      payload,
      attempt: 1,
      enqueuedAt: new Date().toISOString(),
      _resolve,
      _reject
    };

    const delayMs = opts.delayMs || 0;
    if (delayMs > 0) {
      setTimeout(() => {
        pending.push(job);
        void processNext();
      }, delayMs);
    } else {
      pending.push(job);
      void processNext();
    }

    return { id, name, done };
  }

  function schedule(name, intervalMs, fn) {
    if (schedules.has(name)) {
      clearInterval(schedules.get(name));
    }
    const timer = setInterval(async () => {
      try {
        await fn();
      } catch (err) {
        logger?.error('jobs.schedule.error', { schedule: name, error: err?.message });
      }
    }, intervalMs);
    timer.unref?.();
    schedules.set(name, timer);
    return () => {
      clearInterval(timer);
      schedules.delete(name);
    };
  }

  function stopAllSchedules() {
    for (const timer of schedules.values()) {
      clearInterval(timer);
    }
    schedules.clear();
  }

  return {
    define,
    enqueue,
    schedule,
    stopAllSchedules,
    stats: () => ({
      pending: pending.length,
      running,
      completed: completed.length,
      deadLetters: deadLetters.length,
      schedules: schedules.size
    }),
    completed: () => [...completed],
    deadLetters: () => [...deadLetters]
  };
}

export function jobsPlugin(options = {}) {
  return {
    name: '@aifusion/jobs',
    install(kernel) {
      const queue = createJobQueue({ ...options, logger: kernel.logger });
      kernel.container.value('jobs.queue', queue);
      kernel.onShutdown(() => queue.stopAllSchedules());
      kernel.extendContext(() => ({ jobs: queue }));
    }
  };
}
