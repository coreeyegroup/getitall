/**
 * Root module of the GETITALL API (NestJS modular monolith).
 *
 * Why it exists: every business module (identity, geography, settings, catalogue, orders, ...) plugs in here, so
 *   the whole platform runs as one process with one deploy, while each module keeps its own boundary.
 * Purpose: provide the validated settings, the release info and (when configured) the PostgreSQL pool to every
 *   module, and close the pool on shutdown.
 * Must never: hold business rules, or create a second database pool per module.
 * Dependencies: @nestjs/common, @getitall/env, @getitall/db. Consumers: main.ts, tests.
 */
import { DynamicModule, Inject, Module, OnApplicationShutdown, Optional } from '@nestjs/common';
import type { ReleaseInfo, RuntimeEnv } from '@getitall/env';
import { createPool } from '@getitall/db';
import type { Pool } from 'pg';
import { HealthController } from './health.controller';
import { DB_POOL, RELEASE, RUNTIME_ENV } from './tokens';

@Module({})
export class AppModule implements OnApplicationShutdown {
  constructor(@Optional() @Inject(DB_POOL) private readonly pool?: Pool | null) {}

  static forRoot(env: RuntimeEnv, release: ReleaseInfo): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [
        { provide: RUNTIME_ENV, useValue: env },
        { provide: RELEASE, useValue: release },
        { provide: DB_POOL, useValue: env.databaseUrl ? createPool(env.databaseUrl, 'getitall-api') : null },
      ],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
  }
}
