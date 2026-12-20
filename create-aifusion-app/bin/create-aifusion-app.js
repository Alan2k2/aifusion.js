#!/usr/bin/env node
import { scaffoldApp } from '../src/index.js';

const target = process.argv[2];
if (!target) {
  console.error('Usage: create-aifusion-app <project-directory>');
  process.exit(1);
}

const { dir, name } = scaffoldApp(target);
console.log(`Created aifusion.js app "${name}" at ${dir}`);
console.log('Next steps:');
console.log(`  cd ${target}`);
console.log('  npm install');
console.log('  npm run dev');
