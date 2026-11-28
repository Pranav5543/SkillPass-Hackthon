import { describe, it, expect, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { URLS, INTERNAL, PARTNER_KEY, who, call, approvedBatch, waitFor, sleep, certsOfBatch } from './helpers.ts';
import { stop, startAll, waitHealthy, q, isNative } from './infra.ts';
import { createDb, makeEvent } from '@skillpass/shared';
import { applyCertEvent } from '../services/verification/src/projection.ts';

afterAll(async () => { startAll(); await call('POST', `${URLS.mocks}/chaos`, { body: { partner: { down: false } } }); });

const partnerCheck = (certNos: string[], key = PARTNER_KEY) => call('POST', `${URLS.verify}/partner/verify`, { headers: { 'x-api-key': key }, body: { certNos } });
let certs: string[] = [];
const freshCerts = async () => {
  if (certs.length < 6) {
    const { id, requested } = await approvedBatch(10, 'RETAIL-201');
    certs = await waitFor(async () => { const c = await certsOfBatch(id); return c.length === requested ? c : null; }, 60000);
    await waitFor(async () => (await call('GET', `${URLS.verify}/verify/${certs.at(-1)}`)).status === 200, 20000);
  }
  return certs.splice(0, 1)[0];
};

describe('moment 7: cancelling a fake certificate', () => {
  it('employers see it invalid within seconds; a partner that was offline is still notified', async () => {
    const c = await freshCerts();
    expect((await partnerCheck([c])).body.results[0].status).toBe('VALID');   // partner checked it → subscribed
    expect((await call('GET', `${URLS.verify}/verify/${c}`)).body.status).toBe('VALID'); // and it is now cached
    await call('POST', `${URLS.mocks}/chaos`, { body: { partner: { down: true } } });
    const t0 = Date.now();
    expect((await call('POST', `${URLS.cert}/certificates/${c}/revoke`, { token: who.state(), body: { reason: 'forged documents' } })).status).toBe(200);
    await waitFor(async () => (await call('GET', `${URLS.verify}/verify/${c}`)).body.status === 'REVOKED', 10000, 100);
    await waitFor(async () => (await call('GET', `${URLS.edge}/v/${c}.json`)).body.status === 'REVOKED', 10000, 100);
    expect(Date.now() - t0).toBeLessThan(10000);
    const rev = (await call('GET', `${URLS.edge}/revocations.json`)).body;
    expect(rev.entries[c].status).toBe('REVOKED');
    // the partner is offline: deliveries are retried, not dropped
    await waitFor(async () => (await call('GET', `${URLS.verify}/admin/webhooks`, { headers: INTERNAL })).body.find((d: any) => d.cert_no === c && d.attempts >= 2), 30000);
    await call('POST', `${URLS.mocks}/chaos`, { body: { partner: { down: false } } });
    const got = await waitFor(async () => (await call('GET', `${URLS.mocks}/partner/received`)).body.find((h: any) => h.body.data.certNo === c), 30000);
    expect(got.body).toMatchObject({ type: 'certificate.revoked', data: { certNo: c, status: 'REVOKED' } });
  });
  it('cannot revoke twice, and only the state office can revoke', async () => {
    const c = await freshCerts();
    expect((await call('POST', `${URLS.cert}/certificates/${c}/revoke`, { token: who.officer('officer-a'), body: { reason: 'not my job' } })).status).toBe(403);
    expect((await call('POST', `${URLS.cert}/certificates/${c}/revoke`, { token: who.state(), body: { reason: 'first time' } })).status).toBe(200);
    expect((await call('POST', `${URLS.cert}/certificates/${c}/revoke`, { token: who.state(), body: { reason: 'second time' } })).status).toBe(409);
  });
});

describe('moment 8: name correction', () => {
  it('new certificate valid, old one REPLACED and points to the new one, history kept', async () => {
    const c = await freshCerts();
    const [row] = await q('cert', `select candidate_ref, name from certificates where cert_no = $1`, [c]);
    expect((await call('POST', `${URLS.cert}/certificates/${c}/corrections`, { token: who.candidate('SOMEONE-ELSE'), body: { name: 'Hacker Name', reason: 'steal it' } })).status).toBe(404);
    const corr = await call('POST', `${URLS.cert}/certificates/${c}/corrections`, { token: who.candidate(row.candidate_ref), body: { name: `${row.name} Reddy`, reason: 'surname missing' } });
    expect(corr.status).toBe(201);
    const dec = await call('POST', `${URLS.cert}/corrections/${corr.body.id}/decision`, { token: who.state(), body: { decision: 'APPROVE' } });
    const newNo = dec.body.newCertNo;
    const old = await waitFor(async () => { const r = (await call('GET', `${URLS.verify}/verify/${c}`)).body; return r.status === 'REPLACED' ? r : null; }, 10000);
    expect(old).toMatchObject({ valid: false, replacedBy: newNo });
    const fresh = await waitFor(async () => { const r = await call('GET', `${URLS.verify}/verify/${newNo}`); return r.status === 200 ? r.body : null; }, 10000);
    expect(fresh).toMatchObject({ valid: true, replaces: c });
    const hist = (await call('GET', `${URLS.cert}/certificates/${c}`, { token: who.state() })).body.history.map((e: any) => e.type);
    expect(hist).toEqual(['CertificateIssued', 'CertificateReplaced']);
    const valid = await q('cert', `select count(*)::int n from certificates where candidate_ref = $1 and status = 'VALID' and course_id = 'RETAIL-201'`, [row.candidate_ref]);
    expect(valid[0].n).toBe(1);
  });
});

describe('moment 10: partner bulk API with fair limits', () => {
  it('answers 1,000 numbers in one request', async () => {
    const c = await freshCerts();
    const nos = [c, ...Array.from({ length: 998 }, (_, i) => `NSM-26-ZZZZ-${String(i).padStart(4, '0')}`), 'garbage'];
    const r = await partnerCheck(nos);
    expect(r.status).toBe(200);
    expect(r.body.results).toHaveLength(1000);
    expect(r.body.results[0]).toMatchObject({ certNo: c, valid: true });
    expect(r.body.results[999]).toMatchObject({ status: 'INVALID_NUMBER', valid: false });
    expect(JSON.stringify(r.body)).not.toMatch(/\+91|phone|candidate/); // no personal details leak through the API
  });
  it('a portal over its budget is slowed down; others are unaffected', async () => {
    const stamp = Date.now();
    for (const [id, per] of [[`greedy-${stamp}`, 1500], [`polite-${stamp}`, 1500]] as const) {
      await call('POST', `${URLS.verify}/admin/partners`, { headers: INTERNAL, body: { id, name: id, apiKey: `pk_${id}_0123456789abcdefgh`, perMinute: per } });
    }
    const nos = Array.from({ length: 1000 }, (_, i) => `NSM-26-YYYY-${String(i).padStart(4, '0')}`);
    expect((await partnerCheck(nos, `pk_greedy-${stamp}_0123456789abcdefgh`)).status).toBe(200);
    const over = await partnerCheck(nos, `pk_greedy-${stamp}_0123456789abcdefgh`);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await partnerCheck(nos.slice(0, 200), `pk_polite-${stamp}_0123456789abcdefgh`)).status).toBe(200);
    expect((await call('GET', `${URLS.verify}/verify/NSM-26-AAAA-AAAA`)).status).toBe(404); // public page unaffected
  });
  it('rejects bad keys and oversized requests', async () => {
    expect((await partnerCheck(['NSM-26-AAAA-AAAA'], 'pk_wrong')).status).toBe(401);
    expect((await partnerCheck(Array.from({ length: 1001 }, () => 'NSM-26-AAAA-AAAA'))).status).toBe(400);
  });
});

