import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createApp, errorHandler, ah, HttpError, requireAuth, principal, traceId, appendEvent, makeEvent, EventTypes, rowToEnvelope, signToken, type Db } from '@skillpass/shared';
import { criteriaSchema, validateCriteria, evaluate, type Criteria } from './rules.ts';
import { parseCandidatesCsv } from './upload.ts';
import { decide, emitBatchEvent, SLA_SECONDS } from './workflow.ts';

export function buildApp(db: Db) {
  const app = createApp();

  const loadBatch = async (id: string) => {
    const b: any = (await db.execute(sql`select * from batches where id = ${id}`)).rows[0];
    if (!b) throw new HttpError(404, 'not_found', 'batch not found');
    return b;
  };
  const latestRule = async (tx: any, courseId: string) =>
    (await tx.execute(sql`select * from rule_versions where course_id = ${courseId} order by version desc limit 1`)).rows[0] as any;
  const assertOwnCentre = (b: any, req: any) => {
    if (principal(req).centreId !== b.centre_id) throw new HttpError(403, 'forbidden', 'not your centre\'s batch');
  };

  // ---------- dev/testing only (DEMO_MODE=true): hands out a token per role. OFF by default; real logins come from the identity service ----------
  if (process.env.DEMO_MODE === 'true') {
    app.get('/dev/session', (_req, res) => res.json({
      tokens: {
        centre: signToken({ sub: 'centre-CEN-001', role: 'CENTRE', centreId: 'CEN-001', districtId: 'DIST-HYD', name: 'Sunrise Skills Centre (Hyderabad)' }),
        officerA: signToken({ sub: 'officer-a', role: 'DISTRICT_OFFICER', districtId: 'DIST-HYD', name: 'Officer A (Hyderabad)' }),
        officerB: signToken({ sub: 'officer-b', role: 'DISTRICT_OFFICER', districtId: 'DIST-HYD', name: 'Officer B (Hyderabad)' }),
        officerC: signToken({ sub: 'officer-c', role: 'DISTRICT_OFFICER', districtId: 'DIST-WGL', name: 'Officer C (Warangal)' }),
        quality: signToken({ sub: 'quality-1', role: 'QUALITY', name: 'Quality Team' }),
        state: signToken({ sub: 'state-admin', role: 'STATE', name: 'State Office' }),
      },
      internalToken: process.env.INTERNAL_TOKEN ?? 'dev-internal-token',
      partnerKey: process.env.DEMO_PARTNER_KEY ?? 'pk_demo_jobportal_0123456789abcdef',
    }));
    app.get('/dev/candidate-token/:ref', (req, res) => res.json({ token: signToken({ sub: req.params.ref, role: 'CANDIDATE' }) }));
  }

  /** Batches visible to me: a centre sees its own; officers/quality/state see recent ones (their queues are /queue). */
  app.get('/batches', requireAuth(), ah(async (req, res) => {
    const p = principal(req);
    const r = await db.execute(sql`select b.*, r.version as rule_version,
        (select count(*) from candidates c where c.batch_id = b.id)::int as candidate_count,
        (select count(*) from candidates c where c.batch_id = b.id and c.qualifies)::int as qualifying_count
      from batches b left join rule_versions r on r.id = b.rule_version_id
      ${p.role === 'CENTRE' ? sql`where b.centre_id = ${p.centreId!}` : sql``}
      order by b.created_at desc limit 50`);
    res.json(r.rows);
  }));

  // ---------- course rules (state office) ----------
  app.get('/courses', ah(async (_req, res) => res.json((await db.execute(sql`select * from courses order by id`)).rows)));
  app.get('/courses/:id/rules', ah(async (req, res) =>
    res.json((await db.execute(sql`select * from rule_versions where course_id = ${req.params.id} order by version desc`)).rows)));

  app.post('/courses/:id/rules', requireAuth('STATE'), ah(async (req, res) => {
    const body = z.object({ criteria: criteriaSchema, description: z.string().max(500).optional() }).parse(req.body);
    try { validateCriteria(body.criteria); } catch (e) { throw new HttpError(400, 'invalid_rule', (e as Error).message); }
    const out = await db.transaction(async (tx) => {
      const prev = await latestRule(tx, req.params.id);
      if (!(await tx.execute(sql`select 1 from courses where id = ${req.params.id}`)).rows.length) throw new HttpError(404, 'not_found', 'course not found');
      const version = (prev?.version ?? 0) + 1;
      const row: any = (await tx.execute(sql`insert into rule_versions (course_id, version, criteria, description, created_by)
        values (${req.params.id}, ${version}, ${JSON.stringify(body.criteria)}::jsonb, ${body.description ?? null}, ${principal(req).sub}) returning *`)).rows[0];
      await appendEvent(tx, makeEvent({ type: EventTypes.RuleVersionPublished, aggregateType: 'course', aggregateId: req.params.id, aggregateVersion: version, traceId: traceId(req), actor: principal(req).sub, payload: { courseId: req.params.id, version, criteria: body.criteria } }));
      return row;
    });
    res.status(201).json(out);
  }));

  // ---------- batches (training centre) ----------
  app.post('/batches', requireAuth('CENTRE'), ah(async (req, res) => {
    const { courseId } = z.object({ courseId: z.string() }).parse(req.body);
    const p = principal(req);
    const row = (await db.execute(sql`insert into batches (centre_id, district_id, course_id) values (${p.centreId!}, ${p.districtId!}, ${courseId}) returning *`)).rows[0];
    res.status(201).json(row);
  }));

  /** Replace the batch's candidate list from CSV. All rows valid → saved in one transaction; else nothing saved. */
  app.put('/batches/:id/candidates', requireAuth('CENTRE'), ah(async (req, res) => {
    const b = await loadBatch(req.params.id);
    assertOwnCentre(b, req);
    if (!['DRAFT', 'SENT_BACK'].includes(b.status)) throw new HttpError(409, 'locked', `batch is ${b.status}; candidates can only change in DRAFT or SENT_BACK`);
    if (typeof req.body !== 'string') throw new HttpError(415, 'csv_required', 'send the spreadsheet as text/csv');
    const { rows, errors } = parseCandidatesCsv(req.body);
    if (errors.length) return res.status(422).json({ error: 'invalid_rows', saved: 0, errorCount: errors.length, errors });
    const result = await db.transaction(async (tx) => {
      const rule = await latestRule(tx, b.course_id);
      if (!rule) throw new HttpError(409, 'no_rule', 'course has no qualifying rule yet');
      await tx.execute(sql`delete from candidates where batch_id = ${b.id}`);
      let qualifying = 0;
      for (const r of rows) {
        const ev = evaluate(rule.criteria as Criteria, r);
        if (ev.qualifies) qualifying++;
        await tx.execute(sql`insert into candidates (batch_id, candidate_ref, name, phone, attendance_pct, marks, practical_passed, qualifies, reasons)
          values (${b.id}, ${r.candidateRef}, ${r.name}, ${r.phone}, ${r.attendancePct}, ${r.marks}, ${r.practicalPassed}, ${ev.qualifies}, ${JSON.stringify(ev.reasons)}::jsonb)`);
      }
      return { saved: rows.length, qualifying, previewRuleVersion: rule.version };
    });
    res.json(result);
  }));

  app.post('/batches/:id/submit', requireAuth('CENTRE'), ah(async (req, res) => {
    const out = await db.transaction(async (tx) => {
      const b: any = (await tx.execute(sql`select * from batches where id = ${req.params.id} for update`)).rows[0];
      if (!b) throw new HttpError(404, 'not_found', 'batch not found');
      assertOwnCentre(b, req);
      if (!['DRAFT', 'SENT_BACK'].includes(b.status)) throw new HttpError(409, 'invalid_state', `batch is ${b.status}`);
      const rule = await latestRule(tx, b.course_id);
      const cands = (await tx.execute(sql`select * from candidates where batch_id = ${b.id}`)).rows as any[];
      if (!cands.length) throw new HttpError(409, 'empty', 'upload candidates first');
      // Pin the rule version now and re-judge everyone with it: this is the rule the decision will show forever.
      for (const c of cands) {
        if (c.override_reason) continue;
        const ev = evaluate(rule.criteria, { attendancePct: c.attendance_pct, marks: c.marks, practicalPassed: c.practical_passed });
        await tx.execute(sql`update candidates set qualifies = ${ev.qualifies}, reasons = ${JSON.stringify(ev.reasons)}::jsonb where id = ${c.id}`);
      }
      await tx.execute(sql`update batches set status = 'IN_REVIEW', stage = 'DISTRICT', round = round + 1, rule_version_id = ${rule.id},
        due_at = now() + make_interval(secs => ${SLA_SECONDS}), escalated_at = null where id = ${b.id}`);
      await emitBatchEvent(tx, b, EventTypes.BatchSubmitted, { batchId: b.id, round: b.round + 1, ruleVersion: rule.version, candidates: cands.length }, traceId(req), principal(req).sub);
      return { status: 'IN_REVIEW', stage: 'DISTRICT', ruleVersion: rule.version };
    });
    res.json(out);
  }));

  // ---------- state override (with mandatory recorded reason) ----------
  app.post('/batches/:id/candidates/:ref/override', requireAuth('STATE'), ah(async (req, res) => {
    const { reason } = z.object({ reason: z.string().min(10) }).parse(req.body);
    await db.transaction(async (tx) => {
      const b: any = (await tx.execute(sql`select * from batches where id = ${req.params.id} for update`)).rows[0];
      if (!b || b.status !== 'IN_REVIEW' || b.stage !== 'STATE') throw new HttpError(409, 'invalid_state', 'overrides are made at the STATE stage');
      const r = await tx.execute(sql`update candidates set qualifies = true, override_reason = ${reason}, override_by = ${principal(req).sub}
        where batch_id = ${b.id} and candidate_ref = ${req.params.ref} returning id`);
      if (!r.rows.length) throw new HttpError(404, 'not_found', 'candidate not in batch');
      await emitBatchEvent(tx, b, 'CandidateOverridden', { batchId: b.id, candidateRef: req.params.ref, reason }, traceId(req), principal(req).sub);
    });
    res.json({ ok: true });
  }));

  // ---------- officer queues & decisions ----------
  app.get('/queue', requireAuth('DISTRICT_OFFICER', 'QUALITY', 'STATE'), ah(async (req, res) => {
    const p = principal(req);
    const stage = p.role === 'DISTRICT_OFFICER' ? 'DISTRICT' : p.role;
    const districts = p.role === 'DISTRICT_OFFICER'
      ? [p.districtId!, ...((await db.execute(sql`select from_district from delegations where to_officer = ${p.sub} and revoked_at is null and now() between starts_at and ends_at`)).rows as any[]).map((r) => r.from_district)]
      : null;
    const rows = await db.execute(sql`select b.*, (select count(*) from candidates c where c.batch_id = b.id)::int as candidate_count
      from batches b where status = 'IN_REVIEW' and stage = ${stage} ${districts ? sql`and district_id in ${districts}` : sql``} order by due_at`);
    res.json(rows.rows);
  }));

  app.post('/batches/:id/decision', requireAuth('DISTRICT_OFFICER', 'QUALITY', 'STATE'), ah(async (req, res) => {
    const input = z.object({ decision: z.enum(['APPROVE', 'REJECT', 'SEND_BACK']), reason: z.string().max(1000).optional(), onBehalfOf: z.string().optional(), expectedRound: z.number().int().optional() }).parse(req.body);
    const out = await db.transaction((tx) => decide(tx, req.params.id, principal(req), input, traceId(req)));
    res.json(out);
  }));

  app.post('/delegations', requireAuth('DISTRICT_OFFICER'), ah(async (req, res) => {
    const b = z.object({ toOfficer: z.string(), startsAt: z.coerce.date().optional(), endsAt: z.coerce.date() }).parse(req.body);
    const p = principal(req);
    if (b.toOfficer === p.sub) throw new HttpError(400, 'invalid', 'cannot delegate to yourself');
    const row = (await db.execute(sql`insert into delegations (from_officer, from_district, to_officer, starts_at, ends_at)
      values (${p.sub}, ${p.districtId!}, ${b.toOfficer}, ${(b.startsAt ?? new Date()).toISOString()}, ${b.endsAt.toISOString()}) returning *`)).rows[0];
    res.status(201).json(row);
  }));
  app.delete('/delegations/:id', requireAuth('DISTRICT_OFFICER'), ah(async (req, res) => {
    await db.execute(sql`update delegations set revoked_at = now() where id = ${Number(req.params.id)} and from_officer = ${principal(req).sub}`);
    res.json({ ok: true });
  }));

  // ---------- read models ----------
  app.get('/batches/:id', requireAuth(), ah(async (req, res) => {
    const b = await loadBatch(req.params.id);
    const p = principal(req);
    if (p.role === 'CENTRE' && p.centreId !== b.centre_id) throw new HttpError(403, 'forbidden', 'not your batch');
    const [cands, approvals, rule] = await Promise.all([
      db.execute(sql`select candidate_ref, name, attendance_pct, marks, practical_passed, qualifies, reasons, override_reason from candidates where batch_id = ${b.id} order by id`),
      db.execute(sql`select stage, round, acted_by, on_behalf_of, decision, reason, created_at from approvals where batch_id = ${b.id} order by id`),
      b.rule_version_id ? db.execute(sql`select version, criteria from rule_versions where id = ${b.rule_version_id}`) : Promise.resolve({ rows: [] }),
    ]);
    res.json({ ...b, rule: rule.rows[0] ?? null, candidates: cands.rows, approvals: approvals.rows });
  }));

  /** Full audit trail: every change to the batch, who made it, when, with which trace id. */
  app.get('/batches/:id/timeline', requireAuth(), ah(async (req, res) => {
    const r = await db.execute(sql`select * from events where aggregate_id = ${req.params.id} order by id`);
    res.json(r.rows.map(rowToEnvelope));
  }));

  app.get('/stuck', requireAuth('STATE'), ah(async (_req, res) => {
    res.json((await db.execute(sql`select id, district_id, stage, due_at, escalated_at from batches where status = 'IN_REVIEW' and due_at < now() order by due_at`)).rows);
  }));

  app.use(errorHandler);
  return app;
}
