/**
 * @getitall/env · Reads and validates the runtime settings every GETITALL process needs at start.
 *
 * Why it exists: the API, the worker and the migration tool must agree on the same settings and fail fast, with a
 *   clear message, when one is missing or wrong, instead of starting half-configured.
 * Purpose: turn environment variables into one typed, frozen object, and report the release (version, revision)
 *   the process runs, so /health can prove exactly which release is live.
 * Must never: hold business rules (those are console settings, Phase 1), print secrets, or read files other than
 *   VERSION and REVISION.
 * Dependencies: Node.js standard library. Consumers: apps/api, apps/worker, packages/db.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const ENVIRONMENTS = ['development', 'test', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export interface RuntimeEnv {
  readonly environment: Environment;
  readonly host: string;
  readonly port: number;
  /** Absent means "no database configured yet": allowed for the Phase 0 hello-world release only. */
  readonly databaseUrl?: string;
  readonly databaseRequired: boolean;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  readonly workerIntervalMs: number;
  /** 32-byte key (GETITALL_SECRET_KEY, base64) for encrypting second-factor secrets and peppering one-time codes. */
  readonly secretKey?: Buffer;
  /** Messaging adapter for SMS and WhatsApp: log (journal only, until a provider is connected), webhook, memory (tests). */
  readonly messagingProvider: 'log' | 'webhook' | 'memory';
  readonly messagingWebhookUrl?: string;
  readonly messagingWebhookSecret?: string;
  /** Payment gateways (Phase 3): each is usable only when all its keys are set. Never logged. */
  readonly razorpay?: { readonly keyId: string; readonly keySecret: string; readonly webhookSecret: string };
  readonly cashfree?: { readonly appId: string; readonly secretKey: string; readonly environment: 'sandbox' | 'production' };
  /** WhatsApp Cloud API (Meta direct, 0.29.0): usable only when all four values are set. Never logged. */
  readonly whatsapp?: { readonly accessToken: string; readonly phoneNumberId: string; readonly appSecret: string; readonly verifyToken: string; readonly graphVersion: string };
  /** Telegram Bot API (0.29.0): the BotFather token and the secret Telegram sends back on every webhook. Never logged. */
  readonly telegram?: { readonly botToken: string; readonly webhookSecret: string; readonly botUsername?: string };
  /** AI agent for customer support (0.29.0): off unless a provider and its key are set; the console switch decides use. */
  readonly ai?: { readonly provider: 'anthropic'; readonly apiKey: string };
}

export interface ReleaseInfo {
  readonly project: 'getitall-platform';
  readonly version: string;
  readonly revision: string;
}

