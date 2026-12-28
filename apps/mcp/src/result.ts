import type { CallToolResult } from '@modelcontextprotocol/server';
import type { Declined } from '@galley/governance';
import { ApiError } from './client.js';

/** What the model should do next. Each refusal has a different fix, so they are never merged into one "forbidden". */
const ADVICE: Record<string, string> = {
  UNAUTHENTICATED: 'Call galley_check_auth, then sign in again.',
  INSUFFICIENT_SCOPE: 'This connection was not granted that access. The person must reconnect and approve it. Retrying will not help.',
  PERMISSION_DENIED: 'The person\'s own role does not allow this. Tell them, and suggest asking an admin. Reconnecting will not help.',
  GUARDRAIL_VIOLATION: 'An admin rule refused the value and nothing was changed. Use a value the rule allows, or leave it as it is. Rules can\'t be overridden from here.',
  LOCKED_CONTENT: 'This content is locked by the library and can\'t be edited by anyone writing an email. Do not try another way around it.',
  VERSION_CONFLICT: 'The email changed since you read it. Call galley_read_email, reapply your change to what you find, and send the new save_version. Never retry by leaving out save_version.',
  FIELD_NOT_ENABLED: 'The whole call was refused and nothing changed. Send only the settings that galley_get_libraries lists as enabled.',
  INVALID_STATE: 'A deployed email can\'t be edited. Offer to copy it with galley_copy_email and edit the copy.',
  RATE_LIMITED: 'Wait a minute before trying again.',
};
export const slimDeclined = (d: Declined[]) => d.map(({ code, rule, path, message, attempted, allowed }) => ({ code, rule, path, message, ...(attempted !== undefined ? { attempted } : {}), ...(allowed !== undefined ? { allowed } : {}) }));
export function ok(out: Record<string, unknown>, extra: CallToolResult['content'] = []): CallToolResult { return { content: [{ type: 'text', text: JSON.stringify(out) }, ...extra], structuredContent: out }; }
export function refuse(code: string, message: string, more: Record<string, unknown> = {}, status?: number): CallToolResult {
  const advice = ADVICE[code], error = { code, ...(status ? { status } : {}), message, ...(advice ? { advice } : {}), ...more };
  return { isError: true, content: [{ type: 'text', text: `${code}${status ? ` (${status})` : ''}: ${message}${advice ? `\n${advice}` : ''}${Object.keys(more).length ? `\n${JSON.stringify(more)}` : ''}` }], structuredContent: { error } };
}
export function failure(e: unknown): CallToolResult {
  if (!(e instanceof ApiError)) { console.error(e); return refuse('INTERNAL', 'Something went wrong in the Galley connection. Try again.'); }
  const { declined: _d, ...details } = (e.details && typeof e.details === 'object' && !Array.isArray(e.details) ? e.details : e.details ? { fields: e.details } : {}) as Record<string, unknown>;
  return refuse(e.code, e.message, { ...(e.declined.length ? { declined: slimDeclined(e.declined) } : {}), ...(Object.keys(details).length ? { details } : {}) }, e.status || undefined);
}
