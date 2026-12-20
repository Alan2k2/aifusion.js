import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Generates a CycloneDX 1.5 Software Bill of Materials (SBOM) from package-lock.json.
 */
export function generateSBOM(rootDir = process.cwd(), outFile = null) {
  const absRoot = path.resolve(rootDir);
  const lockPath = path.join(absRoot, 'package-lock.json');
  const pkgPath = path.join(absRoot, 'package.json');

  if (!fs.existsSync(lockPath)) {
    throw new Error(`Cannot generate SBOM: package-lock.json not found in ${absRoot}`);
  }

  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : { name: 'app', version: '0.0.0' };

  const components = [];
  const seen = new Set();

  for (const [pkgKey, info] of Object.entries(lock.packages || {})) {
    if (!pkgKey || !info.version) continue;
    const name = info.name || pkgKey.replace(/^.*node_modules\//, '');
    const dedupe = `${name}@${info.version}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    components.push({
      type: 'library',
      name,
      version: info.version,
      purl: `pkg:npm/${name.replace('@', '%40')}@${info.version}`,
      ...(info.integrity ? { hashes: [{ alg: 'SHA-512', content: info.integrity }] } : {}),
      ...(info.license ? { licenses: [{ license: { id: info.license } }] } : {})
    });
  }

  const sbom = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: [{ vendor: 'aifusion.js', name: 'fuse sbom', version: '0.1.0' }],
      component: {
        type: 'application',
        name: pkg.name,
        version: pkg.version
      }
    },
    components
  };

  if (outFile) {
    const absOut = path.resolve(outFile);
    fs.writeFileSync(absOut, `${JSON.stringify(sbom, null, 2)}\n`, 'utf8');
  }

  return sbom;
}
