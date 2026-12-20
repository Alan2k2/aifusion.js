# Changelog

All notable changes to **aifusion.js** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-12-20

### Added
- **`@aifusion/search`**: Zero-dependency full-text search engine with weighted fields, Levenshtein fuzzy typo matching, tenant isolation, facet counts, and safe `<mark>` highlighting (`app.enableSearch()`).
- **`@aifusion/i18n`**: Localization engine with nested dot keys, pluralization, `Accept-Language` negotiation, and `Intl` currency/date formatters (`app.enableI18n()`, `req.t()`).
- **`@aifusion/billing`**: SaaS plan entitlements & metered usage quotas (`app.enableBilling()`, `app.requirePlan()`, `app.meter()`).
- **`@aifusion/testing`**: Fluent in-process test client (`createTestClient`) and automated security smoke fuzzer (`runSecuritySmokeSuite`).
- **`@aifusion/events`**: Typed async Event Bus with wildcard patterns (`order.*`, `*`), Zod validation, and Transactional Outbox (`stage()` / `flush()`).
- **`@aifusion/cache`**: Smart LRU cache with TTL, tag invalidation, Stale-While-Revalidate (`getOrSet`), and single-flight stampede protection.
- **`@aifusion/storage`**: Secure object/file storage with extension allowlists, size limits, SHA-256 checksums, optional AES-256-GCM encryption at rest, and HMAC-SHA256 pre-signed download tokens.
- **`@aifusion/mailer`**: XSS-safe HTML/text email template engine (`defineEmailTemplate`) and transactional mailer with built-in dev preview outbox.
- **v2.0 DX Helpers in `aifusion`**:
  - `app.resource('/api/tasks', { table, schema, guardPrefix })` — 1-line paginated REST CRUD generator with automatic event emission.
  - `app.loadRoutes('./routes', { prefix })` — file-based auto-route loader (`[id].js` → `/:id`).
  - `app.enableEvents()`, `app.on()`, `app.enableSmartCache()`, `app.enableStorage()`, `app.enableMailer()`.

## [0.1.0] - 2026-12-20

### Added
- **End-to-End Encryption & Security (`@aifusion/crypto`)**: X25519 ECDH + HKDF-SHA256 + AES-256-GCM E2EE transport (`app.enableE2EE()`, `createE2EEFetch()`), field-level encryption with key rotation, Ed25519 signatures, scrypt password hashing, SHA-256 hash-chained tamper-evident audit logs, Threat Shield (SQLi/XSS/path traversal blocking), SHA-256 API key manager, Saga Workflows (`defineWorkflow`), and live `/_aifusion` dashboard.
- **Core Kernel & Observability**: `@aifusion/kernel` (lifecycle, DI, Zod config guards, errors, immutable context, `service()`, circuit breaker, feature flags) and `@aifusion/observability` (structured JSON logging with secret/PII redaction, audit trail, metrics).
- **HTTP & Security**: `@aifusion/http` (typed router, CSP nonces, CSRF origin checks, rate limits, body limits, timeouts, SSE, SSRF-safe `createSafeFetch`, HMAC webhook verification).
- **Auth**: `@aifusion/auth` (RBAC/ABAC policy engine, tenant scope, rotating HMAC-SHA256 sessions, MFA hooks).
- **Data & Adapters**: `@aifusion/data` (N+1 batched eager loading, DataLoader cache, query budgets, pagination, upsert, transactions, lock-protected migrations) plus PostgreSQL, MySQL, MongoDB, Firebase, and ChromaDB adapters.
- **Governed AI**: `@aifusion/ai` (model allowlists, budgets, PII redaction, approval-gated tools, cited RAG with prompt-injection filtering, versioned prompts & fixture evaluation).
- **Jobs, Realtime & UI**: `@aifusion/jobs` (queues, retries, dead-letter queue, schedules), `@aifusion/realtime` (SSE channels & presence), and `@aifusion/ui` (dev server with live reload + asset-hashing production builder).
- **Unified API & CLI**: Express-style `aifusion()` entry point with OpenAPI 3.1 `/docs`, caching, idempotency, CORS, static serving, and the independent `fuse` CLI (`fuse server.js`, `fuse watch`, `fuse run`, `fuse run build`, `fuse sbom`, `fuse check`, `fuse init`, `fuse create`).
- **Governance**: Apache License 2.0, `NOTICE`, `SECURITY.md`, `CONTRIBUTING.md`, and GitHub Actions CI.
