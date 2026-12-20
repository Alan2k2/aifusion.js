import http from 'node:http';
import {
  NotFoundError,
  PayloadTooLargeError,
  TimeoutError,
  ValidationError,
  normalizeError
} from '@aifusion/kernel';
import { createTraceId } from '@aifusion/observability';
import { applySecurityHeaders, createNonce, createRateLimiter, verifyOrigin } from './security.js';

export async function streamSSE(res, generator) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive'
  });

  for await (const chunk of generator) {
    const event = typeof chunk === 'object' && chunk?.event ? chunk.event : 'message';
    const data = typeof chunk === 'object' && 'data' in chunk ? chunk.data : chunk;
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    res.write(`event: ${event}\ndata: ${payload}\n\n`);
  }
  res.end();
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      req.resume();
      reject(new PayloadTooLargeError(`Request body exceeded ${maxBytes} bytes.`));
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.resume();
        reject(new PayloadTooLargeError(`Request body exceeded ${maxBytes} bytes.`));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      const contentType = req.headers['content-type'] || '';
      if (contentType.includes('application/json') || raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(new ValidationError('Malformed JSON in request body.'));
        }
        return;
      }
      resolve(raw);
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(`Request exceeded ${timeoutMs}ms timeout.`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createServer(kernel, router, options = {}) {
  const {
    maxBodyBytes = 1024 * 1024, // 1 MB default
    timeoutMs = 15_000,
    rateLimit = { windowMs: 60_000, max: 120 },
    allowedOrigins = [],
    resolveUser = null,
    trustProxy = false,
    onRawBody = null
  } = options;

  const limiter = createRateLimiter(rateLimit);
  let activeRequests = 0;
  let draining = false;

  async function handleRequest(req, res) {
    const start = performance.now();
    const traceId = createTraceId();
    const nonce = createNonce();

    applySecurityHeaders(res, {
      nonce,
      isProduction: kernel.config.NODE_ENV === 'production'
    });
    res.setHeader('X-Trace-Id', traceId);

    if (draining) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Server is shutting down', traceId } }));
      return;
    }

    activeRequests += 1;
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      // Built-in liveness and readiness health endpoints
      if (req.method === 'GET' && pathname === '/health/live') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', state: kernel.state }));
        return;
      }

      if (req.method === 'GET' && pathname === '/health/ready') {
        const health = await kernel.checkHealth();
        const code = health.status === 'ok' ? 200 : 503;
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(health));
        return;
      }

      // CSRF Origin check for mutating requests
      verifyOrigin(req, allowedOrigins);

      const matched = router.match(req.method || 'GET', pathname);
      if (!matched) {
        throw new NotFoundError(`Route ${req.method} ${pathname} not found.`, { traceId });
      }

      const { route, params } = matched;

      // Rate limiting
      const clientIp =
        (trustProxy && req.headers['x-forwarded-for']?.split(',')[0]?.trim()) ||
        req.socket?.remoteAddress ||
        'unknown';
      limiter.enforce(`${clientIp}:${route.method}:${route.path}`, res, route.rateLimit || {});

      // Resolve authenticated user (custom resolver or session cookie)
      let user = null;
      if (typeof resolveUser === 'function') {
        user = await resolveUser(req, kernel);
      } else if (kernel.container.has('auth.sessions')) {
        const sessions = kernel.container.resolve('auth.sessions');
        const token = sessions.parseCookieHeader(req.headers.cookie);
        const verified = sessions.verify(token);
        if (verified) user = verified.user;
      }

      const ctx = kernel.createRequestContext({
        traceId,
        nonce,
        user,
        tenant: user?.tenantId || req.headers['x-tenant-id'] || null,
        locale: req.headers['accept-language']?.split(',')[0] || 'en'
      });

      // Parse & validate input
      let rawBody =
        req.method === 'GET' || req.method === 'HEAD'
          ? undefined
          : await readBody(req, route.maxBodyBytes ?? maxBodyBytes);

      let e2eeMeta = null;
      if (typeof onRawBody === 'function') {
        const transformed = await onRawBody({ req, res, pathname, body: rawBody });
        if (transformed) {
          rawBody = transformed.body;
          e2eeMeta = transformed.e2ee || null;
        }
      }

      const rawQuery = Object.fromEntries(url.searchParams.entries());
      let validatedParams = params;
      let validatedQuery = rawQuery;
      let validatedBody = rawBody;

      if (route.schema) {
        if (route.schema.params) validatedParams = route.schema.params.parse(params);
        if (route.schema.query) validatedQuery = route.schema.query.parse(rawQuery);
        if (route.schema.body) validatedBody = route.schema.body.parse(rawBody);
      }

      const reqData = {
        req,
        res,
        params: validatedParams,
        query: validatedQuery,
        body: validatedBody,
        headers: req.headers,
        e2ee: e2eeMeta,
        streamSSE: (gen) => streamSSE(res, gen)
      };

      // Execute middleware pipeline + handler with timeout
      const mws = router.middlewares();
      let idx = -1;
      async function dispatch(i) {
        if (i <= idx) throw new Error('next() called multiple times');
        idx = i;
        if (i < mws.length) {
          return mws[i](ctx, reqData, () => dispatch(i + 1));
        }
        return route.handler(ctx, reqData);
      }

      const result = await withTimeout(dispatch(0), route.timeoutMs ?? timeoutMs);

      if (!res.writableEnded) {
        if (result && typeof result === 'object' && '__aifusionResponse' in result) {
          res.writeHead(result.status || 200, {
            'Content-Type': 'application/json; charset=utf-8',
            ...(result.headers || {})
          });
          res.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(result === undefined ? { ok: true } : result));
        }
      }

      const durationMs = Number((performance.now() - start).toFixed(2));
      kernel.metrics.increment('http.requests', 1, { method: req.method, path: route.path, status: res.statusCode });
      kernel.metrics.observe('http.duration_ms', durationMs, { method: req.method, path: route.path });
      ctx.logger?.info('http.request', {
        method: req.method,
        path: pathname,
        status: res.statusCode,
        durationMs
      });
    } catch (err) {
      const normalized = normalizeError(err, traceId);
      const durationMs = Number((performance.now() - start).toFixed(2));
      kernel.metrics.increment('http.errors', 1, { code: normalized.code, status: normalized.statusCode });
      kernel.logger.warn('http.error', {
        traceId,
        method: req.method,
        url: req.url,
        code: normalized.code,
        status: normalized.statusCode,
        durationMs
      });

      if (!res.writableEnded) {
        res.writeHead(normalized.statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(normalized.toJSON()));
      }
    } finally {
      activeRequests -= 1;
    }
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function listen(port = kernel.config.PORT, host = kernel.config.HOST) {
    if (kernel.state !== 'running') {
      await kernel.boot();
    }
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        const addr = server.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : port;
        kernel.logger.info('http.listening', { host, port: boundPort });
        resolve({ host, port: boundPort, url: `http://${host}:${boundPort}` });
      });
    });
  }

  async function close() {
    draining = true;
    await new Promise((resolve) => server.close(() => resolve()));
    await kernel.shutdown('http.close');
  }

  return {
    server,
    listen,
    close,
    limiter,
    get activeRequests() {
      return activeRequests;
    }
  };
}

export function json(body, status = 200, headers = {}) {
  return { __aifusionResponse: true, status, headers, body };
}
