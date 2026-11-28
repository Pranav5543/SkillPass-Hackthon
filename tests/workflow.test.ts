import { describe, it, expect } from 'vitest';
import { URLS, who, call, makeCsv } from './helpers.ts';

const newBatch = async (n = 10, course = 'RETAIL-201', centre = who.centre()) => {
  const b = await call('POST', `${URLS.batch}/batches`, { token: centre, body: { courseId: course } });
  await call('PUT', `${URLS.batch}/batches/${b.body.id}/candidates`, { token: centre, csv: makeCsv(n).csv });
  return b.body.id as string;
};

describe('moment 1: bad spreadsheet rows', () => {
  it('reports exactly what is wrong and saves nothing', async () => {
    const centre = who.centre();
    const b = await call('POST', `${URLS.batch}/batches`, { token: centre, body: { courseId: 'ELEC-101' } });
    const good = makeCsv(5).csv;
    const bad = `${good}\nBAD ROW,X,1,500,-3,maybe`;
    const r = await call('PUT', `${URLS.batch}/batches/${b.body.id}/candidates`, { token: centre, csv: bad });
    expect(r.status).toBe(422);
    expect(r.body.saved).toBe(0);
    expect(r.body.errors.every((e: any) => e.row === 7)).toBe(true);
    const after = await call('GET', `${URLS.batch}/batches/${b.body.id}`, { token: centre });
    expect(after.body.candidates).toHaveLength(0);
  });
});

describe('moment 2: rule changes are versioned', () => {
  it('a submitted batch keeps the rule it was judged by; new batches use the new rule', async () => {
    const before = await newBatch(5);
    await call('POST', `${URLS.batch}/batches/${before}/submit`, { token: who.centre() });
    const rules = (await call('GET', `${URLS.batch}/courses/RETAIL-201/rules`)).body;
    const pinned = (await call('GET', `${URLS.batch}/batches/${before}`, { token: who.state() })).body.rule.version;
    const nr = await call('POST', `${URLS.batch}/courses/RETAIL-201/rules`, { token: who.state(), body: { criteria: rules[0].criteria, description: 'test bump' } });
    expect(nr.body.version).toBe(rules[0].version + 1);
    const after = await newBatch(5);
    await call('POST', `${URLS.batch}/batches/${after}/submit`, { token: who.centre() });
    expect((await call('GET', `${URLS.batch}/batches/${before}`, { token: who.state() })).body.rule.version).toBe(pinned);
    expect((await call('GET', `${URLS.batch}/batches/${after}`, { token: who.state() })).body.rule.version).toBe(nr.body.version);
  });
  it('rule changes need no code: invalid rules are refused', async () => {
    const r = await call('POST', `${URLS.batch}/courses/RETAIL-201/rules`, { token: who.state(), body: { criteria: [{ id: 'x', label: 'bad rule', logic: { '>': [{ var: 'age' }, 1] } }] } });
    expect(r.status).toBe(400);
  });
});

describe('moment 3: simultaneous approvals', () => {
  it('two officers approving at once (with retries) moves the batch forward exactly once', async () => {
    const id = await newBatch(10);
    await call('POST', `${URLS.batch}/batches/${id}/submit`, { token: who.centre() });
    const a = who.officer('officer-a'), b = who.officer('officer-b');
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      call('POST', `${URLS.batch}/batches/${id}/decision`, { token: i % 2 ? a : b, body: { decision: 'APPROVE' } })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
    // the rest are refused: either "you already voted" (409) or, once the batch moved on, "not your step" (403)
    expect(results.filter((r) => r.status !== 200).every((r) => ['already_decided', 'wrong_step', 'not_in_review'].includes(r.body.error))).toBe(true);
    const timeline = (await call('GET', `${URLS.batch}/batches/${id}/timeline`, { token: who.state() })).body;
    expect(timeline.filter((e: any) => e.type === 'BatchStageAdvanced')).toHaveLength(1);
    expect((await call('GET', `${URLS.batch}/batches/${id}`, { token: who.state() })).body.stage).toBe('STATE');
  });
});

