import { ValidationError } from './errors.js';

/**
 * Composable multi-step workflow engine with per-step retries, timing telemetry,
 * and automatic saga rollback (`compensate`) when a downstream step fails.
 */
export function defineWorkflow(name, steps = []) {
  if (!name || !Array.isArray(steps) || steps.length === 0) {
    throw new ValidationError('defineWorkflow requires a name and a non-empty array of steps.');
  }

  return Object.freeze({
    name,
    steps: steps.map((s) => s.name),

    async run(ctx, initialInput = {}) {
      const completed = [];
      const trace = [];
      let current = initialInput;

      for (const step of steps) {
        const maxAttempts = (step.retries ?? 0) + 1;
        let lastErr = null;
        let succeeded = false;
        const start = performance.now();

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          try {
            const output = await step.run(ctx, current, { attempt });
            const durationMs = Number((performance.now() - start).toFixed(2));
            completed.push({ step, input: current, output });
            trace.push({ step: step.name, status: 'ok', attempt, durationMs });
            current = output;
            succeeded = true;
            break;
          } catch (err) {
            lastErr = err;
          }
        }

        if (!succeeded) {
          trace.push({ step: step.name, status: 'failed', error: lastErr?.message || String(lastErr) });

          // Run rollback compensations in reverse order
          const compensations = [];
          for (const done of [...completed].reverse()) {
            if (typeof done.step.compensate === 'function') {
              await done.step.compensate(ctx, done.output, done.input);
              compensations.push(done.step.name);
            }
          }

          ctx?.audit?.record({
            action: 'workflow.failed',
            outcome: 'rolled_back',
            resource: name,
            metadata: { failedStep: step.name, compensations }
          });

          return {
            status: 'rolled_back',
            workflow: name,
            failedStep: step.name,
            error: lastErr?.message || String(lastErr),
            compensations,
            trace
          };
        }
      }

      ctx?.audit?.record({
        action: 'workflow.completed',
        outcome: 'success',
        resource: name,
        metadata: { steps: steps.length }
      });

      return {
        status: 'completed',
        workflow: name,
        output: current,
        trace
      };
    }
  });
}
