#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildFrontend, startDevServer } from '@aifusion/ui';
import { runSecurityCheck } from '../src/index.js';
import { generateSBOM } from '../src/sbom.js';
import { scaffoldApp } from '../../create-aifusion-app/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registerLoaderUrl = pathToFileURL(path.resolve(__dirname, '..', 'src', 'register-loader.js')).href;

const [, , firstArg, ...restArgs] = process.argv;

function parseFlag(args, flagName, fallback) {
  const idx = args.indexOf(flagName);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  return fallback;
}

function printHelp() {
  console.log(`aifusion.js (fuse) v2.0.0 — Build secure. Fuse intelligence.

Usage:
  fuse <file.js> [args...]   Run a backend JS file directly (like "node server.js")
  fuse watch <file.js>       Run a backend JS file with auto-reload on file save
  fuse run [--port 3000]     Start local frontend dev server with live reload
  fuse run build             Build frontend into dist/ with hashed assets & manifest.json
  fuse build                 Alias for "fuse run build"
  fuse init [backend|web]    Quickly initialize server.js or index.html in current folder
  fuse create <dir>          Scaffold a full aifusion.js project
  fuse check [dir]           Run security static checks and lockfile verification
  fuse audit [dir]           Run security check + npm dependency audit
  fuse sbom [--out sbom.json] Generate CycloneDX 1.5 Software Bill of Materials
  fuse test                  Run tests
  fuse --version             Show version
`);
}

function isRunnableJsFile(arg) {
  if (!arg) return false;
  if (/\.(m?js|cjs)$/i.test(arg)) return true;
  const candidate = path.resolve(arg);
  return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
}

