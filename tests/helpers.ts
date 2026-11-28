import { signToken, type Principal } from '@skillpass/shared';

export const URLS = {
  batch: process.env.BATCH_URL ?? 'http://localhost:4001',
  cert: process.env.CERT_URL ?? 'http://localhost:4002',
  verify: process.env.VERIFY_URL ?? 'http://localhost:4003',
  notify: process.env.NOTIFY_URL ?? 'http://localhost:4004',
  mocks: process.env.MOCKS_URL ?? 'http://localhost:4100',
  edge: process.env.EDGE_URL ?? 'http://localhost:8080',
  identity: process.env.IDENTITY_URL ?? 'http://localhost:4005',
};
export const INTERNAL = { 'x-internal-token': process.env.INTERNAL_TOKEN ?? 'dev-internal-token' };
export const PARTNER_KEY = process.env.DEMO_PARTNER_KEY ?? 'pk_demo_jobportal_0123456789abcdef';

const tok = (p: Principal) => signToken(p);
export const who = {
  centre: (c = 'CEN-001', d = 'DIST-HYD') => tok({ sub: `centre-${c}`, role: 'CENTRE', centreId: c, districtId: d }),
  officer: (id: string, d = 'DIST-HYD') => tok({ sub: id, role: 'DISTRICT_OFFICER', districtId: d }),
  quality: () => tok({ sub: 'quality-1', role: 'QUALITY' }),
  state: () => tok({ sub: 'state-admin', role: 'STATE' }),
  candidate: (ref: string) => tok({ sub: ref, role: 'CANDIDATE' }),
};

export async function call(method: string, url: string, opts: { token?: string; body?: unknown; csv?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.csv !== undefined) { headers['content-type'] = 'text/csv'; body = opts.csv; }
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body); }
  const r = await fetch(url, { method, headers, body });
  const text = await r.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json, headers: r.headers };
}

let seq = 0;
/** n candidates; every 5th fails attendance. Unique refs per call so tests don't collide. */
export function makeCsv(n: number, opts: { prefix?: string } = {}) {
  const prefix = opts.prefix ?? `C${Date.now().toString(36).toUpperCase().slice(-5)}${seq++}`;
  const names = ['Ravi Kumar', 'Lakshmi Devi', 'Mohammed Irfan', 'Sravani Reddy', 'Arjun Naik', 'Priya Sharma', 'Venkat Rao', 'Anjali Gupta'];
  const lines = ['candidate_ref,name,phone,attendance_pct,marks,practical_passed'];
  for (let i = 1; i <= n; i++) {
    const att = i % 5 === 0 ? 60 : 80 + (i % 15);
    lines.push(`${prefix}-${String(i).padStart(3, '0')},${names[i % names.length]},9${String(800000000 + i * 7919).slice(0, 9)},${att},${45 + (i % 50)},yes`);
  }
  return { csv: lines.join('\n'), prefix };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs = 30000, everyMs = 300): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v as T;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(everyMs);
  }
}

/** Creates a batch, uploads, submits and drives it through every approval stage. Returns batch id. */
export async function approvedBatch(n: number, course = 'ELEC-101') {
  const { csv } = makeCsv(n);
  const b = await call('POST', `${URLS.batch}/batches`, { token: who.centre(), body: { courseId: course } });
  await call('PUT', `${URLS.batch}/batches/${b.body.id}/candidates`, { token: who.centre(), csv });
  await call('POST', `${URLS.batch}/batches/${b.body.id}/submit`, { token: who.centre() });
  await call('POST', `${URLS.batch}/batches/${b.body.id}/decision`, { token: who.officer('officer-a'), body: { decision: 'APPROVE' } });
  let r = await call('POST', `${URLS.batch}/batches/${b.body.id}/decision`, { token: who.officer('officer-b'), body: { decision: 'APPROVE' } });
  if (r.body.stage === 'QUALITY') r = await call('POST', `${URLS.batch}/batches/${b.body.id}/decision`, { token: who.quality(), body: { decision: 'APPROVE' } });
  r = await call('POST', `${URLS.batch}/batches/${b.body.id}/decision`, { token: who.state(), body: { decision: 'APPROVE' } });
  if (r.body.status !== 'APPROVED') throw new Error(`batch not approved: ${JSON.stringify(r.body)}`);
  return { id: b.body.id as string, requested: r.body.certificatesRequested as number };
}

export async function certsOfBatch(batchId: string): Promise<string[]> {
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: `${process.env.PG_BASE_URL ?? 'postgres://postgres@localhost:5432'}/skillpass_cert` });
  await c.connect();
  const r = await c.query('select cert_no from certificates where batch_id = $1 order by cert_no', [batchId]);
  await c.end();
  return r.rows.map((x) => x.cert_no);
}
