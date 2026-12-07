/**
 * GETITALL API entry point.
 *
 * Why it exists: one process serves the versioned API (/api/v1) for every front end (shop, partner workspace,
 *   field app, console) plus the operational /health check.
 * Purpose: validate settings, build the Nest application with JSON logs and baseline security headers, listen on
 *   HOST:PORT (127.0.0.1:18990 by default, behind Caddy), and shut down cleanly on SIGTERM from systemd.
 * Must never: listen on a public interface by default, start with invalid settings, or log secrets.
 * Dependencies: @nestjs/core, @getitall/env, app.module. Consumers: infra/systemd/getitall-api.service, tests.
 */
import 'reflect-metadata';
import { ConsoleLogger, INestApplication, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { loadEnv, loadRelease, type ReleaseInfo, type RuntimeEnv } from '@getitall/env';
import { AppModule } from './app.module';

const LOG_LEVELS = { debug: ['debug', 'log', 'warn', 'error', 'fatal'], info: ['log', 'warn', 'error', 'fatal'], warn: ['warn', 'error', 'fatal'], error: ['error', 'fatal'] } as const;

export async function createApp(env: RuntimeEnv, release: ReleaseInfo): Promise<INestApplication> {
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
