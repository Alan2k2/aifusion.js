import { z } from 'zod';
import { createKernel, service } from '@aifusion/kernel';
import { createRouter, createServer, json } from '@aifusion/http';
import { authPlugin, createPolicyEngine, createSessionManager } from '@aifusion/auth';
import { createInMemoryAdapter, dataPlugin } from '@aifusion/data';
import { aiPlugin, createAIGateway, createMockProvider, defineTool } from '@aifusion/ai';
import { createChromaAdapter } from '@aifusion/adapter-chromadb';

const OrderInput = z.object({
  customerId: z.string().min(1),
  items: z.array(z.object({ sku: z.string().min(1), qty: z.number().int().positive() })).min(1)
});

export const createOrder = service('orders.create', async (ctx, input) => {
  await ctx.auth.require('order:create');
  const data = OrderInput.parse(input);
  return ctx.tx(async (tx) => {
    const customer = await tx.customers.requireById(data.customerId);
    return tx.orders.create({
      customerId: customer.id,
      items: data.items,
      status: 'confirmed'
    });
  });
});

export const listOrders = service('orders.list', async (ctx) => {
  await ctx.auth.require('order:read');
  const orders = await ctx.db.orders.with('customer').findMany();
  return { orders, queryReport: ctx.queryReport() };
});

export function createStarterApp(options = {}) {
  const kernel = createKernel({
    name: 'starter-api',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', ...options.env }
  });

  const policy = createPolicyEngine({
    roles: {
      admin: ['*'],
      operator: ['order:create', 'order:read', 'ai:chat'],
      viewer: ['order:read']
    }
  });

  const sessions = createSessionManager({
    secret: 'starter-api-dev-secret-change-in-production-32chars'
  });

  const adapter = createInMemoryAdapter({
    customers: [
      { id: 'cust-1', name: 'Acme Corp', tenantId: 'tenant-a' },
      { id: 'cust-2', name: 'Globex Inc', tenantId: 'tenant-b' }
    ],
    orders: [
      { id: 'ord-1', customerId: 'cust-1', items: [{ sku: 'AI-PRO', qty: 2 }], status: 'confirmed', tenantId: 'tenant-a' }
    ]
  });

  const vectorAdapter = createChromaAdapter();
  const gateway = createAIGateway({
    provider: createMockProvider(),
    allowedModels: ['aifusion-mock-1', 'gpt-4o-mini']
  });

  const refundTool = defineTool({
    name: 'orders.refund',
    description: 'Refund an order (requires human approval)',
    inputSchema: z.object({ orderId: z.string() }),
    requiredPermission: 'order:refund',
    requiresApproval: true,
    execute: async (_ctx, { orderId }) => ({ refunded: true, orderId })
  });

  kernel
    .use(authPlugin({ policy, sessions }))
    .use(
      dataPlugin({
        adapter,
        schemas: {
          customers: { table: 'customers', tenantScoped: true },
          orders: {
            table: 'orders',
            tenantScoped: true,
            relations: {
              customer: { type: 'belongsTo', target: 'customers', foreignKey: 'customerId' }
            }
          }
        }
      })
    )
    .use(aiPlugin({ gateway, vectorAdapter, tools: [refundTool] }));

  // Seed knowledge base on boot
  kernel.onBoot(async () => {
    await vectorAdapter.upsert({
      collection: 'docs',
      tenantId: 'tenant-a',
      documents: [
        {
          id: 'doc-1',
          source: 'security-guide.md',
          content: 'aifusion.js enforces parameterized queries, CSP nonces, and RBAC policies by default.'
        },
        {
          id: 'doc-2',
          source: 'data-guide.md',
          content: 'Use orders.with(customer) to prevent N+1 queries with batched eager loading.'
        }
      ]
    });
  });

  const router = createRouter();

  router.get('/', () => ({
    framework: 'aifusion.js',
    tagline: 'Build secure. Fuse intelligence.'
  }));

  router.post(
    '/api/auth/login',
    {
      schema: {
        body: z.object({
          userId: z.string().min(1),
          role: z.enum(['admin', 'operator', 'viewer']).default('operator'),
          tenantId: z.string().default('tenant-a')
        })
      }
    },
    async (ctx, req) => {
      const { userId, role, tenantId } = req.body;
      const session = await sessions.create({ id: userId, roles: [role], tenantId });
      ctx.audit.record({ action: 'auth.login', outcome: 'success', actor: userId, tenantId });
      return json({ user: { id: userId, role, tenantId } }, 200, { 'Set-Cookie': session.cookie });
    }
  );

  router.get('/api/orders', (ctx) => listOrders(ctx));

  router.post(
    '/api/orders',
    {
      schema: { body: OrderInput },
      rateLimit: options.orderRateLimit || { max: 50, windowMs: 60_000 }
    },
    async (ctx, req) => {
      const created = await createOrder(ctx, req.body);
      return json(created, 201);
    }
  );

  router.post(
    '/api/ai/ask',
    {
      schema: {
        body: z.object({
          question: z.string().min(1),
          model: z.string().default('aifusion-mock-1')
        })
      }
    },
    async (ctx, req) => {
      await ctx.auth.require('ai:chat');
      const rag = await ctx.ai.rag.search({
        collection: 'docs',
        query: req.body.question,
        topK: 3
      });
      const answer = await ctx.ai.chat({
        model: req.body.model,
        messages: [
          { role: 'system', content: 'Answer using the provided context.' },
          { role: 'user', content: `${req.body.question}\nContext: ${rag.chunks.map((c) => c.content).join(' ')}` }
        ]
      });
      return { answer: answer.content, citations: rag.citations, usage: answer.usage };
    }
  );

  const server = createServer(kernel, router, {
    maxBodyBytes: options.maxBodyBytes ?? 64 * 1024,
    rateLimit: options.rateLimit || { max: 120, windowMs: 60_000 }
  });

  return { kernel, router, server, sessions };
}
