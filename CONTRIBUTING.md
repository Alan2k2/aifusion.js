# Contributing to aifusion.js

Thank you for your interest in contributing to **aifusion.js**!

## Development Setup

```bash
git clone https://github.com/Alan2k2/aifusion.js.git
cd aifusion.js
npm install
npm test
npm run check
```

## Quality Gates

Every pull request must satisfy:
1. **Unit, integration, and contract tests pass** (`npm test`).
2. **Static security & lockfile checks pass** (`npm run check`).
3. **Security fixes** must include a regression test and a `CHANGELOG.md` entry.
4. **Breaking changes** require a short RFC proposal, migration notes, and a deprecation window.
5. **Adapters** must adhere to the capability-based repository contract without leaking database-specific APIs into services.

## Repository Roles

| Role | Ownership |
| :--- | :--- |
| Kernel maintainers | Runtime contracts, lifecycle, DI container, compatibility |
| Security maintainers | Threat model, advisories, secure defaults, audit tooling |
| Adapter maintainers | Database, vector, model provider, and deployment adapters |
| DX & Docs maintainers | `fuse` CLI, starters, examples, documentation |

## License

By contributing to aifusion.js, you agree that your contributions will be licensed under the **Apache License 2.0** (see [LICENSE](./LICENSE)).