export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid settings:\n- ${problems.join('\n- ')}`);
    this.name = 'EnvError';
  }
}

function integer(source: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number, problems: string[]): number {
  const raw = source[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    problems.push(`${name} must be a whole number from ${min} to ${max}`);
    return fallback;
  }
  return value;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): RuntimeEnv {
  const problems: string[] = [];
  const environment = (source.GETITALL_ENV ?? 'development') as Environment;
  if (!ENVIRONMENTS.includes(environment)) problems.push(`GETITALL_ENV must be one of ${ENVIRONMENTS.join(', ')}`);

  const host = source.HOST || '127.0.0.1';
  const port = integer(source, 'PORT', 18990, 1, 65535, problems);
  const workerIntervalMs = integer(source, 'WORKER_INTERVAL_MS', 30000, 1000, 3600000, problems);

  const databaseUrl = source.DATABASE_URL || undefined;
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push('DATABASE_URL must start with postgresql://');
  const requiredRaw = source.DATABASE_REQUIRED ?? (environment === 'production' || environment === 'staging' ? 'auto' : 'false');
  if (!['true', 'false', 'auto'].includes(requiredRaw)) problems.push('DATABASE_REQUIRED must be true, false or auto');
  // "auto": required once a database is configured. Phase 0 may run without one; from Phase 1 set it to true.
  const databaseRequired = requiredRaw === 'true' || (requiredRaw === 'auto' && databaseUrl !== undefined);
  if (databaseRequired && !databaseUrl) problems.push('DATABASE_URL is required when DATABASE_REQUIRED=true');

  const logLevel = (source.LOG_LEVEL ?? 'info') as RuntimeEnv['logLevel'];
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) problems.push('LOG_LEVEL must be debug, info, warn or error');

  let secretKey: Buffer | undefined;
  if (source.GETITALL_SECRET_KEY) {
    secretKey = Buffer.from(source.GETITALL_SECRET_KEY, 'base64');
    if (secretKey.length !== 32) problems.push('GETITALL_SECRET_KEY must be 32 bytes in base64 (openssl rand -base64 32)');
  }

  const messagingProvider = (source.MESSAGING_PROVIDER || 'log') as RuntimeEnv['messagingProvider'];
  if (!['log', 'webhook', 'memory'].includes(messagingProvider)) problems.push('MESSAGING_PROVIDER must be log or webhook');
  if (messagingProvider === 'memory' && environment !== 'test') problems.push('MESSAGING_PROVIDER=memory is for tests only');
  const messagingWebhookUrl = source.MESSAGING_WEBHOOK_URL || undefined;
  const messagingWebhookSecret = source.MESSAGING_WEBHOOK_SECRET || undefined;
  if (messagingProvider === 'webhook') {
    if (!messagingWebhookUrl || !/^https:\/\//.test(messagingWebhookUrl)) problems.push('MESSAGING_WEBHOOK_URL must be an https:// address');
    if (!messagingWebhookSecret || messagingWebhookSecret.length < 32) problems.push('MESSAGING_WEBHOOK_SECRET must be at least 32 characters');
  }

  let razorpay: RuntimeEnv['razorpay'];
  const rzp = [source.RAZORPAY_KEY_ID, source.RAZORPAY_KEY_SECRET, source.RAZORPAY_WEBHOOK_SECRET];
  if (rzp.some(Boolean)) {
    if (!rzp.every(Boolean)) problems.push('RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET must be set together');
    else if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(rzp[0]!)) problems.push('RAZORPAY_KEY_ID must look like rzp_test_… or rzp_live_…');
    else razorpay = Object.freeze({ keyId: rzp[0]!, keySecret: rzp[1]!, webhookSecret: rzp[2]! });
  }
  let cashfree: RuntimeEnv['cashfree'];
  if (source.CASHFREE_APP_ID || source.CASHFREE_SECRET_KEY) {
    const cfEnv = source.CASHFREE_ENV || 'sandbox';
    if (!source.CASHFREE_APP_ID || !source.CASHFREE_SECRET_KEY) problems.push('CASHFREE_APP_ID and CASHFREE_SECRET_KEY must be set together');
    else if (cfEnv !== 'sandbox' && cfEnv !== 'production') problems.push('CASHFREE_ENV must be sandbox or production');
    else cashfree = Object.freeze({ appId: source.CASHFREE_APP_ID, secretKey: source.CASHFREE_SECRET_KEY, environment: cfEnv });
  }

  let whatsapp: RuntimeEnv['whatsapp'];
  const wa = [source.WHATSAPP_ACCESS_TOKEN, source.WHATSAPP_PHONE_NUMBER_ID, source.WHATSAPP_APP_SECRET, source.WHATSAPP_VERIFY_TOKEN];
  if (wa.some(Boolean)) {
    const graphVersion = source.WHATSAPP_GRAPH_VERSION || 'v26.0';
    if (!wa.every(Boolean)) problems.push('WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN must be set together');
    else if (!/^\d{5,20}$/.test(wa[1]!)) problems.push('WHATSAPP_PHONE_NUMBER_ID must be the numeric phone number ID from Meta (not the phone number)');
    else if (wa[3]!.length < 16) problems.push('WHATSAPP_VERIFY_TOKEN must be at least 16 characters');
    else if (!/^v\d{2}\.\d$/.test(graphVersion)) problems.push('WHATSAPP_GRAPH_VERSION must look like v26.0');
    else whatsapp = Object.freeze({ accessToken: wa[0]!, phoneNumberId: wa[1]!, appSecret: wa[2]!, verifyToken: wa[3]!, graphVersion });
  }
  let telegram: RuntimeEnv['telegram'];
  if (source.TELEGRAM_BOT_TOKEN || source.TELEGRAM_WEBHOOK_SECRET) {
    const username = source.TELEGRAM_BOT_USERNAME || undefined;
    if (!source.TELEGRAM_BOT_TOKEN || !source.TELEGRAM_WEBHOOK_SECRET) problems.push('TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET must be set together');
    else if (!/^\d{5,15}:[A-Za-z0-9_-]{30,}$/.test(source.TELEGRAM_BOT_TOKEN)) problems.push('TELEGRAM_BOT_TOKEN must look like 123456789:AA… (from @BotFather)');
    else if (!/^[A-Za-z0-9_-]{32,256}$/.test(source.TELEGRAM_WEBHOOK_SECRET)) problems.push('TELEGRAM_WEBHOOK_SECRET must be 32 to 256 letters, digits, _ or - (openssl rand -hex 32)');
    else if (username && !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username)) problems.push('TELEGRAM_BOT_USERNAME must be the bot username without @');
    else telegram = Object.freeze({ botToken: source.TELEGRAM_BOT_TOKEN, webhookSecret: source.TELEGRAM_WEBHOOK_SECRET, botUsername: username });
  }
  let ai: RuntimeEnv['ai'];
  if (source.AI_PROVIDER && source.AI_PROVIDER !== 'off') {
    if (source.AI_PROVIDER !== 'anthropic') problems.push('AI_PROVIDER must be off or anthropic');
    else if (!source.ANTHROPIC_API_KEY) problems.push('ANTHROPIC_API_KEY is required when AI_PROVIDER=anthropic');
    else ai = Object.freeze({ provider: 'anthropic', apiKey: source.ANTHROPIC_API_KEY });
  }

  if (problems.length) throw new EnvError(problems);
  return Object.freeze({
    environment, host, port, databaseUrl, databaseRequired, logLevel, workerIntervalMs, secretKey,
    messagingProvider, messagingWebhookUrl, messagingWebhookSecret, razorpay, cashfree, whatsapp, telegram, ai,
  });
}

/** The release root: GETITALL_RELEASE_DIR on a server, otherwise the nearest folder above `from` holding VERSION. */
export function releaseRoot(from: string = __dirname, source: NodeJS.ProcessEnv = process.env): string {
  if (source.GETITALL_RELEASE_DIR) return resolve(source.GETITALL_RELEASE_DIR);
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, 'VERSION'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('VERSION file not found above ' + from);
    dir = parent;
  }
}

export function loadRelease(root: string = releaseRoot(), source: NodeJS.ProcessEnv = process.env): ReleaseInfo {
  const version = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  const revisionFile = join(root, 'REVISION');
  const revision = existsSync(revisionFile) ? readFileSync(revisionFile, 'utf8').trim() : source.GETITALL_REVISION || 'development';
  return Object.freeze({ project: 'getitall-platform', version, revision });
}

/** Removes the password from a database URL so it can be logged. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '***';
    return parsed.toString();
  } catch {
    return '(unparseable URL)';
  }
}
