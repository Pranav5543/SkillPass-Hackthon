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

const state = signToken({ sub: 'state-admin', role: 'STATE', name: 'State Office' });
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
const partner = { id: 'jobportal-1', name: 'Demo Job Portal', apiKey: process.env.DEMO_PARTNER_KEY ?? 'pk_demo_jobportal_0123456789abcdef', webhookUrl: `${MOCKS}/partner/webhook`, webhookSecret: 'whsec_ZGVtby1wYXJ0bmVyLXdlYmhvb2stc2VjcmV0LTAx', perMinute: 5000 };
const pr = await fetch(`${VERIFY}/admin/partners`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-token': process.env.INTERNAL_TOKEN ?? 'dev-internal-token' }, body: JSON.stringify(partner) });
console.log('partner:', pr.status, `API key: ${partner.apiKey}`);
