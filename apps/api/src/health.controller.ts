/**
 * GET /health · Proves which release is live and whether its database is reachable.
 *
 * Why it exists: scripts/deploy.sh only keeps a new release if /health reports that exact revision, and rolls back
 *   otherwise; monitoring uses the same answer.
 * Purpose: answer 200 with project, version, revision, environment and checks when healthy; 503 when a required
 *   dependency is down.
 * Must never: reveal settings, hostnames, user data or error details beyond a short status word.
 * Dependencies: @getitall/db (ping). Consumers: scripts/deploy.sh, scripts/rollback.sh, monitoring, tests.
 */
import { Controller, Get, Header, HttpCode, Inject, Res } from '@nestjs/common';
import type { ReleaseInfo, RuntimeEnv } from '@getitall/env';
import { ping } from '@getitall/db';
import type { Pool } from 'pg';
import type { Response } from 'express';
import { DB_POOL, RELEASE, RUNTIME_ENV } from './tokens';
import { Public } from './core/actor';

type CheckState = 'ok' | 'error' | 'not_configured';

@Controller()
export class HealthController {
  constructor(
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
    @Inject(RELEASE) private readonly release: ReleaseInfo,
    @Inject(DB_POOL) private readonly pool: Pool | null,
  ) {}

  @Public()
  @Get('health')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async health(@Res({ passthrough: true }) response: Response) {
    let database: CheckState = 'not_configured';
    if (this.pool) {
      database = await Promise.race([
        ping(this.pool).then((): CheckState => 'ok'),
        new Promise<CheckState>((resolve) => setTimeout(() => resolve('error'), 2000).unref()),
      ]).catch((): CheckState => 'error');
    }
    const healthy = database !== 'error' || !this.env.databaseRequired;
    if (!healthy) response.status(503);
    return {
      ...this.release,
      environment: this.env.environment,
      status: healthy ? (database === 'error' ? 'degraded' : 'ok') : 'unavailable',
      checks: { database },
    };
  }
}
