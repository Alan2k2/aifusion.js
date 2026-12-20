import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { applySecurityHeaders, createNonce } from '@aifusion/http';

const MIME_TYPES = {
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

const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function contentHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 8);
}

/**
 * Builds a frontend project into `dist/` with content-hashed JS/CSS assets,
 * duplicate CSS prevention, preload tags, and `manifest.json`.
 */
export function buildFrontend(options = {}) {
  const start = performance.now();
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const outDir = path.resolve(options.outDir || path.join(rootDir, 'dist'));
  const assetsDir = path.join(outDir, 'assets');

  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(assetsDir, { recursive: true });

  const manifest = {
    framework: 'aifusion.js',
    builtAt: new Date().toISOString(),
    assets: {}
  };

  // Hash & copy JS and CSS files from src/ and root
  const allFiles = walkFiles(rootDir);
  const hashedUrlMap = new Map(); // relative posix path -> /assets/name.<hash>.ext

  for (const file of allFiles) {
    const rel = path.relative(rootDir, file).split(path.sep).join('/');
    const ext = path.extname(file).toLowerCase();

    if (rel === 'package.json' || rel === 'package-lock.json' || rel.startsWith('test/')) {
      continue;
    }

    if (ext === '.js' || ext === '.mjs' || ext === '.css') {
      const buf = fs.readFileSync(file);
      const hash = contentHash(buf);
      const base = path.basename(file, ext);
      const hashedName = `${base}.${hash}${ext}`;
      const target = path.join(assetsDir, hashedName);
      fs.writeFileSync(target, buf);
      const publicUrl = `/assets/${hashedName}`;
      hashedUrlMap.set(rel, publicUrl);
      hashedUrlMap.set(`/${rel}`, publicUrl);
      hashedUrlMap.set(`./${rel}`, publicUrl);
      manifest.assets[rel] = {
        file: `assets/${hashedName}`,
        url: publicUrl,
        size: buf.length,
        integrity: `sha256-${crypto.createHash('sha256').update(buf).digest('base64')}`
      };
    } else if (rel.startsWith('public/') || ext === '.svg' || ext === '.png' || ext === '.ico') {
      const targetRel = rel.startsWith('public/') ? rel.slice('public/'.length) : rel;
      const target = path.join(outDir, targetRel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(file, target);
    }
  }

  // Process HTML files: rewrite asset URLs, deduplicate CSS links, add preload hints
  const htmlFiles = allFiles.filter((f) => path.extname(f).toLowerCase() === '.html');
  for (const htmlFile of htmlFiles) {
    const rel = path.relative(rootDir, htmlFile).split(path.sep).join('/');
    let html = fs.readFileSync(htmlFile, 'utf8');

    const seenCss = new Set();
    const preloads = [];

    // Deduplicate and rewrite <link rel="stylesheet" href="...">
    html = html.replace(
      /<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi,
      (match, href) => {
        const mapped = hashedUrlMap.get(href) || href;
        if (seenCss.has(mapped)) return '';
        seenCss.add(mapped);
        preloads.push(`<link rel="preload" href="${mapped}" as="style">`);
        return match.replace(href, mapped);
      }
    );

    // Rewrite <script ... src="...">
    html = html.replace(
      /<script\s+[^>]*src=["']([^"']+)["'][^>]*>/gi,
      (match, src) => {
        const mapped = hashedUrlMap.get(src) || src;
        preloads.push(`<link rel="modulepreload" href="${mapped}">`);
        return match.replace(src, mapped);
      }
    );

    if (preloads.length > 0 && html.includes('</head>')) {
      html = html.replace('</head>', `  ${preloads.join('\n  ')}\n</head>`);
    }

    const outHtml = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(outHtml), { recursive: true });
    fs.writeFileSync(outHtml, html, 'utf8');
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const durationMs = Number((performance.now() - start).toFixed(2));
  return {
    rootDir,
    outDir,
    htmlCount: htmlFiles.length,
    assetCount: Object.keys(manifest.assets).length,
    durationMs,
    manifest
  };
}

/**
 * Starts the local frontend development server with CSP nonces, security headers,
 * and automatic browser live reload on file changes (`fuse run`).
 */
export function startDevServer(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const host = options.host || '127.0.0.1';
  const port = Number(options.port ?? 3000);
  const sseClients = new Set();

  const LIVE_RELOAD_SNIPPET = (nonce) =>
    `<script nonce="${nonce}">
(() => {
  const es = new EventSource('/__fuse_reload');
  es.onmessage = (e) => { if (e.data === 'reload') location.reload(); };
})();
</script>`;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/__fuse_reload') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      res.write('data: connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    const nonce = createNonce();
    applySecurityHeaders(res, {
      nonce,
      isProduction: false,
      csp: `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:`
    });

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidates = [
      path.join(rootDir, relPath),
      path.join(rootDir, 'public', relPath),
      path.join(rootDir, relPath, 'index.html')
    ];

    let targetFile = null;
    for (const candidate of candidates) {
      const resolved = path.resolve(candidate);
      if (!resolved.startsWith(rootDir)) continue; // Prevent path traversal
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        targetFile = resolved;
        break;
      }
    }

    if (!targetFile) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(targetFile).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';

    if (ext === '.html') {
      let html = fs.readFileSync(targetFile, 'utf8');
      const snippet = LIVE_RELOAD_SNIPPET(nonce);
      html = html.includes('</body>') ? html.replace('</body>', `${snippet}\n</body>`) : `${html}\n${snippet}`;
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }

    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
    fs.createReadStream(targetFile).pipe(res);
  });

  // Watch rootDir for live reload
  let watcher = null;
  let debounceTimer = null;
  try {
    watcher = fs.watch(rootDir, { recursive: true }, (_event, filename) => {
      if (!filename || filename.includes('node_modules') || filename.startsWith('dist')) return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        for (const client of sseClients) {
          client.write('data: reload\n\n');
        }
      }, 100);
    });
  } catch {
    // Fallback gracefully on platforms without recursive watch
  }

  async function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        const addr = server.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve({ host, port: boundPort, url: `http://${host}:${boundPort}` });
      });
    });
  }

  async function close() {
    if (watcher) watcher.close();
    clearTimeout(debounceTimer);
    for (const client of sseClients) client.end();
    sseClients.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, listen, close };
}
