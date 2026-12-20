import fs from 'node:fs';
import path from 'node:path';

export function scaffoldApp(targetDir, options = {}) {
  const absDir = path.resolve(targetDir);
  const appName = options.name || path.basename(absDir);

  fs.mkdirSync(path.join(absDir, 'test'), { recursive: true });

  const pkg = {
    name: appName,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      dev: 'node --watch index.js',
      start: 'node index.js',
      test: 'node --test ./test/**/*.test.js'
    },
    dependencies: {
      aifusion: '^2.0.0'
    }
  };

  const indexCode = `import aifusion, { z } from 'aifusion';

const app = aifusion({ name: '${appName}' });

// Optional: enable built-in data layer & governed AI in one line each
app.enableData({ schemas: { notes: {} } });
app.enableAI();

app.get('/', (req, res) => {
  res.json({
    app: '${appName}',
    framework: 'aifusion.js',
    tagline: 'Build secure. Fuse intelligence.'
  });
});

app.get('/notes', async (req, res) => {
  const notes = await req.db.notes.findMany();
  res.json({ notes });
});

app.post('/notes', { schema: { body: z.object({ title: z.string().min(1) }) } }, async (req, res) => {
  const note = await req.db.notes.create({ title: req.body.title });
  res.status(201).json(note);
});

app.post('/ai/chat', { schema: { body: z.object({ prompt: z.string().min(1) }) } }, async (req, res) => {
  const reply = await req.ai.chat({
    model: 'aifusion-mock-1',
    messages: [{ role: 'user', content: req.body.prompt }]
  });
  res.json(reply);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(\`${appName} running at http://127.0.0.1:\${PORT}\`);
});
`;

  const envExample = `NODE_ENV=development
PORT=3000
HOST=127.0.0.1
LOG_LEVEL=info
SESSION_SECRET=replace-with-a-32-character-random-secret-key
`;

  const testCode = `import test from 'node:test';
import assert from 'node:assert/strict';

test('app sanity check', () => {
  assert.equal(1 + 1, 2);
});
`;

  fs.writeFileSync(path.join(absDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  fs.writeFileSync(path.join(absDir, 'index.js'), indexCode);
  fs.writeFileSync(path.join(absDir, '.env.example'), envExample);
  fs.writeFileSync(path.join(absDir, 'test', 'app.test.js'), testCode);

  return { dir: absDir, name: appName };
}
