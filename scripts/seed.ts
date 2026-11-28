/** Demo data: courses, their first rule versions, and one partner portal with a webhook. Safe to run twice. */
import pg from 'pg';
import { signToken } from '@skillpass/shared';

const BATCH = process.env.BATCH_URL ?? 'http://localhost:4001';
const VERIFY = process.env.VERIFY_URL ?? 'http://localhost:4003';
const MOCKS = process.env.MOCKS_URL ?? 'http://localhost:4100';
const db = new pg.Client({ connectionString: process.env.BATCH_DATABASE_URL ?? 'postgres://postgres@localhost:5432/skillpass_batch' });
await db.connect();
await db.query(`insert into courses (id, name) values ('ELEC-101','Electrician Assistant'), ('RETAIL-201','Retail Sales Associate') on conflict do nothing`);
await db.end();

const state = signToken({ sub: 'state.admin', role: 'STATE', name: 'State Office' });
const rules: Record<string, any> = {
  'ELEC-101': { description: 'v1: 75% attendance, 40 marks, practical passed', criteria: [
    { id: 'attendance', label: 'Attendance ≥ 75%', logic: { '>=': [{ var: 'attendancePct' }, 75] } },
    { id: 'marks', label: 'Marks ≥ 40', logic: { '>=': [{ var: 'marks' }, 40] } },
    { id: 'practical', label: 'Practical passed', logic: { '==': [{ var: 'practicalPassed' }, true] } } ] },
  'RETAIL-201': { description: 'v1: 70% attendance, 35 marks', criteria: [
    { id: 'attendance', label: 'Attendance ≥ 70%', logic: { '>=': [{ var: 'attendancePct' }, 70] } },
    { id: 'marks', label: 'Marks ≥ 35', logic: { '>=': [{ var: 'marks' }, 35] } } ] },
};
for (const [course, rule] of Object.entries(rules)) {
  const existing = await (await fetch(`${BATCH}/courses/${course}/rules`)).json();
  if (existing.length) continue;
  const r = await fetch(`${BATCH}/courses/${course}/rules`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${state}` }, body: JSON.stringify(rule) });
  console.log(`rule for ${course}:`, r.status);
}
// Demo batches (only on an empty system): one fully approved (certificates exist at once),
// one large batch waiting for the two district officers (to show simultaneous approval / quality stage).
const batchDb = new pg.Client({ connectionString: process.env.BATCH_DATABASE_URL ?? 'postgres://postgres@localhost:5432/skillpass_batch' });
await batchDb.connect();
const hasBatches = (await batchDb.query('select count(*)::int n from batches')).rows[0].n > 0;
await batchDb.end();
if (!hasBatches) {
  const centre = signToken({ sub: 'centre.hyd', role: 'CENTRE', centreId: 'CEN-001', districtId: 'DIST-HYD' });
  const api = async (method: string, path: string, token: string, body?: unknown, csv?: string) => {
    const r = await fetch(`${BATCH}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': csv !== undefined ? 'text/csv' : 'application/json' }, body: csv ?? (body ? JSON.stringify(body) : undefined) });
    return r.json();
  };
  const names = ['Ravi Kumar', 'Lakshmi Devi', 'Mohammed Irfan', 'Sravani Reddy', 'Arjun Naik', 'Priya Sharma', 'Venkat Rao', 'Anjali Gupta', 'Suresh Babu', 'Fatima Begum'];
  const csvFor = (prefix: string, n: number) => ['candidate_ref,name,phone,attendance_pct,marks,practical_passed',
    ...Array.from({ length: n }, (_, k) => { const i = k + 1; return `${prefix}-${String(i).padStart(3, '0')},${names[i % names.length]},9${String(812345000 + (prefix.includes("E26") ? 500 : 0) + i * 7).slice(0, 9)},${i % 6 === 0 ? 62 : 78 + (i % 20)},${i % 9 === 0 ? 30 : 48 + (i % 45)},${i % 11 === 0 ? 'no' : 'yes'}`; })].join('\n');
  const b1 = await api('POST', '/batches', centre, { courseId: 'RETAIL-201' });
  await api('PUT', `/batches/${b1.id}/candidates`, centre, undefined, csvFor('HYD-R26', 12));
  await api('POST', `/batches/${b1.id}/submit`, centre);
  await api('POST', `/batches/${b1.id}/decision`, signToken({ sub: 'officer.a', role: 'DISTRICT_OFFICER', districtId: 'DIST-HYD' }), { decision: 'APPROVE' });
  await api('POST', `/batches/${b1.id}/decision`, signToken({ sub: 'officer.b', role: 'DISTRICT_OFFICER', districtId: 'DIST-HYD' }), { decision: 'APPROVE' });
  const fin = await api('POST', `/batches/${b1.id}/decision`, state, { decision: 'APPROVE' });
  console.log('demo batch 1 (approved):', fin.status, `${fin.certificatesRequested} certificates`);
  const b2 = await api('POST', '/batches', centre, { courseId: 'ELEC-101' });
  await api('PUT', `/batches/${b2.id}/candidates`, centre, undefined, csvFor('HYD-E26', 60));
  const s2 = await api('POST', `/batches/${b2.id}/submit`, centre);
  console.log('demo batch 2 (waiting for district officers):', s2.status, s2.stage);
}

const partner = { id: 'jobportal-1', name: 'Demo Job Portal', apiKey: process.env.DEMO_PARTNER_KEY ?? 'pk_demo_jobportal_0123456789abcdef', webhookUrl: `${MOCKS}/partner/webhook`, webhookSecret: 'whsec_ZGVtby1wYXJ0bmVyLXdlYmhvb2stc2VjcmV0LTAx', perMinute: 5000 };
const pr = await fetch(`${VERIFY}/admin/partners`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-token': process.env.INTERNAL_TOKEN ?? 'dev-internal-token' }, body: JSON.stringify(partner) });
console.log('partner:', pr.status, `API key: ${partner.apiKey}`);
