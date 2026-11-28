import { describe, it, expect, afterAll } from 'vitest';
import Redis from 'ioredis';
import { URLS, who, call, approvedBatch, waitFor, sleep, certsOfBatch } from './helpers.ts';
import { stop, startAll, waitHealthy, spawnCrashingCertificateWorker, q, isNative } from './infra.ts';

afterAll(async () => { startAll(); await call('POST', `${URLS.mocks}/chaos`, { body: { whatsapp: { failRate: 0.3, timeoutRate: 0.1, down: false }, sms: { failRate: 0.2, down: false } } }); });


describe.runIf(isNative)('moment 5: the certificate worker crashes halfway', () => {
  it('finishes the batch with no gaps and no duplicates', async () => {
    stop('certificate');
    const crashed = spawnCrashingCertificateWorker(25);
    const { id: batchId, requested } = await approvedBatch(75);
    expect(await crashed).toBe(137);                       // it really died, mid-transaction
    const partial = await certsOfBatch(batchId);
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.length).toBeLessThan(requested);
    startAll(); await waitHealthy(URLS.cert);              // a fresh instance picks up where it stopped
    const all = await waitFor(async () => { const c = await certsOfBatch(batchId); return c.length >= requested ? c : null; }, 60000);
    expect(all).toHaveLength(requested);
    expect(new Set(all).size).toBe(all.length);
    const jobs = await q('cert', `select status, count(*)::int n from issuance_jobs where batch_id = $1 group by status`, [batchId]);
    expect(jobs).toEqual([{ status: 'DONE', n: requested }]);
  });
});

describe('moment 4: every qualifying candidate gets exactly one certificate on their phone', () => {
  it('despite unreliable WhatsApp and SMS providers', async () => {
    await call('POST', `${URLS.mocks}/chaos`, { body: { whatsapp: { failRate: 0.5, timeoutRate: 0.1, receiptDropRate: 0.3 }, sms: { failRate: 0.3 } } });
    const { id: batchId, requested } = await approvedBatch(20);
    const certs = await waitFor(async () => { const c = await certsOfBatch(batchId); return c.length === requested ? c : null; }, 60000);
    const done = await waitFor(async () => {
      const rows = await q('notify', `select cert_no, status from notifications where cert_no = any($1)`, [certs]);
      return rows.length === certs.length && rows.every((r) => ['DELIVERED', 'SMS_SENT'].includes(r.status)) ? rows : null;
    }, 120000, 1000);
    expect(done).toHaveLength(certs.length);
    const phones = await q('cert', `select cert_no, phone from certificates where cert_no = any($1)`, [certs]);
    for (const { cert_no, phone } of phones) {
      const msgs = (await call('GET', `${URLS.mocks}/phones/${encodeURIComponent(phone)}`)).body.filter((m: any) => m.text.includes(cert_no));
      expect(msgs.length).toBeGreaterThanOrEqual(1);
      // at most once per channel: retries are de-duplicated by idempotency key
      expect(new Set(msgs.map((m: any) => m.channel)).size).toBe(msgs.length);
    }
  });

  it('WhatsApp completely down → everyone gets an SMS', async () => {
    await call('POST', `${URLS.mocks}/chaos`, { body: { whatsapp: { down: true }, sms: { failRate: 0.1 } } });
    const { id: batchId, requested } = await approvedBatch(10, 'RETAIL-201');
    const certs = await waitFor(async () => { const c = await certsOfBatch(batchId); return c.length === requested ? c : null; }, 60000);
    const rows = await waitFor(async () => {
      const r = await q('notify', `select status, channel from notifications where cert_no = any($1)`, [certs]);
      return r.length === certs.length && r.every((x) => ['SMS_SENT', 'DELIVERED'].includes(x.status)) ? r : null;
    }, 120000, 1000);
    expect(rows.every((r) => r.channel === 'sms')).toBe(true);
  });
});

// needs to stop containers/processes from the test runner: native mode (or run it by hand: see README)
describe.runIf(isNative)('moment 6: approvals part of the system is down', () => {
  it('verification keeps answering, and a batch approved just before the outage is not lost', async () => {
    const existing = (await q('cert', `select cert_no from certificates where status = 'VALID' limit 1`))[0].cert_no;
    const { id: batchId, requested } = await approvedBatch(5, 'RETAIL-201');
    stop('batch-workflow'); stop('certificate');           // the approval event may still be sitting in the outbox
    const api = await call('GET', `${URLS.verify}/verify/${existing}`);
    const edge = await call('GET', `${URLS.edge}/v/${existing}.json`);
    const partner = await call('POST', `${URLS.verify}/partner/verify`, { headers: { 'x-api-key': 'pk_demo_jobportal_0123456789abcdef' }, body: { certNos: [existing] } });
    expect([api.body.status, edge.body.status, partner.body.results[0].status]).toEqual(['VALID', 'VALID', 'VALID']);
    await sleep(2000);
    startAll(); await waitHealthy(URLS.batch); await waitHealthy(URLS.cert);
    const certs = await waitFor(async () => { const c = await certsOfBatch(batchId); return c.length === requested ? c : null; }, 60000);
    expect(certs).toHaveLength(requested);
  });
});

