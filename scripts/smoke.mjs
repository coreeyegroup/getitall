#!/usr/bin/env node
/**
 * End-to-end smoke test of the built platform, the way systemd runs it.
 *
 * Why it exists: unit tests run the API inside the test process; a deploy runs the compiled files as separate
 *   processes. This starts both exactly as the systemd units do and checks they serve and stop cleanly.
 * Purpose: start dist/main.js of the API on a free port and the worker, wait for /health with the expected version,
 *   check the built console is served at /console with its CSP, send SIGTERM to both and require exit code 0. The
 *   browser test of the console screens is scripts/browser.mjs.
 * Must never: use a real database or a fixed port that may be in use.
 * Dependencies: Node.js standard library, built dist/ folders. Consumers: npm run test:e2e, CI.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';

const ROOT = new URL('..', import.meta.url).pathname;
const version = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();
const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const env = { ...process.env, GETITALL_ENV: 'test', PORT: String(port), WORKER_INTERVAL_MS: '1000', DATABASE_URL: '', GETITALL_REVISION: 'smoke' };

function start(file) {
  const child = spawn(process.execPath, [file], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return { child, exited, output: () => output };
}

function fail(message, ...procs) {
  console.error('✗ ' + message);
  for (const p of procs) { console.error(p.output()); p.child.kill('SIGKILL'); }
  process.exit(1);
}

const api = start('apps/api/dist/main.js');
const worker = start('apps/worker/dist/main.js');
let body;
for (let i = 0; i < 50 && !body; i++) {
  await new Promise((r) => setTimeout(r, 200));
  body = await fetch(`http://127.0.0.1:${port}/health`).then((r) => (r.ok ? r.json() : undefined), () => undefined);
}
if (!body) fail('API did not answer /health within 10 s', api, worker);
if (body.version !== version || body.revision !== 'smoke' || body.status !== 'ok') fail('unexpected /health: ' + JSON.stringify(body), api, worker);
const page = await fetch(`http://127.0.0.1:${port}/console/login/`).catch(() => undefined);
if (page?.status !== 200 || !page.headers.get('content-security-policy')?.includes("frame-ancestors 'none'")) fail('the API does not serve the built console at /console/', api, worker);
await new Promise((r) => setTimeout(r, 300));
if (!worker.output().includes('worker ready')) fail('worker did not start', api, worker);

api.child.kill('SIGTERM');
worker.child.kill('SIGTERM');
const [a, w] = await Promise.all([api.exited, worker.exited]);
// Nest closes the app, then re-raises SIGTERM: systemd counts both exit 0 and death by SIGTERM as a clean stop.
const clean = (r) => r.code === 0 || r.signal === 'SIGTERM';
if (!clean(a)) fail(`API exit ${JSON.stringify(a)} after SIGTERM`, api);
if (!clean(w)) fail(`worker exit ${JSON.stringify(w)} after SIGTERM`, worker);
console.log(`smoke OK: API ${version} served /health and the console on port ${port}; API and worker stopped cleanly`);
