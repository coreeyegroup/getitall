#!/usr/bin/env node
/**
 * Release check: the rules that let several AI agents and people change one repository safely (AGENTS.md).
 *
 * Why it exists: in COREI-OS-MINI two agents released the same version twice and some releases left no decision,
 * gap or changelog record. This check turns the collaboration rules into a CI failure, so a pull request cannot
 * merge without them.
 * Purpose: report every broken rule:
 *   1. VERSION is MAJOR.MINOR.PATCH and every package.json of the new platform (root, apps/, packages/, modules/;
 *      not node_modules, not the 0.16 build's mobile/ sandbox) has the same version;
 *   2. with --base: VERSION is strictly above the base branch's VERSION;
 *   3. CHANGELOG.md has "## [x.y.z] · YYYY-MM-DD · Agent: <name>" for VERSION, and it is the newest entry;
 *   4. migrations (db/migrations/NNN_words.sql) have unique numbers; with --base, new ones are numbered above every
 *      migration on the base branch and files already on the base branch are unchanged;
 *   5. decision IDs (DEC-n) and work-item IDs (MW-n) are each defined once.
 * Must never: change a file, reach the network, or pass when a rule is broken.
 * Usage: node scripts/release-check.mjs [--base <git ref, e.g. origin/main>]. Exit 1 with one line per problem.
 * Dependencies: Node.js standard library and git (only with --base). Consumers: CI, agents before a pull request.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const MIGRATION_RE = /^(\d{3})_[a-z0-9_]+\.sql$/;
const MIGRATIONS = 'db/migrations';

const key = (v) => v.split('.').map(Number);
const above = (a, b) => { const x = key(a), y = key(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const read = (p) => (existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), 'utf8') : null);
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

const PLATFORM_DIRS = ['apps', 'packages', 'modules', 'adapters'];

function packageFiles(dir = ROOT, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    if (dir === ROOT && entry.isDirectory() && !PLATFORM_DIRS.includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) packageFiles(path, out);
    else if (entry.name === 'package.json') out.push(relative(ROOT, path));
  }
  return out;
}

function definedIds(text, prefix) {
  // An ID is "defined" where it starts a table row or a heading, e.g. "| DEC-12 |" or "## DEC-12".
  const re = new RegExp(`^(?:\\|\\s*|#+\\s*)(${prefix}-\\d+)\\b`, 'gm');
  return [...text.matchAll(re)].map((m) => m[1]);
}

const problems = [];
const version = (read('VERSION') ?? '').trim();
if (!VERSION_RE.test(version)) problems.push(`VERSION ${JSON.stringify(version)} is not MAJOR.MINOR.PATCH`);

for (const file of packageFiles()) {
  const v = JSON.parse(read(file)).version;
  if (v !== undefined && v !== version) problems.push(`${file} version ${v} differs from VERSION ${version}`);
}

const changelog = read('CHANGELOG.md') ?? '';
const headings = [...changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\] · (\d{4}-\d{2}-\d{2}) · Agent: (\S.*)$/gm)];
if (!headings.some((h) => h[1] === version)) problems.push(`CHANGELOG.md has no "## [${version}] · YYYY-MM-DD · Agent: <name>" entry`);
else if (headings[0][1] !== version) problems.push(`CHANGELOG.md newest entry is ${headings[0][1]}, not ${version}`);

for (const [file, prefix] of [['docs/DECISIONS.md', 'DEC'], ['docs/GAP_REGISTER.md', 'MW']]) {
  const ids = definedIds(read(file) ?? '', prefix);
  const seen = new Set();
  for (const id of ids) { if (seen.has(id)) problems.push(`${file} defines ${id} more than once`); seen.add(id); }
}

const migrations = existsSync(join(ROOT, MIGRATIONS)) ? readdirSync(join(ROOT, MIGRATIONS)).filter((f) => f.endsWith('.sql')) : [];
const numbers = new Map();
for (const file of migrations) {
  const m = MIGRATION_RE.exec(file);
  if (!m) { problems.push(`${MIGRATIONS}/${file} is not named NNN_words.sql`); continue; }
  if (numbers.has(m[1])) problems.push(`migration number ${m[1]} is used by ${numbers.get(m[1])} and ${file}`);
  numbers.set(m[1], file);
}

const baseIndex = process.argv.indexOf('--base');
if (baseIndex !== -1) {
  const base = process.argv[baseIndex + 1];
  if (!base) problems.push('--base needs a git ref');
  else {
    const baseVersion = git('show', `${base}:VERSION`).trim();
    if (VERSION_RE.test(version) && !above(version, baseVersion)) problems.push(`VERSION ${version} is not above ${base} VERSION ${baseVersion}; merge ${base} and take the next number`);
    let baseFiles = [];
    try { baseFiles = git('ls-tree', '--name-only', `${base}:${MIGRATIONS}`).split('\n').filter((f) => f.endsWith('.sql')); } catch { baseFiles = []; }
    const baseMax = Math.max(0, ...baseFiles.map((f) => Number(f.slice(0, 3))).filter(Number.isFinite));
    for (const file of migrations) {
      if (baseFiles.includes(file)) {
        const changed = git('diff', '--name-only', base, '--', `${MIGRATIONS}/${file}`).trim();
        if (changed) problems.push(`${MIGRATIONS}/${file} is on ${base} and must not change`);
      } else if (MIGRATION_RE.test(file) && Number(file.slice(0, 3)) <= baseMax) {
        problems.push(`new migration ${file} must be numbered above ${String(baseMax).padStart(3, '0')} (highest on ${base})`);
      }
    }
    for (const file of baseFiles) if (!migrations.includes(file)) problems.push(`${MIGRATIONS}/${file} is on ${base} and must not be removed`);
  }
}

if (problems.length) { for (const p of problems) console.log(p); process.exit(1); }
console.log('OK');
