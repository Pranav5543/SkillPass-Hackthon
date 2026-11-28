// All calls go through the edge: /api/<service>/... (nginx routes them to each service).
export const API = { batch: '/api/batch', cert: '/api/cert', verify: '/api/verify', notify: '/api/notify', mocks: '/api/mocks', identity: '/api/identity' };

export type Role = 'CENTRE' | 'DISTRICT_OFFICER' | 'QUALITY' | 'STATE' | 'CANDIDATE';
export interface User { role: Role; username?: string; displayName?: string; centreId?: string; districtId?: string; phone?: string }
export interface Auth { token: string; user: User }

const KEY = 'skillpass-auth';
/** sessionStorage: the login ends when the tab/browser closes. */
export const loadAuth = (): Auth | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null'); } catch { return null; } };
export const saveAuth = (a: Auth | null) => { try { a ? sessionStorage.setItem(KEY, JSON.stringify(a)) : sessionStorage.removeItem(KEY); } catch { /* ignore */ } };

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
  // an expired or invalid login anywhere → back to the login screen
  if (r.status === 401 && opts.token) window.dispatchEvent(new Event('skillpass-logout'));
  if (!r.ok) throw new ApiError(r.status, data);
  return { data, status: r.status, headers: r.headers };
}

export const get = <T = any>(url: string, token?: string) => call<T>('GET', url, { token }).then((r) => r.data);

export const fmt = (d?: string | null) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const short = (id?: string) => (id ? id.slice(0, 8) : '');
export const ROLE_LABEL: Record<Role, string> = { CENTRE: 'Training centre', DISTRICT_OFFICER: 'District officer', QUALITY: 'Quality team', STATE: 'State office', CANDIDATE: 'Candidate' };
