/**
 * Database access for API services.
 *
 * Why it exists: every business module needs the one shared pool, and every write must run in a transaction together
 *   with its audit row; the Phase 0 hello-world release must still start without a database.
 * Purpose: expose the pool and a transaction helper; answer 503 with a clear message when no database is configured.
 * Must never: create its own pool or swallow a database error.
 * Dependencies: @getitall/db, tokens. Consumers: every service.
 */
import { Inject, Injectable } from '@nestjs/common';
import { transaction } from '@getitall/db';
import type { Pool, PoolClient } from 'pg';
import { DB_POOL } from '../tokens';
import { unavailable } from './errors';

export type Db = Pool | PoolClient;

@Injectable()
export class DbService {
  constructor(@Inject(DB_POOL) private readonly maybePool: Pool | null) {}

  get pool(): Pool {
    if (!this.maybePool) throw unavailable('No database is configured on this server yet (DATABASE_URL in platform.env).');
    return this.maybePool;
  }

  get configured(): boolean {
    return this.maybePool !== null;
  }

  tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return transaction(this.pool, fn);
  }
}
