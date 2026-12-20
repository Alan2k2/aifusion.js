<p align="center">
  <img src="./aifusion-js-logo.svg" alt="aifusion.js logo" width="320" />
</p>

<h1 align="center">aifusion.js v2.0</h1>

<p align="center">
  <strong>Build secure. Fuse intelligence.</strong><br />
  A secure, End-to-End Encrypted full-stack JavaScript framework and independent CLI runtime (<code>fuse</code>) for modern web applications, APIs, real-time services, and governed AI products.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-2.0.0-18C8D8?style=flat-square" alt="Version 2.0.0" />
  <img src="https://img.shields.io/badge/node-%3E%3D20.0.0-18C8D8?style=flat-square" alt="Node >= 20" />
  <img src="https://img.shields.io/badge/ESM-first-2F80ED?style=flat-square" alt="ESM First" />
  <img src="https://img.shields.io/badge/runtime-fuse%20CLI-7957E8?style=flat-square" alt="fuse CLI" />
  <img src="https://img.shields.io/github/actions/workflow/status/Alan2k2/aifusion.js/ci.yml?style=flat-square&label=CI" alt="CI" />
  <img src="https://img.shields.io/badge/license-Apache%202.0-0B1220?style=flat-square" alt="Apache 2.0 License" />
</p>

<p align="center">
  <a href="#ai"><strong>AI</strong></a> &nbsp;•&nbsp;
  <a href="#end-to-end-encryption--security"><strong>E2EE &amp; Security</strong></a> &nbsp;•&nbsp;
  <a href="#quick-start">Quick Start</a> &nbsp;•&nbsp;
  <a href="#monorepo-architecture">Architecture</a> &nbsp;•&nbsp;
  <a href="#cli-reference-fuse">fuse CLI</a> &nbsp;•&nbsp;
  <a href="#license--governance">License</a>
</p>

---

## AI

**aifusion.js** treats AI as a first-class, governed application layer — not raw ad-hoc SDK calls scattered across controllers. Every AI feature is typed, tenant-isolated, observable, budget-capped, and safe by default.

| AI Capability | API / Primitive | What It Gives You |
| :--- | :--- | :--- |
| **One-Line AI Endpoints** | `app.aiChat()`, `app.aiStream()`, `app.aiAgent()`, `app.aiRag()` | Mount stateful chatbots, SSE token streaming, autonomous agents, and cited RAG APIs in 1 line |
| **Autonomous Agents** | `defineAgent({ name, tools, maxSteps, budget })` | Multi-step tool-calling loop with step caps, budget ceilings, replay traces, and human-approval pauses |
| **Multi-Agent Teams** | `createAgentTeam({ agents })` | Orchestrate specialist agents in sequential pipelines (`runPipeline`) or parallel (`runParallel`) |
| **Conversation Memory** | `createConversationMemory()` / `req.ai.memory` | Tenant-isolated durable history, sliding-window trimming, PII redaction, and auto-summarization hooks |
| **Semantic Cache** | `createSemanticCache()` / `req.ai.cache` | Similarity-matched prompt caching per tenant & model that cuts latency and tracks estimated USD saved |
| **Model Router & Fallbacks** | `createModelRouter({ routes, fallbackOrder })` | Automatic multi-provider failover, task-aware routing (`fast`/`code`/`reasoning`), and per-tenant spend ledger |
| **Document Chunking & Grounded RAG** | `chunkDocument()`, `req.ai.rag.ingestDocument()`, `req.ai.rag.ask()` | Overlapping chunking, tenant namespaces, prompt-injection filtering, source citations, and `checkGrounding()` hallucination scoring |
| **AI Safety Guardrails** | `createGuardrails()`, `detectPromptInjection()` | Input/output moderation, jailbreak/injection blocking, PII/secret redaction, and custom policy hooks |
| **Versioned Prompts & Evals** | `definePrompt()`, `evaluatePrompt()` | Zod-validated prompt templates versioned like code and replayed against fixtures for regression testing |
| **Sandboxed Tools** | `defineTool({ inputSchema, requiredPermission, requiresApproval })` | RBAC-checked, schema-validated tools with explicit human approval gates for risky actions |