describe('never: acting at a step that is not yours', () => {
  it('blocks wrong role, wrong district, the centre itself, and a missing reason', async () => {
    const id = await newBatch(5);
    await call('POST', `${URLS.batch}/batches/${id}/submit`, { token: who.centre() });
    const d = `${URLS.batch}/batches/${id}/decision`;
    expect((await call('POST', d, { token: who.state(), body: { decision: 'APPROVE' } })).status).toBe(403);   // state can't skip district
    expect((await call('POST', d, { token: who.quality(), body: { decision: 'APPROVE' } })).status).toBe(403);
    expect((await call('POST', d, { token: who.centre(), body: { decision: 'APPROVE' } })).status).toBe(403);
    expect((await call('POST', d, { token: who.officer('officer-x', 'DIST-WGL'), body: { decision: 'APPROVE' } })).status).toBe(403);
    expect((await call('POST', d, { token: who.officer('officer-a'), body: { decision: 'REJECT' } })).status).toBe(400);
    expect((await call('POST', d, { token: 'forged.token.value', body: { decision: 'APPROVE' } })).status).toBe(401);
  });
  it('another centre cannot see or change the batch', async () => {
    const id = await newBatch(5);
    const other = who.centre('CEN-999');
    expect((await call('GET', `${URLS.batch}/batches/${id}`, { token: other })).status).toBe(403);
    expect((await call('PUT', `${URLS.batch}/batches/${id}/candidates`, { token: other, csv: makeCsv(2).csv })).status).toBe(403);
  });
});

describe('moment 9 + never: hand-over between officers', () => {
  it('an active hand-over lets a colleague act; one seat cannot be used twice; an ended hand-over is refused', async () => {
    const id = await newBatch(5);
    await call('POST', `${URLS.batch}/batches/${id}/submit`, { token: who.centre() });
    const onLeave = `officer-leave-${Date.now()}`;
    const colleague = who.officer('officer-colleague', 'DIST-WGL'); // from another district
    const dlg = await call('POST', `${URLS.batch}/delegations`, { token: who.officer(onLeave), body: { toOfficer: 'officer-colleague', endsAt: new Date(Date.now() + 3600_000).toISOString() } });
    expect(dlg.status).toBe(201);
    const q = await call('GET', `${URLS.batch}/queue`, { token: colleague });
    expect(q.body.some((b: any) => b.id === id)).toBe(true); // the queue moved to the colleague
    const d = `${URLS.batch}/batches/${id}/decision`;
    expect((await call('POST', d, { token: colleague, body: { decision: 'APPROVE', onBehalfOf: onLeave } })).status).toBe(200);
    expect((await call('POST', d, { token: who.officer(onLeave), body: { decision: 'APPROVE' } })).status).toBe(409); // seat already used
    await call('DELETE', `${URLS.batch}/delegations/${dlg.body.id}`, { token: who.officer(onLeave) });
    const id2 = await newBatch(5);
    await call('POST', `${URLS.batch}/batches/${id2}/submit`, { token: who.centre() });
    const r = await call('POST', `${URLS.batch}/batches/${id2}/decision`, { token: colleague, body: { decision: 'APPROVE', onBehalfOf: onLeave } });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('no_active_delegation');
  });
});

describe('send back and resubmit', () => {
  it('old approvals never count for the new round', async () => {
    const id = await newBatch(5);
    await call('POST', `${URLS.batch}/batches/${id}/submit`, { token: who.centre() });
    const d = `${URLS.batch}/batches/${id}/decision`;
    await call('POST', d, { token: who.officer('officer-a'), body: { decision: 'APPROVE' } });
    expect((await call('POST', d, { token: who.officer('officer-b'), body: { decision: 'SEND_BACK', reason: 'marks column looks wrong' } })).body.status).toBe('SENT_BACK');
    await call('PUT', `${URLS.batch}/batches/${id}/candidates`, { token: who.centre(), csv: makeCsv(5).csv });
    await call('POST', `${URLS.batch}/batches/${id}/submit`, { token: who.centre() });
    const r = await call('POST', d, { token: who.officer('officer-c'), body: { decision: 'APPROVE' } });
    expect(r.body).toMatchObject({ stage: 'DISTRICT', approvals: 1, needed: 2 });
  });
});
