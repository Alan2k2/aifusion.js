# `@aifusion/cli` (`fuse`)

The official CLI & independent runtime launcher for **aifusion.js**.

## Global Setup (Local Development)

```bash
cd cli
npm link
```

## Commands

```bash
fuse server.js          # Run any backend JS file directly
fuse watch server.js    # Run backend with auto-reload
fuse run                # Start frontend dev server with live reload & CSP nonces
fuse run build          # Build frontend into dist/ with hashed assets & manifest.json
fuse init               # Create a minimal server.js in current folder
fuse init web           # Create a minimal index.html in current folder
fuse create my-app      # Scaffold a full project
fuse check              # Static security scan & lockfile check
fuse audit              # Security scan + npm dependency audit
fuse test               # Run Node test runner
```
