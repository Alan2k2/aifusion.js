import { ValidationError } from '@aifusion/kernel';
import { createAIGateway, createMockProvider, createOpenAICompatibleProvider, detectPromptInjection } from './gateway.js';
import { defineTool } from './tools.js';
import { definePrompt, evaluatePrompt } from './prompts.js';

export {
  createAIGateway,
  createMockProvider,
  createOpenAICompatibleProvider,
  detectPromptInjection,
  defineTool,
  definePrompt,
  evaluatePrompt
};

/**
 * Kernel plugin that wires ctx.ai.chat, ctx.ai.runTool, and ctx.ai.rag into request context.
 */
export function aiPlugin({ gateway = createAIGateway(), vectorAdapter = null, tools = [] } = {}) {
  const toolMap = new Map();
  for (const tool of tools) {
    toolMap.set(tool.name, tool);
  }

  return {
    name: '@aifusion/ai',
    install(kernel) {
      kernel.container.value('ai.gateway', gateway);
      kernel.container.value('ai.tools', toolMap);
      if (vectorAdapter) {
        kernel.container.value('ai.vectorAdapter', vectorAdapter);
        if (typeof vectorAdapter.healthCheck === 'function') {
          kernel.registerHealthCheck(`vector:${vectorAdapter.name || 'default'}`, () => vectorAdapter.healthCheck());
        }
      }

      kernel.extendContext((k, overrides) => {
        const tenantId = overrides.tenant || overrides.user?.tenantId || null;

        const aiFacade = {
          chat(req) {
            return gateway.chat(
              {
                traceId: overrides.traceId,
                tenant: tenantId,
                budget: overrides.budget,
                audit: k.audit,
                metrics: k.metrics
              },
              req
            );
          },

          runTool(toolName, input, opts = {}) {
            const tool = toolMap.get(toolName);
            if (!tool) {
              throw new ValidationError(`Unknown AI tool "${toolName}".`);
            }
            return tool.run(
              {
                traceId: overrides.traceId,
                tenant: tenantId,
                audit: k.audit,
                auth: opts.auth || null
              },
              input,
              opts
            );
          },

          rag: {
            async ingest({ collection, documents }) {
              if (!vectorAdapter) {
                throw new ValidationError('No vector adapter configured for RAG.');
              }
              return vectorAdapter.upsert({ collection, tenantId, documents });
            },

            async search({ collection, query, filters = {}, topK = 5 }) {
              if (!vectorAdapter) {
                throw new ValidationError('No vector adapter configured for RAG.');
              }
              const rawChunks = await vectorAdapter.search({
                collection,
                tenantId,
                query,
                filters,
                topK
              });

              const safeChunks = [];
              let flaggedInjectionCount = 0;

              for (const chunk of rawChunks) {
                if (detectPromptInjection(chunk.content)) {
                  flaggedInjectionCount += 1;
                  k.audit?.record({
                    action: 'ai.rag.prompt_injection_blocked',
                    outcome: 'blocked',
                    tenantId,
                    traceId: overrides.traceId,
                    resource: chunk.id
                  });
                  continue;
                }
                safeChunks.push(chunk);
              }

              return {
                chunks: safeChunks,
                citations: safeChunks.map((c) => c.citation),
                flaggedInjectionCount
              };
            }
          }
        };

        return { ai: aiFacade };
      });
    }
  };
}
