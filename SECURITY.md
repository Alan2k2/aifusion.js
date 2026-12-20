# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes (active development) |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please report them privately via GitHub Security Advisories:
- https://github.com/Alan2k2/aifusion.js/security/advisories/new

Include as much of the following as possible:
- Affected package(s) (e.g., `@aifusion/http`, `@aifusion/auth`, `@aifusion/ai`, `@aifusion/cli`)
- Steps to reproduce or a minimal proof-of-concept
- Potential security impact and suggested remediation (if known)

### Response Targets
- **Initial acknowledgment**: within 48 hours
- **Triage & severity assessment**: within 5 business days
- **Fix & regression test**: every security fix ships with an automated regression test and a `CHANGELOG.md` entry

## Built-in Security Baseline

aifusion.js ships with layered secure-by-default controls:
- **HTTP**: Per-request CSP nonces, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, CSRF origin validation, body-size caps, timeouts, and per-route rate limiting.
- **Outbound / SSRF**: `createSafeFetch()` blocks private/loopback/metadata IPs, disallowed protocols, and DNS rebinding.
- **Data**: Parameterized queries across SQL adapters, NoSQL operator blocking in MongoDB, tenant scoping, and audited `unsafeRawSql` escape hatches.
- **Auth**: Constant-time HMAC-SHA256 rotating sessions, RBAC/ABAC policy engine, and denied-access audit events.
- **AI**: Model allowlists, token/cost budget ceilings, PII/secret redaction, approval-gated tools, and RAG prompt-injection filtering.
- **Supply Chain**: `fuse check`, `fuse audit`, and `fuse sbom` (CycloneDX 1.5).