### AI Quick Example — Agents, Streaming, Memory & Grounded RAG

```js
import aifusion, { defineAgent, defineTool, createAgentTeam, z } from 'aifusion';

const app = aifusion({ name: 'ai-product' });
app.enableAI();

// 1. Define a permissioned, approval-gated tool
const issueRefund = defineTool({
  name: 'billing.refund',
  inputSchema: z.object({ orderId: z.string() }),
  requiresApproval: true,
  execute: async (_ctx, { orderId }) => ({ refunded: true, orderId })
});

// 2. Define an autonomous multi-step agent
const supportAgent = defineAgent({
  name: 'support-agent',
  role: 'Customer Support Specialist',
  tools: [issueRefund],
  maxSteps: 5,
  budget: { maxTokens: 8192, maxCostUsd: 0.25 }
});

// 3. Mount production AI endpoints in one line each
app.aiChat('/api/ai/chat', { model: 'aifusion-mock-1' });     // Stateful memory + semantic cache
app.aiStream('/api/ai/stream', { model: 'aifusion-mock-1' }); // Real-time SSE token streaming
app.aiAgent('/api/ai/agent', supportAgent);                   // Autonomous agent + approval flow
app.aiRag('/api/ai/rag', { collection: 'docs' });             // Cited + grounded RAG

app.listen(3000);
```

---

## End-to-End Encryption & Security

Applications built with **aifusion.js** can enforce **true End-to-End Encryption (E2EE)** across HTTP payloads and database fields using Node's native `node:crypto` (**X25519 ECDH + HKDF-SHA256 + AES-256-GCM**) with zero external crypto dependencies:

```js
import aifusion, { createE2EEFetch, createFieldEncryptor, hashPassword, defineWorkflow } from 'aifusion';

const app = aifusion({ name: 'secure-vault' });

app.enableE2EE({ required: true });   // Exposes /.well-known/aifusion-e2ee & encrypts all JSON payloads
app.enableThreatShield();             // Blocks SQLi, XSS, and path traversal in real time
app.enableApiKeys();                  // Zero-plaintext SHA-256 API keys via X-API-Key
app.enableDashboard('/_aifusion');    // Live health, E2EE status, and audit hash-chain verifier

app.post('/api/vault', (req, res) => {
  // req.body was transparently decrypted from the client's X25519 + AES-256-GCM envelope
  // res.json(...) is automatically sealed back to the client's ephemeral public key!
  res.json({ stored: true, secretLength: req.body.secret.length, encrypted: req.e2ee.encrypted });
});

await app.listen(3000);

// Client side — 1-line End-to-End Encrypted request
const e2eeFetch = createE2EEFetch({ serverUrl: 'http://127.0.0.1:3000' });
const reply = await e2eeFetch('/api/vault', { body: { secret: 'nuclear-launch-codes' } });
```

- **Field-Level DB Encryption with Key Rotation**: `createFieldEncryptor()` encrypts sensitive fields at rest (`enc:v1:<keyId>:...`) and supports seamless `rotateKey()`.
- **Tamper-Evident Audit Chain**: Every audit event is SHA-256 hash-chained (`prevHash` -> `hash`) and verifiable via `kernel.audit.verifyChain()`.
- **Ed25519 Signatures & scrypt Passwords**: `signEd25519()`, `verifyEd25519()`, `hashPassword()`, `verifyPassword()`.
- **Durable Saga Workflows**: `defineWorkflow(name, steps)` with per-step retries and automatic reverse `compensate()` rollback on failure.

---

## Why aifusion.js?

