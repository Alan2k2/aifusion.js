/**
 * Fluent in-process HTTP test client for aifusion.js apps.
 * Starts the app on an ephemeral port (0) and provides clean .get/.post/.patch/.delete helpers.
 */
export async function createTestClient(app) {
  const info = await app.listen(0, '127.0.0.1');
  const baseUrl = info.url;
  let defaultHeaders = {};

  async function request(method, path, { body, headers = {} } = {}) {
    const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const mergedHeaders = { ...defaultHeaders, ...headers };
    if (body !== undefined && !mergedHeaders['Content-Type']) {
      mergedHeaders['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, {
      method,
      headers: mergedHeaders,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    });

    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    let json = null;
    if (contentType.includes('application/json') && text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      text,
      json
    };
  }

  const client = {
    url: baseUrl,
    withHeaders(hdrs) {
      defaultHeaders = { ...defaultHeaders, ...hdrs };
      return client;
    },
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts = {}) => request('POST', path, { ...opts, body }),
    put: (path, body, opts = {}) => request('PUT', path, { ...opts, body }),
    patch: (path, body, opts = {}) => request('PATCH', path, { ...opts, body }),
    delete: (path, opts) => request('DELETE', path, opts),
    close: () => app.close()
  };

  return client;
}

/**
 * Automated security smoke probe: fires CSRF, SQLi, XSS, and path-traversal
 * attacks against a target endpoint and verifies the server rejects them with 4xx.
 */
export async function runSecuritySmokeSuite(client, targetPath) {
  const probes = [
    {
      name: 'CSRF cross-origin block',
      run: () =>
        client.post(targetPath, { test: '1' }, { headers: { Origin: 'https://evil-attacker.invalid' } })
    },
    {
      name: 'SQLi UNION SELECT block',
      run: () => client.post(targetPath, { q: "1' UNION SELECT * FROM users--" })
    },
    {
      name: 'XSS script tag block',
      run: () => client.post(targetPath, { q: '<script>alert(1)</script>' })
    },
    {
      name: 'Path traversal block',
      run: () => client.post(targetPath, { file: '../../../etc/passwd' })
    }
  ];

  const results = [];
  for (const probe of probes) {
    const res = await probe.run();
    const blocked = res.status >= 400 && res.status < 500;
    results.push({ name: probe.name, status: res.status, blocked });
  }

  return {
    allBlocked: results.every((r) => r.blocked),
    results
  };
}
