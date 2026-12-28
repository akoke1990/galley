/**
 * Error classes callers must be able to tell apart:
 *  PERMISSION_DENIED   the person's role lacks the permission      (403)
 *  INSUFFICIENT_SCOPE  the connection's token lacks the scope      (403)
 *  GUARDRAIL_VIOLATION a value breaks an admin rule                (declined item; 403 if nothing applied)
 *  LOCKED_CONTENT      the target can't be edited at all           (declined item; 403 if nothing applied)
 */
export type ErrorCode =
  | 'UNAUTHENTICATED' | 'PERMISSION_DENIED' | 'INSUFFICIENT_SCOPE' | 'GUARDRAIL_VIOLATION' | 'LOCKED_CONTENT'
  | 'VERSION_CONFLICT' | 'NOT_FOUND' | 'VALIDATION' | 'FIELD_NOT_ENABLED' | 'INVALID_STATE' | 'RELEASE_BLOCKED' | 'UPSTREAM' | 'RATE_LIMITED';

const STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401, PERMISSION_DENIED: 403, INSUFFICIENT_SCOPE: 403, GUARDRAIL_VIOLATION: 403, LOCKED_CONTENT: 403,
  VERSION_CONFLICT: 409, NOT_FOUND: 404, VALIDATION: 422, FIELD_NOT_ENABLED: 422, INVALID_STATE: 409, RELEASE_BLOCKED: 409, UPSTREAM: 502, RATE_LIMITED: 429,
};
export class GalleyError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, message: string, readonly details?: unknown) {
    super(message);
    this.name = 'GalleyError';
    this.status = STATUS[code];
  }
}

/** One part of a write that was not applied. The rest of the write still lands. */
export interface Declined {
  code: 'GUARDRAIL_VIOLATION' | 'LOCKED_CONTENT';
  rule: string;
  path: string;
  message: string;
  attempted?: unknown;
  allowed?: unknown;
}