describe('moment 11: verification data lost and rebuilt', () => {
  it('rebuilds from the event log with exactly the same answers', async () => {
    const before = (await call('GET', `${URLS.verify}/admin/state-hash`, { headers: INTERNAL })).body;
    await q('verify', 'delete from cert_status');                      // the data behind verification is gone
    expect((await call('GET', `${URLS.verify}/admin/state-hash`, { headers: INTERNAL })).body.count).toBe(0);
    const after = (await call('POST', `${URLS.verify}/admin/rebuild`, { headers: INTERNAL })).body;
    expect(after.count).toBe(before.count);
    expect(after.hash).toBe(before.hash);
  });
});

describe('never: a cancelled or replaced certificate showing as genuine', () => {
  it('late, duplicate and out-of-order events cannot roll a revocation back', async () => {
    const { db, pool } = createDb(`${process.env.PG_BASE_URL ?? 'postgres://postgres@localhost:5432'}/skillpass_verify`, 2);
    const certNo = `NSM-26-ORDR-${String(Date.now()).slice(-4)}`;
    const base = { certNo, name: 'Test Person', courseId: 'X', courseName: 'X', issuedAt: new Date().toISOString() };
    const issued = makeEvent({ type: 'CertificateIssued', aggregateType: 'certificate', aggregateId: certNo, aggregateVersion: 1, traceId: 't', payload: { ...base, status: 'VALID' } });
    const revoked = makeEvent({ type: 'CertificateRevoked', aggregateType: 'certificate', aggregateId: certNo, aggregateVersion: 2, traceId: 't', payload: { ...base, status: 'REVOKED' } });
    await applyCertEvent(db, revoked);   // arrives first
    await applyCertEvent(db, issued);    // late
    await applyCertEvent(db, issued);    // and duplicated
    const [row] = await q('verify', 'select status, version from cert_status where cert_no = $1', [certNo]);
    expect(row).toEqual({ status: 'REVOKED', version: 2 });
    await q('verify', 'delete from cert_status where cert_no = $1', [certNo]); // synthetic row: not in the event log
    await pool.end();
  });
});