describe('never: an event acted on twice', () => {
  it('re-delivering an already-processed event changes nothing', async () => {
    // pick a certificate whose message is already settled, so any new send could only come from the duplicate
    const [settled] = await q('notify', `select cert_no from notifications where status in ('DELIVERED','SMS_SENT') order by created_at desc limit 1`);
    const [row] = await q('cert', `select * from events where type = 'CertificateIssued' and aggregate_id = $1`, [settled.cert_no]);
    const envelope = { eventId: row.event_id, type: row.type, aggregateType: row.aggregate_type, aggregateId: row.aggregate_id, aggregateVersion: row.aggregate_version, occurredAt: row.occurred_at, traceId: row.trace_id, payload: row.payload };
    const before = await q('notify', `select history from notifications where cert_no = $1`, [row.aggregate_id]);
    const bus = new Redis(process.env.BUS_URL ?? 'redis://localhost:6380');
    await bus.xadd('events.certificate', '*', 'event', JSON.stringify(envelope));
    await bus.xadd('events.certificate', '*', 'event', JSON.stringify(envelope));
    await bus.quit();
    await sleep(3000);
    const after = await q('notify', `select history from notifications where cert_no = $1`, [row.aggregate_id]);
    expect(after).toHaveLength(1);
    expect(after[0].history.filter((h: any) => h.note === 'WhatsApp accepted' || h.note === 'SMS accepted').length)
      .toBe(before[0].history.filter((h: any) => h.note === 'WhatsApp accepted' || h.note === 'SMS accepted').length);
    const inbox = await q('notify', `select count(*)::int n from inbox where event_id = $1`, [row.event_id]);
    expect(inbox[0].n).toBe(1);
  });
});

describe('never: two valid certificates for the same course, or two sharing a number', () => {
  it('a candidate approved again in a second batch is skipped, not double-certified', async () => {
    const [c] = await q('cert', `select * from certificates where status = 'VALID' and course_id = 'ELEC-101' limit 1`);
    const csv = `candidate_ref,name,phone,attendance_pct,marks,practical_passed\n${c.candidate_ref},${c.name},${c.phone.replace('+91', '')},90,90,yes`;
    const b = await call('POST', `${URLS.batch}/batches`, { token: who.centre(), body: { courseId: 'ELEC-101' } });
    await call('PUT', `${URLS.batch}/batches/${b.body.id}/candidates`, { token: who.centre(), csv });
    await call('POST', `${URLS.batch}/batches/${b.body.id}/submit`, { token: who.centre() });
    await call('POST', `${URLS.batch}/batches/${b.body.id}/decision`, { token: who.officer('officer-a'), body: { decision: 'APPROVE' } });
    await call('POST', `${URLS.batch}/batches/${b.body.id}/decision`, { token: who.officer('officer-b'), body: { decision: 'APPROVE' } });
    await call('POST', `${URLS.batch}/batches/${b.body.id}/decision`, { token: who.state(), body: { decision: 'APPROVE' } });
    const job = await waitFor(async () => (await q('cert', `select status, note from issuance_jobs where batch_id = $1 and status <> 'PENDING'`, [b.body.id]))[0], 30000);
    expect(job.status).toBe('SKIPPED');
    const valid = await q('cert', `select count(*)::int n from certificates where candidate_ref = $1 and course_id = 'ELEC-101' and status = 'VALID'`, [c.candidate_ref]);
    expect(valid[0].n).toBe(1);
  });
  it('the database itself refuses a second VALID certificate or a duplicate number', async () => {
    const [c] = await q('cert', `select * from certificates where status = 'VALID' limit 1`);
    await expect(q('cert', `insert into certificates (cert_no, issue_key, candidate_ref, course_id, course_name, batch_id, name, phone, rule_version, qr)
      values ('NSM-26-TEST-0001', 'manual:1', $1, $2, 'x', $3, 'x', 'x', 1, 'x')`, [c.candidate_ref, c.course_id, c.batch_id])).rejects.toThrow(/one_valid_cert_per_course/);
    await expect(q('cert', `insert into certificates (cert_no, issue_key, candidate_ref, course_id, course_name, batch_id, name, phone, rule_version, qr, status)
      values ($1, 'manual:2', 'OTHER-1', 'X', 'x', $2, 'x', 'x', 1, 'x', 'REVOKED')`, [c.cert_no, c.batch_id])).rejects.toThrow(/cert_no/);
  });
});
