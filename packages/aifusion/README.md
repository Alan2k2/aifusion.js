# `aifusion`

Unified Express-style entry point for the **aifusion.js** framework.

## Usage

```js
import aifusion, { z } from 'aifusion';

const app = aifusion({ name: 'my-service' });

app.enableAuth({ roles: { admin: ['*'], user: ['notes:read', 'notes:create'] } });
app.enableData({ schemas: { notes: { tenantScoped: true } } });
app.enableAI();
app.enableJobs();
app.enableRealtime();
app.enableMetrics('/metrics');

app.get('/', (req, res) => {
  res.json({ status: 'ok', traceId: req.traceId });
});

app.post('/notes', app.guard('notes:create'), { schema: { body: z.object({ title: z.string().min(1) }) } }, async (req, res) => {
  const note = await req.db.notes.create({ title: req.body.title });
  res.created(note);
});

app.listen(3000, () => console.log('Listening on http://127.0.0.1:3000'));
```

## Highlights

- **Routing**: `app.get`, `post`, `put`, `patch`, `delete`, `app.use`, `app.group(prefix, fn)`, `app.static(dir)`
- **Security & Reliability**: `app.authRequired()`, `app.guard(perm)`, `app.enableCors()`, `app.cache({ ttlMs, tag })`, `app.invalidateCache(tag)`, `app.idempotent()`
- **Request Helpers**: `req.params`, `req.query`, `req.body`, `req.cookies`, `req.bearer`, `req.ip`, `req.header(name)`, `req.db`, `req.tx`, `req.ai`, `req.jobs`, `req.realtime`
- **Response Helpers**: `res.status(code)`, `res.json(data)`, `res.created(data)`, `res.noContent()`, `res.send(body)`, `res.html(markup)`, `res.redirect(url)`, `res.file(path)`, `res.cookie(...)`, `res.clearCookie(name)`, `res.sse(gen)`
