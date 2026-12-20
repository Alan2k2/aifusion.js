function compilePattern(path) {
  const normalized = path === '/' ? '/' : path.replace(/\/+$/, '');
  const paramNames = [];
  const regexStr = normalized
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        paramNames.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');

  return {
    regex: new RegExp(`^${regexStr}$`),
    paramNames,
    path: normalized
  };
}

export function createRouter() {
  const routes = [];
  const middlewares = [];

  function use(fn) {
    middlewares.push(fn);
    return router;
  }

  function add(method, path, configOrHandler, maybeHandler) {
    const isFn = typeof configOrHandler === 'function';
    const options = isFn ? {} : configOrHandler;
    const handler = isFn ? configOrHandler : maybeHandler;

    if (typeof handler !== 'function') {
      throw new TypeError(`Route ${method} ${path} requires a handler function.`);
    }

    const compiled = compilePattern(path);
    routes.push({
      method: method.toUpperCase(),
      ...compiled,
      schema: options.schema || null,
      rateLimit: options.rateLimit || null,
      maxBodyBytes: options.maxBodyBytes || null,
      timeoutMs: options.timeoutMs || null,
      handler
    });
    return router;
  }

  function match(method, pathname) {
    const upper = method.toUpperCase();
    const normalized = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
    for (const route of routes) {
      if (route.method !== upper) continue;
      const m = route.regex.exec(normalized);
      if (!m) continue;
      const params = {};
      route.paramNames.forEach((name, idx) => {
        params[name] = decodeURIComponent(m[idx + 1]);
      });
      return { route, params };
    }
    return null;
  }

  const router = {
    use,
    add,
    match,
    routes: () => [...routes],
    middlewares: () => [...middlewares],
    get: (path, cfg, h) => add('GET', path, cfg, h),
    post: (path, cfg, h) => add('POST', path, cfg, h),
    put: (path, cfg, h) => add('PUT', path, cfg, h),
    patch: (path, cfg, h) => add('PATCH', path, cfg, h),
    delete: (path, cfg, h) => add('DELETE', path, cfg, h)
  };

  return router;
}
