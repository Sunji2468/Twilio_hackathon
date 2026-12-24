import { maskPhone } from '../domain/phone';
/**
 * One-line, structured voice logs. Phone numbers are masked wherever they appear, and transcripts, tokens and secrets
 * are never logged. Fields named `from`, `to`, `phone` or `caller` are always treated as phone numbers.
 */
const PHONE_FIELDS = new Set(['from', 'to', 'phone', 'caller']);
const NEVER_LOGGED = /^(token|authtoken|secret|password|transcript|text|prompt|content|apikey|signature)$/i;
const PHONE_LIKE = /\+?\d[\d\s().-]{8,}\d/g;
const TOKEN_LIKE = /\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{16,}\b/g;

const clean = (s: string) => s.replace(PHONE_LIKE, (m) => maskPhone(m)).replace(TOKEN_LIKE, '[token]');

export function formatLog(event: string, fields: Record<string, unknown> = {}): string {
  const parts = Object.entries(fields).filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${NEVER_LOGGED.test(k) ? '[hidden]' : PHONE_FIELDS.has(k) ? maskPhone(String(v)) : clean(String(v))}`);
  return `[voice] ${event}${parts.length ? ' ' + parts.join(' ') : ''}`;
}

export function vlog(event: string, fields: Record<string, unknown> = {}): void {
  if (process.env.VITEST) return; // keep test output readable
  console.log(formatLog(event, fields));
}