async function main() {
  if (!firstArg || firstArg === '--help' || firstArg === '-h' || firstArg === 'help') {
    printHelp();
    process.exit(0);
  }

  if (firstArg === '--version' || firstArg === '-v') {
    console.log('aifusion.js (fuse) v2.0.0');
    process.exit(0);
  }

  // 1. Direct backend runner: `fuse server.js` (just like `node server.js`)
  if (isRunnableJsFile(firstArg)) {
    const entryPath = path.resolve(firstArg);
    if (!fs.existsSync(entryPath)) {
      console.error(`fuse: cannot find file "${firstArg}"`);
      process.exit(1);
    }
    const res = spawnSync(
      process.execPath,
      ['--import', registerLoaderUrl, entryPath, ...restArgs],
      { stdio: 'inherit', env: process.env }
    );
    process.exit(res.status ?? 0);
  }

  // 2. Frontend dev & build: `fuse run` and `fuse run build` (or `fuse build`)
  if (firstArg === 'build' || (firstArg === 'run' && restArgs[0] === 'build')) {
    const subArgs = firstArg === 'run' ? restArgs.slice(1) : restArgs;
    const targetDir = subArgs.find((a) => !a.startsWith('-')) || process.cwd();
    const outDir = parseFlag(subArgs, '--out', path.join(path.resolve(targetDir), 'dist'));

    const result = buildFrontend({ rootDir: targetDir, outDir });
    console.log(`fuse build complete in ${result.durationMs}ms`);
    console.log(`  Output:  ${result.outDir}`);
    console.log(`  HTML:    ${result.htmlCount} file(s)`);
    console.log(`  Assets:  ${result.assetCount} hashed file(s)`);
    console.log(`  Manifest: ${path.join(result.outDir, 'manifest.json')}`);
    process.exit(0);
  }

  if (firstArg === 'run') {
    const targetDir = restArgs.find((a) => !a.startsWith('-') && !restArgs[restArgs.indexOf(a) - 1]?.startsWith('--')) || process.cwd();
    const port = Number(parseFlag(restArgs, '--port', process.env.PORT || '3000'));
    const host = parseFlag(restArgs, '--host', process.env.HOST || '127.0.0.1');

    const dev = startDevServer({ rootDir: targetDir, port, host });
    const info = await dev.listen();
    console.log(`fuse dev server running at ${info.url}`);
    console.log(`  Root: ${path.resolve(targetDir)}`);
    console.log('  Live reload & CSP security headers enabled. Press Ctrl+C to stop.');

    const shutdown = async () => {
      await dev.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  // 3. Framework developer workflow commands
  switch (firstArg) {
    case 'watch': {
      const target = restArgs[0];
      if (!target) {
        console.error('Usage: fuse watch <server.js>');
        process.exit(1);
      }
      const entryPath = path.resolve(target);
      if (!fs.existsSync(entryPath)) {
        console.error(`fuse: cannot find file "${target}"`);
        process.exit(1);
      }
      const res = spawnSync(
        process.execPath,
        ['--watch', '--import', registerLoaderUrl, entryPath, ...restArgs.slice(1)],
        { stdio: 'inherit', env: process.env }
      );
      process.exit(res.status ?? 0);
      break;
    }

    case 'init': {
      const mode = restArgs[0] || 'backend';
      if (mode === 'web' || mode === 'frontend') {
        const htmlPath = path.resolve('index.html');
        if (!fs.existsSync(htmlPath)) {
          fs.writeFileSync(
            htmlPath,
            `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <title>aifusion.js App</title>\n</head>\n<body>\n  <h1>Hello from aifusion.js</h1>\n</body>\n</html>\n`
          );
          console.log('Created index.html — run "fuse run" to start dev server or "fuse run build" to build.');
        } else {
          console.log('index.html already exists.');
        }
      } else {
        const srvPath = path.resolve('server.js');
        if (!fs.existsSync(srvPath)) {
          fs.writeFileSync(
            srvPath,
            `import aifusion from 'aifusion';\n\nconst app = aifusion();\n\napp.get('/', (req, res) => {\n  res.json({ message: 'Hello from aifusion.js!', traceId: req.traceId });\n});\n\napp.listen(3000, () => {\n  console.log('Server running on http://127.0.0.1:3000');\n});\n`
          );
          console.log('Created server.js — run "fuse server.js" or "fuse watch server.js".');
        } else {
          console.log('server.js already exists.');
        }
      }
      break;
    }

    case 'create': {
      const target = restArgs[0];
      if (!target) {
        console.error('Usage: fuse create <project-directory>');
        process.exit(1);
      }
      const { dir, name } = scaffoldApp(target);
      console.log(`Created aifusion.js app "${name}" at ${dir}`);
      console.log(`Run it with:\n  cd ${target}\n  fuse index.js`);
      break;
    }

    case 'check': {
      const targetDir = restArgs[0] || process.cwd();
      const report = runSecurityCheck(targetDir);
      console.log(`fuse check: scanned ${report.scannedFiles} JS files`);
      console.log(`Lockfile present: ${report.hasLockfile ? 'yes' : 'NO'}`);
      if (report.findings.length > 0) {
        console.error('Security findings:');
        for (const f of report.findings) {
          console.error(`  [${f.rule}] ${f.file}:${f.line} — ${f.message}`);
        }
      } else {
        console.log('Security findings: 0');
      }
      process.exit(report.passed ? 0 : 1);
      break;
    }

    case 'audit': {
      const targetDir = restArgs[0] || process.cwd();
      const report = runSecurityCheck(targetDir);
      console.log(`fuse audit: scanned ${report.scannedFiles} JS files, findings=${report.findings.length}`);
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const res = spawnSync(npmCmd, ['audit', '--audit-level=high'], { cwd: targetDir, stdio: 'inherit' });
      process.exit(report.passed && (res.status ?? 0) === 0 ? 0 : 1);
      break;
    }

    case 'sbom': {
      const outPath = parseFlag(restArgs, '--out', path.resolve('sbom.json'));
      const sbom = generateSBOM(process.cwd(), outPath);
      console.log(`fuse sbom: generated CycloneDX 1.5 SBOM with ${sbom.components.length} components -> ${outPath}`);
      break;
    }

    case 'test': {
      const res = spawnSync(process.execPath, ['--test', ...restArgs], { stdio: 'inherit' });
      process.exit(res.status ?? 0);
      break;
    }

    default:
      console.error(`Unknown command or file: "${firstArg}"\n`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(`fuse error: ${err.message}`);
  process.exit(1);
});
