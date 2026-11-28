// All calls go through the edge: /api/<service>/... (nginx proxies to each service).
export const API = { batch: '/api/batch', cert: '/api/cert', verify: '/api/verify', notify: '/api/notify', mocks: '/api/mocks' };

export interface Session {
  tokens: Record<'centre' | 'officerA' | 'officerB' | 'officerC' | 'quality' | 'state', string>;
  internalToken: string;
  partnerKey: string;
}

export class ApiError extends Error {
  constructor(public status: number, public body: any) { super(body?.message ?? body?.error ?? `HTTP ${status}`); }
}

export async function call<T = any>(method: string, url: string, opts: { token?: string; body?: unknown; csv?: string; headers?: Record<string, string> } = {}): Promise<{ data: T; status: number; headers: Headers }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.csv !== undefined) { headers['content-type'] = 'text/csv'; body = opts.csv; }
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body); }
  const r = await fetch(url, { method, headers, body });
  const text = await r.text();
  let data: any; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw new ApiError(r.status, data);
  return { data, status: r.status, headers: r.headers };
}

export const get = <T = any>(url: string, token?: string, headers?: Record<string, string>) => call<T>('GET', url, { token, headers }).then((r) => r.data);

export const fmt = (d?: string | null) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const short = (id?: string) => (id ? id.slice(0, 8) : '');
