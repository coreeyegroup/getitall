/**
 * Error responses as RFC 9457 problem details, and the helpers services use to raise them.
 *
 * Why it exists: every front end and partner system gets the same error shape with a stable `code`, and no stack
 *   traces, SQL or personal data ever leak in an error.
 * Purpose: map HttpExceptions and known PostgreSQL errors (unique violation, stale version) to problem details with
 *   the request ID; log unexpected errors server-side only.
 * Must never: include internal messages of unexpected errors in the response.
 * Dependencies: @nestjs/common, express types. Consumers: main.ts (global filter), every service.
 */
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';

export class ProblemError extends HttpException {
  constructor(status: number, readonly code: string, detail: string, readonly fieldErrors?: Array<{ field: string; message: string }>) {
    super({ code, detail }, status);
  }
}

export const badRequest = (detail: string, fieldErrors?: Array<{ field: string; message: string }>) => new ProblemError(400, 'invalid_request', detail, fieldErrors);
export const unauthorised = (detail = 'Log in first.') => new ProblemError(401, 'unauthenticated', detail);
export const forbidden = (detail = 'You do not have permission for this.', code = 'forbidden') => new ProblemError(403, code, detail);
export const notFound = (what: string) => new ProblemError(404, 'not_found', `${what} was not found.`);
export const conflict = (detail: string, code = 'conflict') => new ProblemError(409, code, detail);
export const stale = () => new ProblemError(412, 'stale_version', 'Someone changed this record since you loaded it. Reload and try again.');
export const tooMany = (detail: string) => new ProblemError(429, 'too_many_requests', detail);
export const unavailable = (detail: string) => new ProblemError(503, 'unavailable', detail);

const TITLES: Record<number, string> = {
  400: 'Invalid request', 401: 'Not logged in', 403: 'Not allowed', 404: 'Not found', 409: 'Conflict',
  412: 'Changed by someone else', 429: 'Too many requests', 500: 'Server error', 503: 'Unavailable',
};

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('errors');

  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    let status = 500;
    let code = 'server_error';
    let detail = 'Something went wrong. The error has been logged.';
    let errors: Array<{ field: string; message: string }> | undefined;

    if (error instanceof ProblemError) {
      status = error.getStatus();
      code = error.code;
      detail = (error.getResponse() as { detail: string }).detail;
      errors = error.fieldErrors;
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      code = status === 404 ? 'not_found' : `http_${status}`;
      const body = error.getResponse();
      detail = typeof body === 'string' ? body : status === 404 ? 'No such address.' : String((body as { message?: unknown }).message ?? error.message);
    } else if (isPgError(error) && error.code === '23505') {
      status = 409;
      code = 'duplicate';
      detail = 'A record with the same unique value already exists.';
    } else {
      this.logger.error(`${request.method} ${request.path} ${(error as Error)?.stack ?? String(error)}`);
    }
    response
      .status(status)
      .type('application/problem+json')
      .json({
        type: `https://getitall.in/problems/${code}`,
        title: TITLES[status] ?? HttpStatus[status] ?? 'Error',
        status,
        detail,
        code,
        ...(errors ? { errors } : {}),
        requestId: response.getHeader('X-Request-Id'),
      });
  }
}

function isPgError(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' && 'severity' in error;
}
