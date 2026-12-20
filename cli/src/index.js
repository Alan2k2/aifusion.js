import fs from 'node:fs';
import path from 'node:path';

const SECURITY_RULES = [
  {
    id: 'NO_DYNAMIC_EVAL',
    pattern: /\beval\s*\(/,
    message: 'Dynamic eval() is prohibited under aifusion.js security policy.'
  },
  {
    id: 'NO_NEW_FUNCTION',
    pattern: /\bnew\s+Function\s*\(/,
    message: 'Dynamic new Function() constructor is prohibited under aifusion.js security policy.'
  },
  {
    id: 'NO_HARDCODED_OPENAI_KEY',
    pattern: /['"`]sk-[A-Za-z0-9]{20,}['"`]/,
    message: 'Potential hardcoded API key detected.'
  }
];

const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

function walkJsFiles(rootDir, out = []) {
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(fullPath, out);
    } else if (entry.isFile() && /\.(mjs|cjs|js)$/.test(entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
}

/**
 * Runs static security and supply-chain checks across a workspace or app.
 */
export function runSecurityCheck(rootDir = process.cwd()) {
  const absRoot = path.resolve(rootDir);
  const files = walkJsFiles(absRoot);
  const findings = [];

  for (const file of files) {
    // Skip the rule definitions file itself
    if (file.endsWith(path.join('cli', 'src', 'index.js'))) continue;
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);

    lines.forEach((line, idx) => {
      for (const rule of SECURITY_RULES) {
        if (rule.pattern.test(line)) {
          findings.push({
            rule: rule.id,
            file: path.relative(absRoot, file),
            line: idx + 1,
            message: rule.message
          });
        }
      }
    });
  }

  const hasLockfile =
    fs.existsSync(path.join(absRoot, 'package-lock.json')) ||
    fs.existsSync(path.join(absRoot, 'pnpm-lock.yaml'));

  return {
    scannedFiles: files.length,
    hasLockfile,
    findings,
    passed: findings.length === 0 && hasLockfile
  };
}
