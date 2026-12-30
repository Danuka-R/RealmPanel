export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string | undefined;
  readonly details: unknown;

  constructor(statusCode: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, code?: string, details?: unknown) => new HttpError(400, message, code, details);
export const unauthorized = (message = 'Authentication required') => new HttpError(401, message, 'UNAUTHORIZED');
export const forbidden = (message = 'You do not have access to this resource', code = 'FORBIDDEN', details?: unknown) =>
  new HttpError(403, message, code, details);
export const notFound = (message = 'Not found') => new HttpError(404, message, 'NOT_FOUND');
export const conflict = (message: string, code?: string) => new HttpError(409, message, code);
export const tooManyRequests = (message: string, retryAfterSec: number) =>
  new HttpError(429, message, 'RATE_LIMITED', { retryAfterSec });
