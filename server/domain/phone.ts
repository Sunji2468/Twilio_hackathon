/**
 * Phone number helpers. Numbers are stored and compared in E.164 form (+14155550123).
 * Bare 10-digit and 11-digit (leading 1) numbers are treated as US/Canada numbers.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const raw = input.trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10 && /^[2-9]/.test(digits)) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1') && /^[2-9]/.test(digits.slice(1))) return `+${digits}`;
  return null;
}

/** Hides all but the last four digits, for logs and non-owner views. */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return 'unknown';
  const d = e164.replace(/\D/g, '');
  return d.length <= 4 ? '****' : `***${d.slice(-4)}`;
}
