import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

const PACKAGE_MAP = new Map([
  ['aifusion', path.join(repoRoot, 'packages', 'aifusion', 'src', 'index.js')],
  ['@aifusion/kernel', path.join(repoRoot, 'packages', 'kernel', 'src', 'index.js')],
  ['@aifusion/http', path.join(repoRoot, 'packages', 'http', 'src', 'index.js')],
  ['@aifusion/auth', path.join(repoRoot, 'packages', 'auth', 'src', 'index.js')],
  ['@aifusion/crypto', path.join(repoRoot, 'packages', 'crypto', 'src', 'index.js')],
  ['@aifusion/data', path.join(repoRoot, 'packages', 'data', 'src', 'index.js')],
  ['@aifusion/ai', path.join(repoRoot, 'packages', 'ai', 'src', 'index.js')],
  ['@aifusion/ui', path.join(repoRoot, 'packages', 'ui', 'src', 'index.js')],
  ['@aifusion/jobs', path.join(repoRoot, 'packages', 'jobs', 'src', 'index.js')],
  ['@aifusion/realtime', path.join(repoRoot, 'packages', 'realtime', 'src', 'index.js')],
  ['@aifusion/events', path.join(repoRoot, 'packages', 'events', 'src', 'index.js')],
  ['@aifusion/cache', path.join(repoRoot, 'packages', 'cache', 'src', 'index.js')],
  ['@aifusion/storage', path.join(repoRoot, 'packages', 'storage', 'src', 'index.js')],
  ['@aifusion/mailer', path.join(repoRoot, 'packages', 'mailer', 'src', 'index.js')],
  ['@aifusion/search', path.join(repoRoot, 'packages', 'search', 'src', 'index.js')],
  ['@aifusion/i18n', path.join(repoRoot, 'packages', 'i18n', 'src', 'index.js')],
  ['@aifusion/billing', path.join(repoRoot, 'packages', 'billing', 'src', 'index.js')],
  ['@aifusion/testing', path.join(repoRoot, 'packages', 'testing', 'src', 'index.js')],
  ['@aifusion/observability', path.join(repoRoot, 'packages', 'observability', 'src', 'index.js')],
  ['@aifusion/adapter-postgres', path.join(repoRoot, 'adapters', 'postgres', 'src', 'index.js')],
  ['@aifusion/adapter-mysql', path.join(repoRoot, 'adapters', 'mysql', 'src', 'index.js')],
  ['@aifusion/adapter-mongodb', path.join(repoRoot, 'adapters', 'mongodb', 'src', 'index.js')],
  ['@aifusion/adapter-firebase', path.join(repoRoot, 'adapters', 'firebase', 'src', 'index.js')],
  ['@aifusion/adapter-chromadb', path.join(repoRoot, 'adapters', 'chromadb', 'src', 'index.js')]
]);

/**
 * Custom ESM resolve hook so `fuse server.js` works from ANY folder on the machine
 * even without a local node_modules/ directory.
 */
export async function resolve(specifier, context, nextResolve) {
  if (PACKAGE_MAP.has(specifier)) {
    const target = PACKAGE_MAP.get(specifier);
    if (fs.existsSync(target)) {
      return {
        url: pathToFileURL(target).href,
        shortCircuit: true
      };
    }
  }
  return nextResolve(specifier, context);
}
