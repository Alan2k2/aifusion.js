import { AuthorizationError } from '@aifusion/kernel';
import { redactValue } from '@aifusion/observability';
import { detectPromptInjection } from './gateway.js';

function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3)
  );
}

/**
 * Evaluates how well an AI answer is grounded in retrieved RAG source chunks.
 * Returns `{ grounded, groundingScore, unsupportedTerms }`.
 */
export function checkGrounding(answer, chunks = [], { minScore = 0.25 } = {}) {
  const answerTokens = tokenize(answer);
  if (answerTokens.size === 0) {
    return { grounded: true, groundingScore: 1, unsupportedTerms: [] };
  }

  const sourceTokens = new Set();
  for (const chunk of chunks) {
    for (const t of tokenize(chunk.content || chunk)) {
      sourceTokens.add(t);
    }
  }

  let supported = 0;
  const unsupportedTerms = [];
  for (const token of answerTokens) {
    if (sourceTokens.has(token)) {
      supported += 1;
    } else {
      unsupportedTerms.push(token);
    }
  }

  const groundingScore = Number((supported / answerTokens.size).toFixed(4));
  return {
    grounded: groundingScore >= minScore,
    groundingScore,
    unsupportedTerms: unsupportedTerms.slice(0, 15)
  };
}

/**
 * Composable AI input/output safety guardrails:
 * blocks prompt injection, redacts PII/secrets, and enforces custom policy patterns.
 */
export function createGuardrails(options = {}) {
  const {
    blockPromptInjection = true,
    redactPII = true,
    blockedPatterns = [],
    customValidator = null
  } = options;

  function inspectInput(text) {
    const raw = String(text || '');
    if (blockPromptInjection && detectPromptInjection(raw)) {
      throw new AuthorizationError('Input blocked by AI prompt-injection guardrail.', {
        code: 'AI_GUARDRAIL_INJECTION'
      });
    }

    for (const pattern of blockedPatterns) {
      if (pattern.test(raw)) {
        throw new AuthorizationError('Input blocked by AI content safety policy.', {
          code: 'AI_GUARDRAIL_BLOCKED'
        });
      }
    }

    if (typeof customValidator === 'function') {
      const verdict = customValidator(raw, 'input');
      if (verdict === false) {
        throw new AuthorizationError('Input rejected by custom AI guardrail.', {
          code: 'AI_GUARDRAIL_CUSTOM'
        });
      }
    }

    return redactValue(raw, { redactPII });
  }

  function inspectOutput(text) {
    const raw = String(text || '');
    for (const pattern of blockedPatterns) {
      if (pattern.test(raw)) {
        throw new AuthorizationError('Model output blocked by AI content safety policy.', {
          code: 'AI_OUTPUT_BLOCKED'
        });
      }
    }
    return redactValue(raw, { redactPII });
  }

  return { inspectInput, inspectOutput, checkGrounding };
}
