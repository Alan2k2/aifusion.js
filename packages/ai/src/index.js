import { ValidationError } from '@aifusion/kernel';
import { createAIGateway, createMockProvider, createOpenAICompatibleProvider, detectPromptInjection } from './gateway.js';
import { defineTool } from './tools.js';
import { definePrompt, evaluatePrompt } from './prompts.js';
import { createAgentTeam, defineAgent } from './agent.js';
import { createConversationMemory } from './memory.js';
import { createSemanticCache } from './semantic-cache.js';
import { createModelRouter } from './router.js';
import { chunkDocument } from './chunker.js';
import { checkGrounding, createGuardrails } from './guardrails.js';

export {
  createAIGateway,
  createMockProvider,
  createOpenAICompatibleProvider,
  detectPromptInjection,
  defineTool,
  definePrompt,
  evaluatePrompt,
  defineAgent,
  createAgentTeam,
  createConversationMemory,
  createSemanticCache,
  createModelRouter,
  chunkDocument,
  checkGrounding,
  createGuardrails
};

/**
 * Kernel plugin that wires the full governed AI suite into request context (`ctx.ai`):
 * chat, streamChat, extract, memory, semantic cache, guardrails, tools, and cited/grounded RAG.
 */
export function aiPlugin({
  gateway = createAIGateway(),
  vectorAdapter = null,
  tools = [],
  memory = createConversationMemory(),
  semanticCache = createSemanticCache(),
  guardrails = createGuardrails(),
  enableSemanticCache = true
} = {}) {
  const toolMap = new Map();
  for (const tool of tools) {
    toolMap.set(tool.name, tool);
  }

  return {
    name: '@aifusion/ai',
    install(kernel) {
      kernel.container.value('ai.gateway', gateway);
      kernel.container.value('ai.tools', toolMap);
      kernel.container.value('ai.memory', memory);
      kernel.container.value('ai.cache', semanticCache);
      kernel.container.value('ai.guardrails', guardrails);

      if (vectorAdapter) {
        kernel.container.value('ai.vectorAdapter', vectorAdapter);
        if (typeof vectorAdapter.healthCheck === 'function') {
          kernel.registerHealthCheck(`vector:${vectorAdapter.name || 'default'}`, () => vectorAdapter.healthCheck());
        }
      }

      kernel.extendContext((k, overrides) => {
        const tenantId = overrides.tenant || overrides.user?.tenantId || null;
        const callCtx = {
          traceId: overrides.traceId,
          tenant: tenantId,
          budget: overrides.budget,
          audit: k.audit,
          metrics: k.metrics
        };

        async function chat(req) {
          const model = req.model || 'aifusion-mock-1';
          const useCache = req.cache ?? enableSemanticCache;
          const promptKey = JSON.stringify(req.messages || []);

          if (guardrails && Array.isArray(req.messages)) {
            for (const msg of req.messages) {
              if (msg.role === 'user') guardrails.inspectInput(msg.content);
            }
          }

          if (useCache && semanticCache && !req.outputSchema) {
            const cached = semanticCache.lookup({ tenantId, model, promptText: promptKey });
            if (cached.hit) {
              k.metrics?.increment('ai.semantic_cache.hits', 1, { model });
              return { ...cached.response, cached: true, similarity: cached.similarity };
            }
          }

          const result = await gateway.chat(callCtx, { ...req, model });

          if (guardrails && typeof result.content === 'string') {
            result.content = guardrails.inspectOutput(result.content);
          }

          if (useCache && semanticCache && !req.outputSchema) {
            semanticCache.store({ tenantId, model, promptText: promptKey, response: result });
          }

          return { ...result, cached: false };
        }

        async function* streamChat(req) {
          const result = await chat({ ...req, cache: false });
          const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
          const tokens = text.split(/(\s+)/).filter(Boolean);
          let index = 0;
          for (const delta of tokens) {
            yield { event: 'token', data: { delta, index } };
            index += 1;
          }
          yield { event: 'done', data: { model: result.model, usage: result.usage } };
        }

        async function extract({ model = 'aifusion-mock-1', text, schema, instruction = 'Extract structured JSON.' }) {
          if (!schema) throw new ValidationError('ctx.ai.extract requires a Zod "schema".');
          const res = await gateway.chat(callCtx, {
            model,
            messages: [
              { role: 'system', content: `${instruction} Respond strictly with valid JSON.` },
              { role: 'user', content: String(text || '') }
            ],
            outputSchema: schema
          });
          return { data: res.content, model: res.model, usage: res.usage };
        }

        const aiFacade = {
          chat,
          streamChat,
          extract,

          memory: {
            getHistory: (conversationId) => memory.getHistory(conversationId, tenantId),
            append: (conversationId, msg) => memory.append(conversationId, msg, tenantId),
            clear: (conversationId) => memory.clear(conversationId, tenantId),
            list: () => memory.listConversations(tenantId)
          },

          cache: {
            stats: () => semanticCache.stats(),
            clear: () => semanticCache.clear(tenantId)
          },

          guardrails,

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
              if (!vectorAdapter) throw new ValidationError('No vector adapter configured for RAG.');
              return vectorAdapter.upsert({ collection, tenantId, documents });
            },

            async ingestDocument({ collection, source, text, chunkSize = 400, overlap = 60, metadata = {} }) {
              if (!vectorAdapter) throw new ValidationError('No vector adapter configured for RAG.');
              const chunks = chunkDocument({
                idPrefix: source.replace(/[^a-zA-Z0-9_-]/g, '_'),
                source,
                text,
                chunkSize,
                overlap,
                metadata
              });
              await vectorAdapter.upsert({ collection, tenantId, documents: chunks });
              return { source, chunksIngested: chunks.length };
            },

            async search({ collection, query, filters = {}, topK = 5 }) {
              if (!vectorAdapter) throw new ValidationError('No vector adapter configured for RAG.');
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
            },

            async ask({ collection, question, model = 'aifusion-mock-1', topK = 4, filters = {} }) {
              const rag = await this.search({ collection, query: question, filters, topK });
              const contextBlock = rag.chunks.map((c, i) => `[${i + 1}] ${c.content}`).join('\n');
              const reply = await chat({
                model,
                messages: [
                  { role: 'system', content: 'Answer strictly using the provided context chunks.' },
                  { role: 'user', content: `Question: ${question}\nContext:\n${contextBlock}` }
                ]
              });
              const grounding = checkGrounding(reply.content, rag.chunks);
              return {
                answer: reply.content,
                citations: rag.citations,
                grounding,
                flaggedInjectionCount: rag.flaggedInjectionCount,
                usage: reply.usage
              };
            }
          }
        };

        return { ai: aiFacade };
      });
    }
  };
}
