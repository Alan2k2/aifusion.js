import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildFrontend, startDevServer } from '../src/index.js';

test('buildFrontend hashes JS/CSS assets, deduplicates CSS, and generates manifest.json', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifusion-ui-build-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src'));
    fs.writeFileSync(path.join(tmpDir, 'src', 'app.js'), 'console.log("hello");');
    fs.writeFileSync(path.join(tmpDir, 'src', 'style.css'), 'body { color: white; }');
    fs.writeFileSync(
      path.join(tmpDir, 'index.html'),
      `<!doctype html><html><head>
        <link rel="stylesheet" href="./src/style.css" />
        <link rel="stylesheet" href="./src/style.css" />
      </head><body><script type="module" src="./src/app.js"></script></body></html>`
    );

    const outDir = path.join(tmpDir, 'dist');
    const result = buildFrontend({ rootDir: tmpDir, outDir });

    assert.equal(result.htmlCount, 1);
    assert.equal(result.assetCount, 2);
    assert.ok(fs.existsSync(path.join(outDir, 'manifest.json')));

    const builtHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    // Duplicate CSS removed -> only 1 stylesheet link remains
    const cssMatches = builtHtml.match(/rel="stylesheet"/g) || [];
    assert.equal(cssMatches.length, 1);
    assert.match(builtHtml, /\/assets\/app\.[a-f0-9]{8}\.js/);
    assert.match(builtHtml, /\/assets\/style\.[a-f0-9]{8}\.css/);
    assert.match(builtHtml, /rel="modulepreload"/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('startDevServer serves HTML with CSP nonce and live reload snippet', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifusion-ui-dev-'));
  fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body><h1>Hi</h1></body></html>');

  const dev = startDevServer({ rootDir: tmpDir, port: 0 });
  const { url } = await dev.listen();
  try {
    const res = await fetch(`${url}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') || '', /nonce-/);
    const html = await res.text();
    assert.match(html, /__fuse_reload/);
  } finally {
    await dev.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
