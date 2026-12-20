import aifusion, { z } from 'aifusion';

const app = aifusion({ name: 'hello-aifusion' });

// Enable in-memory DB & governed AI with one line each
app.enableData({ schemas: { todos: {} } });
app.enableAI();

// Express-style middleware
app.use((req, res, next) => {
  res.set('X-Powered-By', 'aifusion.js');
  return next();
});

app.get('/', (req, res) => {
  res.json({ message: 'Hello from aifusion.js!', traceId: req.traceId });
});

app.get('/hello/:name', (req, res) => {
  res.send(`Hello, ${req.params.name}!`);
});

app.get('/todos', async (req, res) => {
  const todos = await req.db.todos.findMany();
  res.json({ todos });
});

app.post('/todos', { schema: { body: z.object({ title: z.string().min(1) }) } }, async (req, res) => {
  const todo = await req.db.todos.create({ title: req.body.title, done: false });
  res.status(201).json(todo);
});

app.post('/ask', { schema: { body: z.object({ prompt: z.string().min(1) }) } }, async (req, res) => {
  const result = await req.ai.chat({
    model: 'aifusion-mock-1',
    messages: [{ role: 'user', content: req.body.prompt }]
  });
  res.json(result);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://127.0.0.1:${PORT}`);
});