Modern JavaScript teams often glue together 8–12 separate libraries for HTTP routing, validation, security headers, auth, N+1 query protection, background jobs, real-time SSE, and AI guardrails.

**aifusion.js** unifies these into one coherent, modular, **secure-by-default** architecture:

- **Express-style Developer Experience** — familiar `app.get()`, `app.post()`, `app.use()`, `app.group()`, `res.json()`, and `app.listen()`, backed by a clean kernel & DI container.
- **Independent `fuse` CLI Runtime** — run backends directly (`fuse server.js`, `fuse watch server.js`), develop frontends with live reload (`fuse run`), and build hashed production bundles (`fuse run build`).
- **Secure by Default** — per-request CSP nonces, `X-Frame-Options: DENY`, `nosniff`, CSRF origin checks, body-size limits, rate limiting, production config guards, and automatic secret/PII redaction across logs, errors, and AI prompts.
- **N+1 Query Prevention** — capability-based repositories with batched eager loading (`.with('customer')`), request-scoped DataLoader caching, query budgets, pagination, and atomic transactions.
- **Governed AI Layer** — model allowlists, token/cost budget ceilings, PII redaction, approval-gated sandboxed tools, and cited RAG with prompt-injection filtering.
- **Zero-Bloat Modularity** — small runtime core; opt into Auth, Data, AI, Jobs, Realtime, and UI only when you need them.

---

## Quick Start

### 1. Clone & Install

```bash
git clone https://github.com/Alan2k2/aifusion.js.git
cd aifusion.js
npm install
```

### 2. Link the `fuse` CLI Globally

```bash
cd cli
npm link
cd ..
fuse --version
# aifusion.js (fuse) v0.1.0
```

### 3. Run a Backend Server (`fuse server.js`)

Create `server.js` anywhere on your machine (or run `fuse init`):

```js
import aifusion, { z } from 'aifusion';

const app = aifusion({ name: 'my-api' });

app.enableData({ schemas: { todos: {} } });
app.enableAI();

app.get('/', (req, res) => {
  res.json({ message: 'Hello from aifusion.js!', traceId: req.traceId });
});

app.post('/todos', { schema: { body: z.object({ title: z.string().min(1) }) } }, async (req, res) => {
  const todo = await req.db.todos.create({ title: req.body.title, done: false });
  res.created(todo);
});

app.post('/ask', { schema: { body: z.object({ prompt: z.string().min(1) }) } }, async (req, res) => {
  const reply = await req.ai.chat({
    model: 'aifusion-mock-1',
    messages: [{ role: 'user', content: req.body.prompt }]
  });
  res.json(reply);
});

app.listen(3000, () => {
  console.log('Server running on http://127.0.0.1:3000');
});
```

Run it directly with `fuse`:

```bash
fuse server.js          # Run backend directly
fuse watch server.js    # Run with auto-reload on file save
```

### 4. Run & Build a Frontend (`fuse run` / `fuse run build`)

```bash
cd examples/frontend-app
fuse run                # Local dev server with live reload + CSP nonces
fuse run build          # Production build -> dist/ with hashed assets & manifest.json
```

---

## Monorepo Architecture