describe.runIf(isNative)('resilience: verification with its dependencies down', () => {
  it('keeps answering when the Redis cache dies', async () => {
    const c = await freshCerts();
    execSync('redis-cli -p 6379 shutdown nosave || true', { stdio: 'ignore' });
    try {
      const r = await call('GET', `${URLS.verify}/verify/${c}`);
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('VALID');
      expect((await partnerCheck([c])).status).toBe(200);  // rate limiter falls back to in-memory insurance limiter
    } finally {
      execSync('redis-server --port 6379 --daemonize yes --save "" --appendonly no', { stdio: 'ignore' });
    }
  });
  it('the edge keeps answering when the verification API and projector are both down', async () => {
    const c = await freshCerts();
    stop('verify-api'); stop('verify-projector');
    await sleep(500);
    await expect(fetch(`${URLS.verify}/verify/${c}`)).rejects.toThrow();
    const r = await call('GET', `${URLS.edge}/v/${c}.json`);
    expect(r.body).toMatchObject({ certNo: c, valid: true, status: 'VALID' });
    // and a revocation during the outage still reaches the edge
    await call('POST', `${URLS.cert}/certificates/${c}/revoke`, { token: who.state(), body: { reason: 'during outage' } });
    await waitFor(async () => (await call('GET', `${URLS.edge}/v/${c}.json`)).body.status === 'REVOKED', 10000);
    startAll(); await waitHealthy(URLS.verify);
    await waitFor(async () => (await call('GET', `${URLS.verify}/verify/${c}`)).body.status === 'REVOKED', 30000);
  });
});

describe('never: strangers getting certificates or personal details', () => {
  it('download links cannot be forged; public answers mask the name and hold no phone', async () => {
    const c = await freshCerts();
    expect((await call('GET', `${URLS.cert}/certificates/${c}/pdf?t=123.abc`)).status).toBe(403);
    const [ev] = await q('cert', `select payload from events where aggregate_id = $1 and type = 'CertificateIssued'`, [c]);
    const pdf = await fetch(`${URLS.cert}${ev.payload.downloadPath}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    const pub = (await call('GET', `${URLS.verify}/verify/${c}`)).body;
    expect(pub.holder).toMatch(/\*/);
    expect(JSON.stringify(pub)).not.toMatch(/\+91/);
    expect((await call('GET', `${URLS.cert}/certificates/${c}`, { token: who.candidate('NOT-THE-OWNER') })).status).toBe(404);
  });
});
