#!/usr/bin/env node
/**
 * Lint for the new platform: the repository rules a compiler cannot see (AGENTS.md section 4).
 *
 * Why it exists: several AI agents write this code; each source file must say why it exists and what it must never
 *   do, so the next agent does not break an unwritten rule.
 * Purpose: every TypeScript file under apps/*\/src and packages/*\/src starts with a /** header containing
 *   "Must never:"; no file uses floating-point money helpers (toFixed, parseFloat) in source code.
 * Must never: change a file or reach the network.
 * Dependencies: Node.js standard library. Consumers: npm run lint, CI.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const problems = [];

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(path);
  }
  return out;
}

for (const group of ['apps', 'packages']) {
  for (const unit of readdirSync(join(ROOT, group))) {
    let sources = [];
    try { sources = files(join(ROOT, group, unit, 'src')); } catch { continue; }
    for (const path of sources) {
      const text = readFileSync(path, 'utf8');
      const file = relative(ROOT, path);
      const end = text.indexOf('*/');
      if (!text.startsWith('/**') || end === -1 || !text.slice(0, end).includes('Must never:')) {
        problems.push(`${file}: must start with a /** header that includes "Must never:"`);
      }
      if (!file.endsWith('.spec.ts') && /\b(parseFloat|toFixed)\s*\(/.test(text)) {
        problems.push(`${file}: no floating-point money helpers (parseFloat, toFixed); money is integer paise`);
      }
    }
  }
}

if (problems.length) { for (const p of problems) console.log(p); process.exit(1); }
console.log('lint OK');
