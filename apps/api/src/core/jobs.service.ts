/**
 * Durable job queue in PostgreSQL (`jobs.queue`): slow or external work that must not run inside a webhook request
 *   and must never be lost when the process restarts.
 *
 * Why it exists: messenger webhooks must be answered in milliseconds (Meta retries for up to 7 days, Telegram re-sends),
 *   but the work behind them (finding orders, calling the messenger, the AI agent) can take seconds and can fail. The
 *   blueprint keeps one modular application without Redis or Kafka, so the queue is a table, claimed with
 *   `FOR UPDATE SKIP LOCKED` so any number of API or worker processes can run it safely.
 * Purpose: modules register a handler per job kind; `enqueue()` adds a job inside the caller's transaction (so a job
 *   exists exactly when its cause committed); `drain()` claims due jobs, runs them, marks them done, or puts them back
 *   with exponential backoff until `max_attempts`, then leaves them `failed` for a person to see. A job whose process
 *   died while running is claimed again once its lock expires. Outside tests a timer drains every few seconds and
 *   right after an enqueue commits; registered sweeps run on their own interval.
 * Must never: run a job twice at the same time, drop a job silently, or store secrets or message text in `last_error`.
 * Dependencies: core/db, @getitall/db, @getitall/env. Consumers: conversations.service (support webhooks, sweeps).
 */
import { Inject, Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import type { RuntimeEnv } from '@getitall/env';
import type { PoolClient } from 'pg';
import { RUNTIME_ENV } from '../tokens';
import { DbService } from './db.service';

export type JobHandler = (payload: Record<string, unknown>) => Promise<void>;
export interface Sweep { name: string; everyMs: number; run: () => Promise<void>; lastRun?: number }

@Injectable()
export class JobsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('jobs');
  private readonly handlers = new Map<string, JobHandler>();
  private readonly sweeps: Sweep[] = [];
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;

  constructor(private readonly db: DbService, @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv) {}

  onModuleInit(): void {
    if (!this.db.configured || this.env.environment === 'test') return;
    this.timer = setInterval(() => { this.tick(); }, 5_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void { if (this.timer) clearInterval(this.timer); }

  register(kind: string, handler: JobHandler): void {
    if (this.handlers.has(kind)) throw new Error(`job handler ${kind} registered twice`);
    this.handlers.set(kind, handler);
  }

  everyMs(name: string, everyMs: number, run: () => Promise<void>): void { this.sweeps.push({ name, everyMs, run }); }

  async enqueue(client: PoolClient, kind: string, payload: Record<string, unknown>, options: { runAfter?: Date; maxAttempts?: number } = {}): Promise<string> {
    const id = uuidv7();
    await client.query(`insert into jobs.queue (id, kind, payload, run_after, max_attempts) values ($1, $2, $3, coalesce($4, now()), $5)`,
      [id, kind, payload, options.runAfter ?? null, options.maxAttempts ?? 8]);
    return id;
  }

  /** Runs soon after the caller's transaction commits (not in tests, which call drain() themselves). */
  kick(): void {
    if (this.env.environment === 'test' || !this.db.configured) return;
    setTimeout(() => this.tick(), 50).unref();
  }

  private tick(): void {
    void this.drain().catch((error) => this.logger.warn(`job run failed: ${(error as Error).message}`));
    const now = Date.now();
    for (const sweep of this.sweeps) {
      if (sweep.lastRun && now - sweep.lastRun < sweep.everyMs) continue;
      sweep.lastRun = now;
      void sweep.run().catch((error) => this.logger.warn(`sweep ${sweep.name} failed: ${(error as Error).message}`));
    }
  }

  /** Claims and runs due jobs until none are left (or `max`); returns how many ran. One drain at a time per process. */
  async drain(max = 500): Promise<number> {
    if (this.running) return this.running;
    this.running = this.drainLoop(max).finally(() => { this.running = null; });
    return this.running;
  }

  private async drainLoop(max: number): Promise<number> {
    let done = 0;
    while (done < max) {
      const { rows } = await this.db.pool.query(
        `update jobs.queue set status = 'running', attempts = attempts + 1, locked_until = now() + interval '2 minutes', updated_at = now()
          where id in (select id from jobs.queue
                        where (status = 'queued' and run_after <= now()) or (status = 'running' and locked_until < now())
                        order by run_after, id limit 10 for update skip locked)
          returning id, kind, payload, attempts, max_attempts as "maxAttempts"`,
      );
      if (!rows.length) break;
      for (const job of rows) {
        const handler = this.handlers.get(job.kind);
        try {
          if (!handler) throw new Error(`no handler for job kind ${job.kind}`);
          await handler(job.payload);
          await this.db.pool.query(`update jobs.queue set status = 'done', locked_until = null, last_error = null, updated_at = now() where id = $1`, [job.id]);
        } catch (error) {
          const message = String((error as Error)?.message ?? error).slice(0, 300);
          const failed = job.attempts >= job.maxAttempts;
          const delaySeconds = Math.min(3600, 5 * 2 ** (job.attempts - 1));
          await this.db.pool.query(
            `update jobs.queue set status = $2, locked_until = null, last_error = $3, run_after = now() + make_interval(secs => $4), updated_at = now() where id = $1`,
            [job.id, failed ? 'failed' : 'queued', message, delaySeconds],
          );
          this.logger.warn(`job ${job.kind} ${job.id} attempt ${job.attempts} failed${failed ? ' for good' : ''}: ${message}`);
        }
        done += 1;
      }
    }
    return done;
  }
}
