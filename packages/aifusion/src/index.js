import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AuthorizationError,
  NotFoundError,
  createCircuitBreaker,
  createFeatureFlags,
  createKernel,
  defineWorkflow,
  featureFlagsPlugin,
  service
} from '@aifusion/kernel';
import {
  createRouter,
  createSafeFetch,
  createServer,
  createThreatShield,
  signWebhookPayload,
  verifyWebhookSignature
} from '@aifusion/http';
import { authPlugin, createApiKeyManager, createPolicyEngine, createSessionManager } from '@aifusion/auth';
import {
  createE2EEFetch,
  createFieldEncryptor,
  decryptAES256GCM,
  deriveSharedKey,
  encryptAES256GCM,
  generateKeyPair,
  generateSigningKeyPair,
  hashPassword,
  openE2EE,
  sealE2EE,
  signEd25519,
  verifyEd25519,
  verifyPassword
} from '@aifusion/crypto';
import { createInMemoryAdapter, createMigrationRunner, dataPlugin } from '@aifusion/data';
import { buildOpenApiSpec, renderDocsHtml } from './openapi.js';
import {
  aiPlugin,
  checkGrounding,
  chunkDocument,
  createAIGateway,
  createAgentTeam,
  createConversationMemory,
  createGuardrails,
  createMockProvider,
  createModelRouter,
  createOpenAICompatibleProvider,
  createSemanticCache,
  defineAgent,
  definePrompt,
  defineTool,
  evaluatePrompt
} from '@aifusion/ai';
import { createChromaAdapter } from '@aifusion/adapter-chromadb';
import { createJobQueue, jobsPlugin } from '@aifusion/jobs';
import { createChannelHub, realtimePlugin } from '@aifusion/realtime';
import { createEventBus, createOutbox, eventsPlugin } from '@aifusion/events';
import { cachePlugin, createSmartCache } from '@aifusion/cache';
import { createStorage, storagePlugin } from '@aifusion/storage';
import { createMailer, defineEmailTemplate, mailerPlugin } from '@aifusion/mailer';
import { createSearchEngine, searchPlugin } from '@aifusion/search';
import { createI18n, i18nPlugin } from '@aifusion/i18n';
import { billingPlugin, createBillingEngine } from '@aifusion/billing';
import { createTestClient, runSecuritySmokeSuite } from '@aifusion/testing';
import { z } from 'zod';

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function parseCookies(cookieHeader = '') {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function extractBearer(authHeader = '') {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim() || null;
}

function joinPath(prefix, subPath) {
  const p = prefix.replace(/\/+$/, '');
  const s = subPath.startsWith('/') ? subPath : `/${subPath}`;
  return s === '/' ? p || '/' : `${p}${s}`;
}

/**
 * Enhances Node's ServerResponse with Express-style chainable helpers.
 */
function enhanceResponse(rawRes, streamSSE, onCapture = null, e2eeSeal = null) {
  let statusCode = 200;

  const res = {
    raw: rawRes,

    status(code) {
      statusCode = code;
      rawRes.statusCode = code;
      return res;
    },

    set(name, value) {
      rawRes.setHeader(name, value);
      return res;
    },

    header(name, value) {
      return res.set(name, value);
    },

    cookie(cookieHeaderValue) {
      const prev = rawRes.getHeader('Set-Cookie');
      if (!prev) {
        rawRes.setHeader('Set-Cookie', cookieHeaderValue);
      } else if (Array.isArray(prev)) {
        rawRes.setHeader('Set-Cookie', [...prev, cookieHeaderValue]);
      } else {
        rawRes.setHeader('Set-Cookie', [prev, cookieHeaderValue]);
      }
      return res;
    },

    clearCookie(name) {
      return res.cookie(`${name}=; Path=/; HttpOnly; Max-Age=0`);
    },

    json(data) {
      if (rawRes.writableEnded) return res;
      onCapture?.({ status: statusCode, contentType: 'application/json; charset=utf-8', body: data });
      if (typeof e2eeSeal === 'function') {
        const sealed = e2eeSeal(data);
        rawRes.writeHead(statusCode, {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Aifusion-E2EE': 'v1'
        });
        rawRes.end(JSON.stringify(sealed));
        return res;
      }
      rawRes.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
      rawRes.end(JSON.stringify(data));
      return res;
    },

    created(data) {
      return res.status(201).json(data);
    },

    noContent() {
      if (rawRes.writableEnded) return res;
      rawRes.writeHead(204);
      rawRes.end();
      return res;
    },

    html(markup) {
      if (rawRes.writableEnded) return res;
      rawRes.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8' });
      rawRes.end(String(markup));
      return res;
    },

    redirect(location, code = 302) {
      if (rawRes.writableEnded) return res;
      rawRes.writeHead(code, { Location: location });
      rawRes.end();
      return res;
    },

    file(filePath) {
      if (rawRes.writableEnded) return res;
      const abs = path.resolve(filePath);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new NotFoundError(`File not found: ${path.basename(abs)}`);
      }
      const ext = path.extname(abs).toLowerCase();
      rawRes.writeHead(statusCode, { 'Content-Type': STATIC_MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(abs).pipe(rawRes);
      return res;
    },

    send(body) {
      if (rawRes.writableEnded) return res;
      if (body && typeof body === 'object' && !Buffer.isBuffer(body)) {
        return res.json(body);
      }
      const str = Buffer.isBuffer(body) ? body : String(body ?? '');
      const isHtml = typeof str === 'string' && str.trimStart().startsWith('<');
      const contentType =
        rawRes.getHeader('Content-Type') || (isHtml ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8');
      onCapture?.({ status: statusCode, contentType, body: str });
      rawRes.writeHead(statusCode, { 'Content-Type': contentType });
      rawRes.end(str);
      return res;
    },

    sse(generator) {
      return streamSSE(generator);
    },

    /**
     * Computes a strong SHA-256 ETag for `data`, sets the `ETag` header,
     * and responds with `304 Not Modified` if `If-None-Match` matches.
     */
    etag(data, reqHeaders = {}) {
      const payload = typeof data === 'string' ? data : JSON.stringify(data);
      const tag = `"${crypto.createHash('sha256').update(payload).digest('base64url').slice(0, 22)}"`;
      rawRes.setHeader('ETag', tag);
      if (reqHeaders['if-none-match'] === tag) {
        if (!rawRes.writableEnded) {
          rawRes.writeHead(304);
          rawRes.end();
        }
        return res;
      }
      return typeof data === 'string' ? res.send(data) : res.json(data);
    }
  };

  return res;
}

/**
 * Creates an Express-style aifusion.js application with built-in security defaults,
 * structured observability, and one-line opt-in Auth, Data, AI, Jobs, Realtime,
 * Caching, Idempotency, CORS, Static serving, and Route Groups.
 */
export function aifusion(options = {}) {
  const kernel = createKernel({
    name: options.name || 'aifusion-app',
    env: options.env,
    configSchema: options.configSchema
  });

  const router = createRouter();
  const responseCache = new Map(); // cacheKey -> { expiresAt, tag, status, contentType, body }
  const idempotencyStore = new Map(); // key -> { expiresAt, status, contentType, body }
  let serverInstance = null;
  let e2eeConfig = null;
  let apiKeyManager = null;

  function buildExpressReq(ctx, reqData) {
    const cookies = parseCookies(reqData.headers.cookie);
    const bearer = extractBearer(reqData.headers.authorization);
    const ip =
      reqData.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
      reqData.req.socket?.remoteAddress ||
      'unknown';

    return {
      raw: reqData.req,
      method: reqData.req.method,
      url: reqData.req.url,
      headers: reqData.headers,
      header: (name) => reqData.headers[String(name).toLowerCase()],
      cookies,
      bearer,
      ip,
      params: reqData.params,
      query: reqData.query,
      body: reqData.body,
      // aifusion.js primitives directly on req
      ctx,
      traceId: ctx.traceId,
      nonce: ctx.nonce,
      user: ctx.user,
      tenant: ctx.tenant,
      logger: ctx.logger,
      audit: ctx.audit,
      auth: ctx.auth,
      db: ctx.db,
      tx: ctx.tx,
      ai: ctx.ai,
      jobs: ctx.jobs,
      realtime: ctx.realtime,
      flags: ctx.flags,
      events: ctx.events,
      cache: ctx.cache,
      storage: ctx.storage,
      mailer: ctx.mailer,
      search: ctx.search,
      t: ctx.t,
      i18n: ctx.i18n,
      locale: ctx.locale,
      billing: ctx.billing,
      e2ee: reqData.e2ee || { encrypted: false }
    };
  }

  function registerRoute(method, routePath, args) {
    let routeOptions = {};
    let handlers = args;

    if (args.length > 0 && typeof args[0] === 'object' && args[0] !== null) {
      routeOptions = args[0];
      handlers = args.slice(1);
    }

    if (handlers.length === 0 || handlers.some((h) => typeof h !== 'function')) {
      throw new TypeError(`app.${method.toLowerCase()}("${routePath}", ...) requires at least one handler function.`);
    }

    router.add(method, routePath, routeOptions, async (ctx, reqData) => {
      let captured = null;
      const req = buildExpressReq(ctx, reqData);
      const e2eeSeal =
        reqData.e2ee?.encrypted && reqData.e2ee?.clientPublicKey
          ? (data) =>
              sealE2EE(data, reqData.e2ee.clientPublicKey, {
                aad: reqData.e2ee.aad
              }).envelope
          : null;
      const res = enhanceResponse(reqData.res, reqData.streamSSE, (snap) => {
        captured = snap;
      }, e2eeSeal);
      req._getCapturedResponse = () => captured;

      let index = -1;
      async function next(i) {
        if (i <= index) throw new Error('next() called multiple times');
        index = i;
        if (i >= handlers.length) return undefined;
        const fn = handlers[i];
        return fn(req, res, () => next(i + 1));
      }

      const returned = await next(0);
      if (!reqData.res.writableEnded && returned !== undefined) {
        return returned;
      }
      return undefined;
    });

    return app;
  }

  const app = {
    kernel,
    router,

    use(middleware) {
      if (typeof middleware === 'function') {
        router.use(async (ctx, reqData, next) => {
          const req = buildExpressReq(ctx, reqData);
          const res = enhanceResponse(reqData.res, reqData.streamSSE);
          return middleware(req, res, next);
        });
      } else {
        kernel.use(middleware);
      }
      return app;
    },

    get(p, ...args) {
      return registerRoute('GET', p, args);
    },
    post(p, ...args) {
      return registerRoute('POST', p, args);
    },
    put(p, ...args) {
      return registerRoute('PUT', p, args);
    },
    patch(p, ...args) {
      return registerRoute('PATCH', p, args);
    },
    delete(p, ...args) {
      return registerRoute('DELETE', p, args);
    },

    /**
     * Group routes under a shared URL prefix (and optional shared middlewares).
     * Example:
     *   app.group('/api/v1', (r) => { r.get('/users', handler); });
     */
    group(prefix, ...rest) {
      const configure = rest.pop();
      const groupMiddlewares = rest;
      if (typeof configure !== 'function') {
        throw new TypeError('app.group(prefix, [...middlewares], configureFn) requires a callback.');
      }

      const wrap = (method) => (subPath, ...args) => {
        let routeOpts = null;
        let handlers = args;
        if (args.length > 0 && typeof args[0] === 'object' && args[0] !== null) {
          routeOpts = args[0];
          handlers = args.slice(1);
        }
        const fullArgs = routeOpts
          ? [routeOpts, ...groupMiddlewares, ...handlers]
          : [...groupMiddlewares, ...handlers];
        return registerRoute(method, joinPath(prefix, subPath), fullArgs);
      };

      configure({
        get: wrap('GET'),
        post: wrap('POST'),
        put: wrap('PUT'),
        patch: wrap('PATCH'),
        delete: wrap('DELETE')
      });
      return app;
    },

    /**
     * One-line route middleware requiring an authenticated session.
     */
    authRequired() {
      return async (req, _res, next) => {
        req.auth?.requireAuthenticated();
        return next();
      };
    },

    /**
     * One-line route middleware requiring a specific RBAC/ABAC permission.
     */
    guard(permission) {
      return async (req, _res, next) => {
        if (req.auth) {
          await req.auth.require(permission);
        }
        return next();
      };
    },

    /**
     * Response caching middleware with explicit invalidation tags.
     */
    cache({ ttlMs = 30_000, tag = 'default' } = {}) {
      return async (req, res, next) => {
        if (req.method !== 'GET') return next();
        const key = `${req.tenant || '*'}:${req.url}`;
        const hit = responseCache.get(key);
        if (hit && Date.now() < hit.expiresAt) {
          res.set('X-Cache', 'HIT');
          if (hit.contentType.includes('application/json')) {
            return res.status(hit.status).json(hit.body);
          }
          return res.status(hit.status).send(hit.body);
        }
        res.set('X-Cache', 'MISS');
        const out = await next();
        const snap = req._getCapturedResponse?.();
        if (snap && snap.status >= 200 && snap.status < 300) {
          responseCache.set(key, { ...snap, tag, expiresAt: Date.now() + ttlMs });
        }
        return out;
      };
    },

    invalidateCache(tag = null) {
      if (!tag) {
        responseCache.clear();
        return;
      }
      for (const [key, entry] of responseCache.entries()) {
        if (entry.tag === tag) responseCache.delete(key);
      }
    },

    /**
     * Idempotency-Key middleware for safe retries on POST/PUT/PATCH endpoints.
     */
    idempotent({ ttlMs = 300_000 } = {}) {
      return async (req, res, next) => {
        const key = req.header('idempotency-key');
        if (!key) return next();
        const scopedKey = `${req.tenant || '*'}:${req.method}:${req.url}:${key}`;
        const existing = idempotencyStore.get(scopedKey);
        if (existing && Date.now() < existing.expiresAt) {
          res.set('X-Idempotent-Replay', 'true');
          return res.status(existing.status).json(existing.body);
        }
        const out = await next();
        const snap = req._getCapturedResponse?.();
        if (snap && snap.status >= 200 && snap.status < 300) {
          idempotencyStore.set(scopedKey, { ...snap, expiresAt: Date.now() + ttlMs });
        }
        return out;
      };
    },

    /**
     * Built-in CORS middleware with explicit origin allowlist.
     */
    enableCors({
      origins = ['*'],
      methods = 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      headers = 'Content-Type,Authorization,Idempotency-Key,X-Tenant-Id',
      credentials = false
    } = {}) {
      const allowAll = origins.includes('*');
      const allowedSet = new Set(origins);

      app.use((req, res, next) => {
        const origin = req.header('origin');
        if (origin && (allowAll || allowedSet.has(origin))) {
          res.set('Access-Control-Allow-Origin', allowAll && !credentials ? '*' : origin);
          res.set('Access-Control-Allow-Methods', methods);
          res.set('Access-Control-Allow-Headers', headers);
          if (credentials) res.set('Access-Control-Allow-Credentials', 'true');
        }
        return next();
      });
      return app;
    },

    /**
     * Safe static file serving with path-traversal protection.
     */
    static(dir, { prefix = '/static' } = {}) {
      const absRoot = path.resolve(dir);
      const cleanPrefix = prefix.replace(/\/+$/, '');
      app.get(`${cleanPrefix}/:file`, (req, res) => {
        const target = path.resolve(absRoot, req.params.file);
        if (!target.startsWith(absRoot)) {
          throw new NotFoundError('File not found.');
        }
        res.file(target);
      });
      return app;
    },

    enableAuth({ roles = { admin: ['*'], user: ['read'] }, abacRules = {}, secret, ttlSeconds } = {}) {
      const policy = createPolicyEngine({ roles, abacRules });
      const sessions = createSessionManager({ secret, ttlSeconds });
      kernel.use(authPlugin({ policy, sessions }));
      app.sessions = sessions;
      app.policy = policy;
      return app;
    },

    /**
     * Enables End-to-End Encryption (X25519 ECDH + HKDF-SHA256 + AES-256-GCM)
     * across HTTP requests & responses and exposes `GET /.well-known/aifusion-e2ee`.
     */
    enableE2EE({ required = false, keyPair = generateKeyPair() } = {}) {
      e2eeConfig = { required, keyPair };
      app.e2ee = {
        keyId: keyPair.keyId,
        publicKey: keyPair.publicKey,
        required
      };

      app.get('/.well-known/aifusion-e2ee', (_req, res) => {
        res.json({
          e2ee: 'v1',
          algorithm: 'X25519+HKDF-SHA256+AES-256-GCM',
          keyId: keyPair.keyId,
          publicKey: keyPair.publicKey,
          required
        });
      });

      return app;
    },

    /**
     * Enables real-time request Threat Shield (blocks SQLi, XSS, path traversal).
     */
    enableThreatShield(shieldOpts = {}) {
      const inspect = createThreatShield(shieldOpts);
      app.use((req, _res, next) => {
        inspect(req);
        return next();
      });
      return app;
    },

    /**
     * Enables SHA-256 hashed API Key authentication via `X-API-Key` header.
     */
    enableApiKeys(keyOpts = {}) {
      apiKeyManager = createApiKeyManager(keyOpts);
      app.apiKeys = apiKeyManager;
      return app;
    },

    /**
     * Mounts a multi-step durable workflow endpoint with automatic saga rollback.
     */
    workflow(routePath, wf) {
      return app.post(routePath, async (req, res) => {
        const result = await wf.run(req.ctx, req.body || {});
        const code = result.status === 'completed' ? 200 : 422;
        res.status(code).json(result);
      });
    },

    /**
     * Mounts a live security, E2EE, audit-chain, and observability dashboard.
     */
    enableDashboard(dashboardPath = '/_aifusion') {
      app.get(dashboardPath, (_req, res) => {
        res.json({
          framework: 'aifusion.js',
          app: kernel.name,
          state: kernel.state,
          bootDurationMs: kernel.bootDurationMs,
          e2ee: e2eeConfig
            ? { enabled: true, required: e2eeConfig.required, keyId: e2eeConfig.keyPair.keyId }
            : { enabled: false },
          auditChain: kernel.audit.verifyChain(),
          routes: app.printRoutes(),
          metrics: kernel.metrics.snapshot(),
          jobs: app.jobs ? app.jobs.stats() : null,
          realtimeChannels: app.realtime ? app.realtime.channelCount() : 0
        });
      });
      return app;
    },

    /**
     * Enables per-request feature flags (booleans, tenant/role rules, percentage rollouts).
     */
    enableFlags(initialFlags = {}) {
      kernel.use(featureFlagsPlugin(initialFlags));
      app.flags = kernel.container.resolve('featureFlags');
      return app;
    },

    /**
     * Mounts an HMAC-SHA256 verified webhook endpoint with replay-window protection.
     */
    webhook(routePath, { secret, header = 'x-aifusion-signature', toleranceSeconds = 300 }, handler) {
      return app.post(routePath, async (req, res) => {
        verifyWebhookSignature({
          rawBody: req.body,
          signatureHeader: req.header(header),
          secret,
          toleranceSeconds
        });
        return handler(req, res);
      });
    },

    enableData({ adapter = createInMemoryAdapter(), schemas = {}, enforceBudget = false } = {}) {
      kernel.use(dataPlugin({ adapter, schemas, enforceBudget }));
      return app;
    },

    enableAI({
      provider = createMockProvider(),
      allowedModels = ['aifusion-mock-1', 'gpt-4o-mini', 'gemini-2.5-flash'],
      defaultBudget,
      vectorAdapter = createChromaAdapter(),
      tools = [],
      memory,
      semanticCache,
      guardrails,
      enableSemanticCache = true
    } = {}) {
      const gateway = createAIGateway({ provider, allowedModels, defaultBudget });
      kernel.use(
        aiPlugin({
          gateway,
          vectorAdapter,
          tools,
          memory,
          semanticCache,
          guardrails,
          enableSemanticCache
        })
      );
      return app;
    },

    /**
     * One-line stateful chatbot endpoint with durable conversation memory & PII redaction.
     */
    aiChat(routePath, { model = 'aifusion-mock-1', system = 'You are a helpful AI assistant.' } = {}) {
      return app.post(
        routePath,
        {
          schema: {
            body: z.object({
              message: z.string().min(1),
              conversationId: z.string().default('default'),
              model: z.string().optional()
            })
          }
        },
        async (req, res) => {
          const { message, conversationId } = req.body;
          await req.ai.memory.append(conversationId, { role: 'user', content: message });
          const history = req.ai.memory.getHistory(conversationId);
          const reply = await req.ai.chat({
            model: req.body.model || model,
            messages: [{ role: 'system', content: system }, ...history]
          });
          await req.ai.memory.append(conversationId, { role: 'assistant', content: String(reply.content) });
          res.json({
            conversationId,
            reply: reply.content,
            cached: reply.cached,
            historyLength: req.ai.memory.getHistory(conversationId).length,
            usage: reply.usage
          });
        }
      );
    },

    /**
     * One-line SSE token-streaming AI endpoint.
     */
    aiStream(routePath, { model = 'aifusion-mock-1', system = 'You are a helpful AI assistant.' } = {}) {
      return app.post(
        routePath,
        {
          schema: {
            body: z.object({
              prompt: z.string().min(1),
              model: z.string().optional()
            })
          }
        },
        async (req, res) => {
          await res.sse(
            req.ai.streamChat({
              model: req.body.model || model,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: req.body.prompt }
              ]
            })
          );
        }
      );
    },

    /**
     * One-line governed autonomous agent endpoint (supports tool approval flow).
     */
    aiAgent(routePath, agent) {
      return app.post(
        routePath,
        {
          schema: {
            body: z.object({
              goal: z.string().min(1),
              approvedTools: z.array(z.string()).optional()
            })
          }
        },
        async (req, res) => {
          const result = await agent.run(req.ctx, req.body.goal, {
            approvedTools: req.body.approvedTools || []
          });
          res.json(result);
        }
      );
    },

    /**
     * One-line cited + grounded RAG endpoint.
     */
    aiRag(routePath, { collection = 'docs', model = 'aifusion-mock-1', topK = 4 } = {}) {
      return app.post(
        routePath,
        {
          schema: {
            body: z.object({
              question: z.string().min(1),
              topK: z.number().int().min(1).max(20).optional()
            })
          }
        },
        async (req, res) => {
          const result = await req.ai.rag.ask({
            collection,
            question: req.body.question,
            model,
            topK: req.body.topK || topK
          });
          res.json(result);
        }
      );
    },

    enableJobs(jobOptions = {}) {
      kernel.use(jobsPlugin(jobOptions));
      app.jobs = kernel.container.resolve('jobs.queue');
      return app;
    },

    job(name, handler, jobOpts) {
      if (!app.jobs) app.enableJobs();
      app.jobs.define(name, handler, jobOpts);
      return app;
    },

    schedule(name, intervalMs, fn) {
      if (!app.jobs) app.enableJobs();
      return app.jobs.schedule(name, intervalMs, fn);
    },

    enableRealtime() {
      kernel.use(realtimePlugin());
      app.realtime = kernel.container.resolve('realtime.hub');
      return app;
    },

    /**
     * v2.0: Typed Event Bus + Transactional Outbox (`req.events.emit`, `req.events.stage`).
     */
    enableEvents(eventOpts = {}) {
      kernel.use(eventsPlugin(eventOpts));
      app.events = kernel.container.resolve('events.bus');
      app.outbox = kernel.container.resolve('events.outbox');
      return app;
    },

    on(eventPattern, handler) {
      if (!app.events) app.enableEvents();
      return app.events.on(eventPattern, handler);
    },

    /**
     * v2.0: Smart LRU Cache with SWR & Tag Invalidation (`req.cache.getOrSet`).
     */
    enableSmartCache(cacheOpts = {}) {
      kernel.use(cachePlugin(cacheOpts));
      app.smartCache = kernel.container.resolve('cache.smart');
      return app;
    },

    /**
     * v2.0: Secure Object/File Storage with E2EE at rest & pre-signed download tokens (`req.storage`).
     */
    enableStorage(storageOpts = {}) {
      kernel.use(storagePlugin(storageOpts));
      app.storage = kernel.container.resolve('storage.engine');
      return app;
    },

    /**
     * v2.0: XSS-safe Templated Mailer with dev preview outbox (`req.mailer.send`).
     */
    enableMailer(mailerOpts = {}) {
      kernel.use(mailerPlugin(mailerOpts));
      app.mailer = kernel.container.resolve('mailer.client');
      return app;
    },

    /**
     * Full-text search engine with fuzzy matching, facets, and highlighting (`req.search`).
     */
    enableSearch() {
      kernel.use(searchPlugin());
      app.search = kernel.container.resolve('search.engine');
      return app;
    },

    /**
     * Internationalization with Accept-Language negotiation (`req.t`, `req.i18n`).
     */
    enableI18n(i18nOpts = {}) {
      kernel.use(i18nPlugin(i18nOpts));
      app.i18n = kernel.container.resolve('i18n');
      return app;
    },

    /**
     * SaaS plan entitlements & metered usage quotas (`req.billing`, `app.requirePlan`, `app.meter`).
     */
    enableBilling(billingOpts = {}) {
      kernel.use(billingPlugin(billingOpts));
      app.billing = kernel.container.resolve('billing.engine');
      return app;
    },

    requirePlan(feature) {
      return async (req, _res, next) => {
        req.billing?.requireEntitlement(feature);
        return next();
      };
    },

    meter(metric, amount = 1) {
      return async (req, _res, next) => {
        req.billing?.recordUsage(metric, amount);
        return next();
      };
    },

    /**
     * v2.0: One-line Auto-CRUD REST Resource Generator!
     * Generates GET (paginated), GET /:id, POST (Zod validated), PATCH /:id, DELETE /:id
     * with optional RBAC guards and automatic event emission.
     */
    resource(basePath, { table, schema = null, guardPrefix = null, emitEvents = true } = {}) {
      const cleanBase = basePath.replace(/\/+$/, '');
      const repoName = table || cleanBase.split('/').filter(Boolean).pop();

      const maybeGuard = (action) => (guardPrefix ? [app.guard(`${guardPrefix}:${action}`)] : []);

      // GET list (paginated)
      app.get(cleanBase, ...maybeGuard('read'), async (req, res) => {
        const repo = req.db[repoName];
        const page = await repo.paginate({
          page: Number(req.query.page) || 1,
          pageSize: Number(req.query.pageSize) || 20
        });
        res.json(page);
      });

      // GET by id
      app.get(`${cleanBase}/:id`, ...maybeGuard('read'), async (req, res) => {
        const record = await req.db[repoName].requireById(req.params.id);
        res.json(record);
      });

      // POST create
      const postOpts = schema ? { schema: { body: schema } } : {};
      app.post(cleanBase, postOpts, ...maybeGuard('create'), async (req, res) => {
        const created = await req.db[repoName].create(req.body);
        if (emitEvents && req.events) {
          await req.events.emit(`${repoName}.created`, created);
        }
        res.created(created);
      });

      // PATCH update
      app.patch(`${cleanBase}/:id`, ...maybeGuard('update'), async (req, res) => {
        const updated = await req.db[repoName].update(req.params.id, req.body);
        if (emitEvents && req.events) {
          await req.events.emit(`${repoName}.updated`, updated);
        }
        res.json(updated);
      });

      // DELETE remove
      app.delete(`${cleanBase}/:id`, ...maybeGuard('delete'), async (req, res) => {
        await req.db[repoName].delete(req.params.id);
        if (emitEvents && req.events) {
          await req.events.emit(`${repoName}.deleted`, { id: req.params.id });
        }
        res.noContent();
      });

      return app;
    },

    /**
     * v2.0: File-based Auto-Route Loader!
     * Scans a directory (`routes/users.js`, `routes/posts/[id].js`) and mounts
     * exported GET, POST, PUT, PATCH, DELETE handlers automatically.
     */
    async loadRoutes(routesDir, { prefix = '' } = {}) {
      const absRoot = path.resolve(routesDir);
      if (!fs.existsSync(absRoot)) return [];

      const mounted = [];
      const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

      async function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            await walk(full);
          } else if (entry.isFile() && /\.(mjs|js)$/.test(entry.name)) {
            const rel = path.relative(absRoot, full).split(path.sep).join('/');
            const withoutExt = rel.replace(/\.(mjs|js)$/, '');
            const routeSegments = withoutExt
              .split('/')
              .filter((seg, idx, arr) => !(seg === 'index' && idx === arr.length - 1))
              .map((seg) => seg.replace(/^\[([a-zA-Z0-9_]+)\]$/, ':$1'));
            const routePath = joinPath(prefix, `/${routeSegments.join('/')}`);

            const mod = await import(pathToFileURL(full).href);
            for (const method of HTTP_METHODS) {
              if (typeof mod[method] === 'function') {
                registerRoute(method, routePath, [mod[method]]);
                mounted.push({ method, path: routePath, file: rel });
              }
            }
          }
        }
      }

      await walk(absRoot);
      return mounted;
    },

    /**
     * Mounts an SSE real-time pub/sub channel endpoint in one line.
     */
    channel(routePath, channelNameOrFn = 'default') {
      if (!app.realtime) app.enableRealtime();
      app.get(routePath, (req, res) => {
        const name = typeof channelNameOrFn === 'function' ? channelNameOrFn(req) : channelNameOrFn;
        app.realtime.subscribe(name, req.raw, res.raw, req.user || { id: req.traceId });
      });
      return app;
    },

    enableMetrics(metricsPath = '/metrics') {
      app.get(metricsPath, (_req, res) => {
        res.json({
          metrics: kernel.metrics.snapshot(),
          jobs: app.jobs ? app.jobs.stats() : null,
          realtimeChannels: app.realtime ? app.realtime.channelCount() : 0
        });
      });
      return app;
    },

    /**
     * Auto-generates OpenAPI 3.1 JSON (`/openapi.json`) and a CSP-safe interactive explorer UI (`/docs`).
     */
    enableDocs({ docsPath = '/docs', specPath = '/openapi.json', title = kernel.name, version = '0.1.0' } = {}) {
      app.get(specPath, (_req, res) => {
        res.json(buildOpenApiSpec({ title, version, routes: router.routes() }));
      });
      app.get(docsPath, (req, res) => {
        res.html(renderDocsHtml({ title, specUrl: specPath, nonce: req.nonce }));
      });
      return app;
    },

    printRoutes() {
      const list = router.routes().map((r) => ({
        method: r.method,
        path: r.path,
        validated: Boolean(r.schema),
        rateLimit: r.rateLimit ? `${r.rateLimit.max}/${r.rateLimit.windowMs}ms` : 'default'
      }));
      return list;
    },

    async listen(port = kernel.config.PORT, hostOrCallback, maybeCallback) {
      let host = kernel.config.HOST;
      let callback = null;

      if (typeof hostOrCallback === 'function') {
        callback = hostOrCallback;
      } else if (typeof hostOrCallback === 'string') {
        host = hostOrCallback;
        if (typeof maybeCallback === 'function') callback = maybeCallback;
      }

      serverInstance = createServer(kernel, router, {
        maxBodyBytes: options.maxBodyBytes,
        timeoutMs: options.timeoutMs,
        rateLimit: options.rateLimit,
        allowedOrigins: options.allowedOrigins,
        trustProxy: options.trustProxy,
        resolveUser:
          options.resolveUser ||
          (apiKeyManager
            ? async (req, k) => {
                const rawApiKey = req.headers['x-api-key'];
                if (rawApiKey) {
                  const verified = apiKeyManager.verify(rawApiKey);
                  if (verified) return verified;
                }
                if (k.container.has('auth.sessions')) {
                  const sessions = k.container.resolve('auth.sessions');
                  const tok = sessions.parseCookieHeader(req.headers.cookie);
                  return sessions.verify(tok)?.user || null;
                }
                return null;
              }
            : null),
        onRawBody: e2eeConfig
          ? async ({ req, pathname, body }) => {
              const isE2EE = req.headers['x-aifusion-e2ee'] === 'v1' || body?.e2ee === 'v1';
              if (isE2EE && body && typeof body === 'object') {
                const decrypted = openE2EE(body, e2eeConfig.keyPair.privateKey, { aad: pathname });
                return {
                  body: decrypted,
                  e2ee: {
                    encrypted: true,
                    clientPublicKey: body.epk,
                    aad: pathname
                  }
                };
              }
              if (
                e2eeConfig.required &&
                req.method !== 'GET' &&
                req.method !== 'HEAD' &&
                pathname !== '/.well-known/aifusion-e2ee'
              ) {
                throw new AuthorizationError('End-to-End Encryption (X-Aifusion-E2EE: v1) is required.', {
                  code: 'E2EE_REQUIRED'
                });
              }
              return { body, e2ee: { encrypted: false } };
            }
          : null
      });

      const info = await serverInstance.listen(port, host);
      if (callback) callback(info);
      return info;
    },

    async close() {
      if (serverInstance) {
        await serverInstance.close();
        serverInstance = null;
      }
    }
  };

  return app;
}

export default aifusion;
export {
  z,
  service,
  defineWorkflow,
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
  createGuardrails,
  createCircuitBreaker,
  createFeatureFlags,
  createSafeFetch,
  createThreatShield,
  createApiKeyManager,
  signWebhookPayload,
  verifyWebhookSignature,
  createMigrationRunner,
  createInMemoryAdapter,
  createChromaAdapter,
  createMockProvider,
  createOpenAICompatibleProvider,
  createJobQueue,
  createChannelHub,
  // v2.0 Modules
  createEventBus,
  createOutbox,
  createSmartCache,
  createStorage,
  createMailer,
  defineEmailTemplate,
  createSearchEngine,
  createI18n,
  createBillingEngine,
  createTestClient,
  runSecuritySmokeSuite,
  // @aifusion/crypto End-to-End Encryption & Security Primitives
  generateKeyPair,
  deriveSharedKey,
  encryptAES256GCM,
  decryptAES256GCM,
  sealE2EE,
  openE2EE,
  createE2EEFetch,
  createFieldEncryptor,
  hashPassword,
  verifyPassword,
  generateSigningKeyPair,
  signEd25519,
  verifyEd25519
};
