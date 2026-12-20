#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { runSecurityCheck } from '../src/index.js';
import { scaffoldApp } from '../../create-aifusion-app/src/index.js';

const [, , command, ...args] = process.argv;

function printHelp() {
  console.log(`aifusion.js CLI — Build secure. Fuse intelligence.

Usage:
  aifusion create <dir>      Scaffold a new secure aifusion.js application
  aifusion dev [entry]       Start application with diagnostics
  aifusion check [dir]       Run security static checks and lockfile verification
  aifusion audit [dir]       Run security check + npm dependency audit
  aifusion test              Run framework/app test suite
`);
}

switch (command) {
  case 'create': {
    const target = args[0];
    if (!target) {
      console.error('Error: Please provide a target directory. Example: aifusion create my-app');
      process.exit(1);
    }
    const { dir, name } = scaffoldApp(target);
    console.log(`Created aifusion.js app "${name}" at ${dir}`);
    break;
  }

  case 'dev': {
    const entry = args[0] || './examples/starter-api/src/server.js';
    const res = spawnSync(process.execPath, [path.resolve(entry)], { stdio: 'inherit' });
    process.exit(res.status ?? 0);
    break;
  }

  case 'check': {
    const targetDir = args[0] || process.cwd();
    const report = runSecurityCheck(targetDir);
    console.log(`aifusion check: scanned ${report.scannedFiles} JS files`);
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
    const targetDir = args[0] || process.cwd();
    const report = runSecurityCheck(targetDir);
    console.log(`aifusion audit: scanned ${report.scannedFiles} JS files, findings=${report.findings.length}`);
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const res = spawnSync(npmCmd, ['audit', '--audit-level=high'], { cwd: targetDir, stdio: 'inherit' });
    process.exit(report.passed && (res.status ?? 0) === 0 ? 0 : 1);
    break;
  }

  case 'test': {
    const res = spawnSync(
      process.execPath,
      ['--test', 'packages/*/test/**/*.test.js', 'adapters/*/test/**/*.test.js', 'examples/*/test/**/*.test.js'],
      { stdio: 'inherit' }
    );
    process.exit(res.status ?? 0);
    break;
  }

  default:
    printHelp();
    process.exit(command ? 1 : 0);
}
