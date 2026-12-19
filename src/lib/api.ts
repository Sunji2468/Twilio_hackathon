export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

const KEY = 'rescuerelay.demoUser';
export const getDemoUserId = (): number | null => { const v = localStorage.getItem(KEY); return v ? Number(v) : null; };
export const setDemoUserId = (id: number | null) => { if (id) localStorage.setItem(KEY, String(id)); else localStorage.removeItem(KEY); };

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const uid = getDemoUserId();
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(uid ? { 'X-Demo-User': String(uid) } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(res.status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${res.status})`, e?.details);
  }
  return json as T;
}

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const d = Array.isArray(e.details) ? e.details.map((x: { path: string; message: string }) => `${x.path ? x.path + ': ' : ''}${x.message}`).join('; ') : '';
    return d ? `${e.message}. ${d}` : e.message;
  }
  return e instanceof Error ? e.message : 'Something went wrong';
}