```text
aifusion.js/
├─ packages/
│  ├─ aifusion/          # Unified Express-style entry point (aifusion())
│  ├─ kernel/            # Lifecycle, DI container, Zod env validation, errors, context, service()
│  ├─ http/              # Secure router, validation, CSP nonces, CSRF, rate limits, SSE, health checks
│  ├─ ui/                # Frontend dev server (live reload) & asset-hashing production builder
│  ├─ data/              # Repositories, batched eager loading (.with), DataLoader cache, pagination, tx
│  ├─ auth/              # RBAC/ABAC policy engine, tenant scope, rotating sessions, SHA-256 API keys
│  ├─ crypto/            # X25519 + AES-256-GCM E2EE, field encryption + key rotation, Ed25519, scrypt
│  ├─ ai/                # Governed model gateway, allowlists, budgets, sandboxed tools, cited RAG
│  ├─ jobs/              # Job queues with bounded concurrency, retries, dead-letter queue, schedules
│  ├─ realtime/          # Zero-dependency SSE pub/sub channels & presence tracking
│  ├─ events/            # v2: Typed Event Bus (wildcards) + Transactional Outbox pattern
│  ├─ cache/             # v2: Smart LRU cache with TTL, tag invalidation, SWR & stampede locks
│  ├─ storage/           # v2: Secure file/object storage with AES-256-GCM at rest & signed URLs
│  ├─ mailer/            # v2: XSS-safe templated transactional email & dev preview outbox
│  ├─ search/            # v2: Full-text search engine (weighted fields, fuzzy matching, facets, highlights)
│  ├─ i18n/              # v2: Localization with pluralization, Accept-Language negotiation & Intl formatters
│  ├─ billing/           # v2: SaaS plan entitlements & metered usage quotas (`app.requirePlan`, `app.meter`)
│  ├─ testing/           # v2: Fluent in-process test client (`createTestClient`) & security smoke fuzzer
│  └─ observability/     # Structured JSON logger, secret/PII redaction, hash-chained audit, metrics
├─ adapters/
│  ├─ postgres/          # Parameterized SQL, RLS tenant helper, audited unsafeRawSql escape hatch
│  ├─ mysql/             # Parameterized `?` queries, transactions, safe pagination, audited raw SQL
│  ├─ mongodb/           # Projection control, NoSQL operator safeguards, bounded aggregations
│  ├─ firebase/          # Firestore-compatible adapter with emulator detection & 30-item batch guards
│  └─ chromadb/          # Tenant-namespaced vector retrieval with metadata filters & citations
├─ cli/                  # `fuse` & `aifusion` CLI + ESM auto-loader hook
├─ create-aifusion-app/  # Project scaffolder (`fuse create my-app`)
└─ examples/
   ├─ express-style/     # Minimal Express-style API with DB & AI
   ├─ starter-api/       # Full vertical slice (service layer, RBAC, N+1 prevention, AI RAG)
   └─ frontend-app/      # Frontend starter for `fuse run` & `fuse run build`
```

---

## Key Capabilities

### v2.0 One-Line Auto-CRUD Resource & File-Based Routing

```js
app.enableData({ schemas: { tasks: {} } });
app.enableEvents();
app.enableSmartCache();
app.enableStorage({ encrypt: true });
app.enableMailer();

// Auto-generates GET (paginated), GET /:id, POST (Zod validated), PATCH /:id, DELETE /:id
app.resource('/api/tasks', {
  table: 'tasks',
  schema: z.object({ title: z.string().min(1), done: z.boolean().default(false) })
});

// Listen to auto-emitted resource events with wildcards
app.on('tasks.*', (evt) => console.log('Event:', evt.name, evt.payload));

// Auto-load file-based routes (`routes/users.js`, `routes/posts/[id].js`)
await app.loadRoutes('./routes', { prefix: '/api' });
```

### Route Groups, Guards, Caching, Idempotency & OpenAPI 3.1 Docs

```js
app.enableCors({ origins: ['https://app.example.com'] });
app.enableAuth({ roles: { admin: ['*'], operator: ['order:create', 'order:read'] } });
app.enableJobs();
app.enableRealtime();
app.enableMetrics('/metrics');
app.enableDocs({ docsPath: '/docs', specPath: '/openapi.json' }); // Auto OpenAPI 3.1 + Explorer UI

app.group('/api/v1', (r) => {
  r.get('/catalog', app.cache({ ttlMs: 30_000, tag: 'catalog' }), (req, res) => {
    res.json({ items: ['pro', 'enterprise'] });
  });

  r.post('/orders', app.guard('order:create'), app.idempotent(), async (req, res) => {
    const order = await req.db.orders.create(req.body);
    app.invalidateCache('catalog');
    req.jobs.enqueue('order.notify', { orderId: order.id });
    res.created(order);
  });
});

app.channel('/events/:room', (req) => req.params.room);
```

