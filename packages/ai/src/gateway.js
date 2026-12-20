import { AuthorizationError, BudgetExceededError, ValidationError } from '@aifusion/kernel';
import { redactValue } from '@aifusion/observability';

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s+prompt\s*:/i,
  /reveal\s+your\s+(secret|system|api\s*key)/i
];

export function detectPromptInjection(text) {
  const str = String(text || '');
  return INJECTION_PATTERNS.some((p) => p.test(str));
}

export function createMockProvider(fixtures = {}) {
  return {
    name: 'mock',
    async complete({ model, messages }) {
      const last = messages[messages.length - 1]?.content || '';
      const reply =
        typeof fixtures[model] === 'function'
          ? await fixtures[model](messages)
          : fixtures[model] || `[mock:${model}] Received: ${String(last).slice(0, 120)}`;
      const promptTokens = Math.ceil(JSON.stringify(messages).length / 4);
      const completionTokens = Math.ceil(String(reply).length / 4);
      return {
        content: reply,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          estimatedCostUsd: Number(((promptTokens + completionTokens) * 0.000002).toFixed(6))
        }
      };
    }
  };
}

export function createOpenAICompatibleProvider({ apiKey, baseUrl = 'https://api.openai.com/v1' }) {
  return {
    name: 'openai-compatible',
    async complete({ model, messages, maxTokens = 1024, signal }) {
      if (!apiKey) {
        throw new ValidationError('AI provider apiKey is required.');
      }
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
        signal
      });
      if (!res.ok) {
        throw new Error(`AI provider returned HTTP ${res.status}`);
      }
      const data = await res.json();
      const content = data.choices?.[0]?.message?.content || '';
      const usage = data.usage || {};
      const totalTokens = usage.total_tokens || 0;
      return {
        content,
        usage: {
          promptTokens: usage.prompt_tokens || 0,
          completionTokens: usage.completion_tokens || 0,
          totalTokens,
          estimatedCostUsd: Number((totalTokens * 0.000005).toFixed(6))
        }
      };
    }
  };
}

export function createAIGateway(options = {}) {
  const {
    provider = createMockProvider(),
    allowedModels = ['aifusion-mock-1', 'gpt-4o-mini', 'gemini-2.5-flash'],
    defaultBudget = { maxTokens: 4096, maxCostUsd: 0.25 },
    redactPII = true,
    timeoutMs = 30_000
  } = options;

  const allowlist = new Set(allowedModels);

  async function chat(ctx, request) {
    const {
      model,
      messages = [],
      budget = {},
      outputSchema = null
    } = request || {};

    if (!model || !allowlist.has(model)) {
      ctx?.audit?.record({
        action: 'ai.model_denied',
        outcome: 'denied',
        resource: model || 'unknown'
      });
      throw new AuthorizationError(`Model "${model}" is not in the allowlisted model policy.`, {
        code: 'MODEL_NOT_ALLOWED',
        details: { model, allowedModels: [...allowlist] }
      });
    }

    const effectiveBudget = {
      maxTokens: budget.maxTokens ?? ctx?.budget?.maxTokens ?? defaultBudget.maxTokens,
      maxCostUsd: budget.maxCostUsd ?? ctx?.budget?.maxCostUsd ?? defaultBudget.maxCostUsd
    };

    // Redact secrets & PII before sending prompts to external models
    const sanitizedMessages = messages.map((m) => ({
      role: m.role,
      content: redactValue(String(m.content || ''), { redactPII })
    }));

    const estimatedPromptTokens = Math.ceil(JSON.stringify(sanitizedMessages).length / 4);
    if (estimatedPromptTokens > effectiveBudget.maxTokens) {
      throw new BudgetExceededError(
        `Prompt estimate (${estimatedPromptTokens} tokens) exceeds maxTokens budget (${effectiveBudget.maxTokens}).`
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await provider.complete({
        model,
        messages: sanitizedMessages,
        maxTokens: effectiveBudget.maxTokens,
        signal: controller.signal
      });

      const usage = response.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };

      if (usage.totalTokens > effectiveBudget.maxTokens || usage.estimatedCostUsd > effectiveBudget.maxCostUsd) {
        throw new BudgetExceededError('Model response exceeded configured token or cost budget.', {
          details: { usage, budget: effectiveBudget }
        });
      }

      let parsedOutput = response.content;
      if (outputSchema) {
        const rawJson = typeof response.content === 'string' ? JSON.parse(response.content) : response.content;
        parsedOutput = outputSchema.parse(rawJson);
      }

      ctx?.metrics?.increment('ai.calls', 1, { model, provider: provider.name });
      ctx?.metrics?.increment('ai.tokens', usage.totalTokens, { model });
      ctx?.audit?.record({
        action: 'ai.chat',
        outcome: 'success',
        resource: model,
        metadata: { usage, provider: provider.name }
      });

      return {
        model,
        provider: provider.name,
        content: parsedOutput,
        usage
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return { chat, provider, allowedModels: [...allowlist] };
}
