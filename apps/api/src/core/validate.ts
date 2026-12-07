/**
 * Small input validators for request bodies and queries.
 *
 * Why it exists: every endpoint must check its input and report every bad field at once, without adding a heavy
 *   validation framework this early.
 * Purpose: read typed fields from an untrusted object, collect problems, and throw one 400 problem with all of them.
 * Must never: coerce money to floating point, or accept unknown enum values.
 * Dependencies: ./errors. Consumers: every controller.
 */
import { badRequest } from './errors';

export class Input {
  private readonly problems: Array<{ field: string; message: string }> = [];
  private readonly source: Record<string, unknown>;

  constructor(source: unknown) {
    this.source = source && typeof source === 'object' && !Array.isArray(source) ? (source as Record<string, unknown>) : {};
  }

  private fail(field: string, message: string): undefined {
    this.problems.push({ field, message });
    return undefined;
  }

  has(field: string): boolean {
    return this.source[field] !== undefined;
  }

  string(field: string, options: { required?: boolean; max?: number; pattern?: RegExp; patternHint?: string } = {}): string | undefined {
    const value = this.source[field];
    if (value === undefined || value === null || value === '') return options.required ? this.fail(field, 'is required') : undefined;
    if (typeof value !== 'string') return this.fail(field, 'must be text');
    const trimmed = value.trim();
    if (options.max && trimmed.length > options.max) return this.fail(field, `must be at most ${options.max} characters`);
    if (options.pattern && !options.pattern.test(trimmed)) return this.fail(field, options.patternHint ?? 'has the wrong format');
    return trimmed;
  }

  /** A password: required, kept exactly as typed (no trimming), at most `max` characters. */
  secret(field: string, max: number): string {
    const value = this.source[field];
    if (typeof value !== 'string' || value === '') return this.fail(field, 'is required') as unknown as string;
    if (value.length > max) return this.fail(field, `must be at most ${max} characters`) as unknown as string;
    return value;
  }

  required(field: string, options: { max?: number; pattern?: RegExp; patternHint?: string } = {}): string {
    return this.string(field, { ...options, required: true }) as string;
  }

  oneOf<T extends string>(field: string, options: readonly T[], required = false): T | undefined {
    const value = this.string(field, { required });
    if (value === undefined) return undefined;
    if (!(options as readonly string[]).includes(value)) return this.fail(field, `must be one of ${options.join(', ')}`);
    return value as T;
  }

  integer(field: string, options: { required?: boolean; min?: number; max?: number } = {}): number | undefined {
    const raw = this.source[field];
    if (raw === undefined || raw === null || raw === '') return options.required ? this.fail(field, 'is required') : undefined;
    const value = typeof raw === 'string' && /^-?\d+$/.test(raw) ? Number(raw) : raw;
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) return this.fail(field, 'must be a whole number');
    if (options.min !== undefined && value < options.min) return this.fail(field, `must be at least ${options.min}`);
    if (options.max !== undefined && value > options.max) return this.fail(field, `must be at most ${options.max}`);
    return value;
  }

  boolean(field: string): boolean | undefined {
    const value = this.source[field];
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 'false') return value === 'true';
    return this.fail(field, 'must be true or false');
  }

  /** A whole number or explicit null (to clear a value); undefined when absent. */
  nullableInteger(field: string, options: { min?: number; max?: number } = {}): number | null | undefined {
    if (this.source[field] === null) return null;
    return this.integer(field, options);
  }

    uuid(field: string, required = false): string | undefined {
    return this.string(field, { required, pattern: UUID, patternHint: 'must be an ID' });
  }

  stringArray(field: string, options: { pattern?: RegExp; max?: number } = {}): string[] | undefined {
    const value = this.source[field];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return this.fail(field, 'must be a list of text values');
    if (options.max && value.length > options.max) return this.fail(field, `may hold at most ${options.max} values`);
    const items = (value as string[]).map((item) => item.trim());
    if (options.pattern && items.some((item) => !options.pattern!.test(item))) return this.fail(field, 'holds a value with the wrong format');
    return [...new Set(items)];
  }

  date(field: string): Date | undefined {
    const value = this.string(field);
    if (value === undefined) return undefined;
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return this.fail(field, 'must be an ISO 8601 date and time');
    return date;
  }

  raw(field: string): unknown {
    return this.source[field];
  }

  problem(field: string, message: string): void {
    this.fail(field, message);
  }

  /** Throws one 400 problem listing every invalid field. */
  done(): void {
    if (this.problems.length) throw badRequest('Some fields are invalid.', this.problems);
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Indian mobile numbers may be typed as 10 digits; everything is stored in E.164 (+919876543210). */
export function normalisePhone(input: string): string | undefined {
  const digits = input.replace(/[\s()-]/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  return undefined;
}

export function maskPhone(phone: string): string {
  return phone.length > 6 ? `${phone.slice(0, 3)}******${phone.slice(-3)}` : '***';
}
