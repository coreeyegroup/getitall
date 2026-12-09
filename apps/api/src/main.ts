/**
 * GETITALL API entry point.
 *
 * Why it exists: one process serves the versioned API (/api/v1) for every front end (shop, partner workspace,
 *   field app, console) plus the operational /health check.
 * Purpose: validate settings, build the Nest application with JSON logs and baseline security headers, serve the
 *   console's static files at /console (same origin, strict Content-Security-Policy), listen on HOST:PORT
 *   (127.0.0.1:18990 by default, behind Caddy), and shut down cleanly on SIGTERM from systemd.
 * Must never: listen on a public interface by default, start with invalid settings, log secrets, or serve the
 *   console without its Content-Security-Policy.
 * Dependencies: @nestjs/core, express, @getitall/env, app.module. Consumers: infra/systemd/getitall-api.service, tests.
 */
import 'reflect-metadata';
import { ConsoleLogger, INestApplication, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express, { type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv, loadRelease, releaseRoot, type ReleaseInfo, type RuntimeEnv } from '@getitall/env';
import { AppModule } from './app.module';

const LOG_LEVELS = { debug: ['debug', 'log', 'warn', 'error', 'fatal'], info: ['log', 'warn', 'error', 'fatal'], warn: ['warn', 'error', 'fatal'], error: ['error', 'fatal'] } as const;

// The console is a static export: Next.js inlines small bootstrap scripts, so scripts allow 'unsafe-inline' but
// nothing from another origin; the session cookie is HttpOnly, so an injected script still cannot read it.
export const CONSOLE_CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
  "font-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
].join('; ');

export interface AppOptions {
  /** Folder with the built console (apps/console/out). Undefined: the release's own; null: no console. */
  readonly consoleDir?: string | null;
}

function serveConsole(app: INestApplication, dir: string): void {
  const http = app.getHttpAdapter().getInstance();
  http.get('/', (_request: Request, response: Response) => response.redirect(302, '/console/'));
  app.use('/console', (request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Content-Security-Policy', CONSOLE_CSP);
    response.setHeader('Cache-Control', request.path.startsWith('/_next/static/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    next();
  });
  app.use('/console', express.static(dir, { index: 'index.html', redirect: true, dotfiles: 'ignore' }));
  app.use('/console', (_request: Request, response: Response) => response.status(404).sendFile(join(dir, '404.html')));
}

export async function createApp(env: RuntimeEnv, release: ReleaseInfo, options: AppOptions = {}): Promise<INestApplication> {
  const logger = new ConsoleLogger('getitall-api', { json: env.environment !== 'development', logLevels: [...LOG_LEVELS[env.logLevel]] });
  const app = await NestFactory.create(AppModule.forRoot(env, release), { logger });
  const http = app.getHttpAdapter().getInstance();
  http.disable('x-powered-by');
  http.set('trust proxy', 'loopback');
  app.use((request: Request, response: Response, next: NextFunction) => {
    const incoming = request.header('x-request-id');
    response.setHeader('X-Request-Id', incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID());
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  // Bulk imports carry a whole CSV file in the body; every other route keeps the default limit (100 kB).
  // (Wrapped, so Nest still adds its own JSON parser for every other route: it skips that when it sees a "jsonParser".)
  const importParser = express.json({ limit: '9mb' });
  app.use('/api/v1/imports', (request: Request, response: Response, next: NextFunction) => importParser(request, response, next));
  // Gateway webhooks are verified against the exact bytes received: this route is read raw, never parsed as JSON.
  const webhookParser = express.raw({ type: () => true, limit: '1mb' });
  app.use('/api/v1/payments/webhooks', (request: Request, response: Response, next: NextFunction) => webhookParser(request, response, next));
  // Messenger webhooks (WhatsApp, Telegram) likewise: the signature is checked on the raw bytes (WhatsApp sends up to 3 MB).
  const messengerParser = express.raw({ type: () => true, limit: '3mb' });
  app.use('/api/v1/conversations/webhooks', (request: Request, response: Response, next: NextFunction) => (request.method === 'POST' ? messengerParser(request, response, next) : next()));
  const consoleDir = options.consoleDir === undefined ? join(releaseRoot(), 'apps', 'console', 'out') : options.consoleDir;
  if (consoleDir && existsSync(join(consoleDir, 'index.html'))) serveConsole(app, consoleDir);
  app.setGlobalPrefix('api/v1', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
  app.enableShutdownHooks();
  return app;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const release = loadRelease();
  const app = await createApp(env, release);
  await app.listen(env.port, env.host);
  console.log(JSON.stringify({ level: 'log', message: 'api ready', ...release, environment: env.environment, listen: `${env.host}:${env.port}` }));
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}
