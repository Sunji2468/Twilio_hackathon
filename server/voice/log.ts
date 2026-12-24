import { maskPhone } from '../domain/phone';

/**
 * One-line, structured voice logs. Phone numbers are masked, and transcripts and secrets are never logged.
 * Fields named `from`, `to`, `phone` or `caller` are treated as phone numbers.
 */
const PHONE_FIELDS = new Set(['from', 'to', 'phone', 'caller']);

export function vlog(event: string, fields: Record<string, unknown> = {}): void {
  if (process.env.VITEST) return; // keep test output readable
  const parts = Object.entries(fields).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}=${PHONE_FIELDS.has(k) ? maskPhone(String(v)) : String(v)}`);
  console.log(`[voice] ${event}${parts.length ? ' ' + parts.join(' ') : ''}`);
}
