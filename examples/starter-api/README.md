# Starter API Example (`@aifusion/starter-api`)

Full vertical slice demonstrating:
- `service('orders.create', ...)` business layer + transactions (`ctx.tx`)
- RBAC/ABAC authorization & rotating signed sessions (`/api/auth/login`)
- N+1-free batched eager loading (`orders.with('customer')`) + `queryReport`
- Governed AI RAG (`/api/ai/ask`) with ChromaDB citations & prompt-injection filtering
- Security headers, CSP nonces, CSRF origin checks, body limits, rate limiting, and `/health/live` + `/health/ready`

## Run

```bash
fuse examples/starter-api/src/server.js
```

## Test

```bash
node --test examples/starter-api/test/integration.test.js
```