### Service Layer & N+1-Free Data Access

```js
import { service } from '@aifusion/kernel';

export const createOrder = service('orders.create', async (ctx, input) => {
  await ctx.auth.require('order:create');
  return ctx.tx(async (tx) => {
    const customer = await tx.customers.requireById(input.customerId);
    return tx.orders.create({ customerId: customer.id, items: input.items });
  });
});

// Batched eager loading: executes 2 queries total instead of N+1
const orders = await ctx.db.orders.with('customer').findMany();
const page = await ctx.db.orders.paginate({ page: 1, pageSize: 20 });
```

### Reliability, Feature Flags, Webhooks & Versioned Prompts

```js
import {
  createCircuitBreaker,
  createSafeFetch,
  definePrompt,
  signWebhookPayload
} from 'aifusion';

// Feature flags (booleans, tenant/role rules, percentage rollouts)
app.enableFlags({
  newCheckout: { rollout: 50 },
  aiAssistant: { tenants: ['tenant-a'], roles: ['admin'] }
});

// HMAC-SHA256 verified webhook endpoint with replay-window protection
app.webhook('/webhooks/stripe', { secret: process.env.WEBHOOK_SECRET }, (req, res) => {
  res.json({ received: true, event: req.body });
});

// Versioned, schema-validated AI prompts
const summarizePrompt = definePrompt({
  id: 'docs.summarize',
  version: '1.0.0',
  template: 'Summarize {{topic}} in {{sentences}} sentences.'
});

// Circuit breaker & SSRF-protected outbound HTTP client
const breaker = createCircuitBreaker({ name: 'payments', failureThreshold: 5, resetTimeoutMs: 30_000 });
const safeFetch = createSafeFetch({ allowedHosts: ['api.stripe.com'] });
```

### Built-in Health Endpoints

Every server automatically exposes:
- `GET /health/live` — liveness check (`{ status: "ok", state: "running" }`)
- `GET /health/ready` — readiness & dependency checks (DB, vector store, custom checks)

---

## CLI Reference (`fuse`)

| Command | Description |
| :--- | :--- |
| `fuse <file.js>` | Run a backend JS file directly with auto-resolved `aifusion` imports & `.env` loading |
| `fuse watch <file.js>` | Run a backend JS file with automatic reload on save |
| `fuse run [--port 3000]` | Start local frontend dev server with live reload & CSP security headers |
| `fuse run build` | Build frontend into `dist/` with SHA-256 hashed assets, preloads & `manifest.json` |
| `fuse init [backend\|web]` | Initialize a starter `server.js` or `index.html` in the current folder |
| `fuse create <dir>` | Scaffold a full aifusion.js project |
| `fuse check [dir]` | Run static security scanner (`eval`, hardcoded keys, lockfile verification) |
| `fuse audit [dir]` | Run security check + `npm audit` |
| `fuse sbom [--out sbom.json]` | Generate a CycloneDX 1.5 Software Bill of Materials from `package-lock.json` |
| `fuse test` | Run tests via Node's built-in test runner |

---

## Testing & Verification

```bash
# Run the full monorepo unit, integration, N+1, AI, UI, and security test suite
npm test

# Run static security & lockfile checks
npm run check
```

---

## License & Governance

- Licensed under the **[Apache License 2.0](./LICENSE)** (with [NOTICE](./NOTICE)) — includes explicit copyright, patent grant, and trademark terms.
- Security vulnerability reporting: [SECURITY.md](./SECURITY.md)
- Contributing & RFC guidelines: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Release history: [CHANGELOG.md](./CHANGELOG.md)

Copyright © 2026 [Alan Shaju](https://github.com/Alan2k2)
