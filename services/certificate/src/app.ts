import fs from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createApp, errorHandler, ah, HttpError, requireAuth, requireInternal, principal, traceId, appendEvent, makeEvent, EventTypes, rowToEnvelope, checkHmacToken, hmacToken, type Db } from '@skillpass/shared';
import { issueCertificate, newCertNo, type IssuerCtx } from './issuer.ts';

/** A candidate owns a certificate issued to the phone they proved with an SMS code (or, for service tokens, their candidate ref). */
const ownsCertificate = (p: { sub: string; phone?: string }, c: any) => (p.phone ? c.phone === p.phone : c.candidate_ref === p.sub);

export function buildApp(db: Db, ctx: IssuerCtx) {
  const app = createApp();

  app.get('/.well-known/issuer.json', (_req, res) => res.json(ctx.keys.publicJwk));

  const lockCert = async (tx: any, certNo: string) => {
    const c: any = (await tx.execute(sql`select * from certificates where cert_no = ${certNo} for update`)).rows[0];
    if (!c) throw new HttpError(404, 'not_found', 'certificate not found');
    return c;
  };

  /** State office cancels a certificate. Verification and partners learn via CertificateRevoked. */
  app.post('/certificates/:certNo/revoke', requireAuth('STATE'), ah(async (req, res) => {
    const { reason } = z.object({ reason: z.string().min(5) }).parse(req.body);
    const out = await db.transaction(async (tx) => {
      const c = await lockCert(tx, req.params.certNo);
      if (c.status !== 'VALID') throw new HttpError(409, 'not_valid', `certificate is already ${c.status}`);
      const version = c.version + 1;
      await tx.execute(sql`update certificates set status = 'REVOKED', revoke_reason = ${reason}, version = ${version} where id = ${c.id}`);
      await appendEvent(tx, makeEvent({ type: EventTypes.CertificateRevoked, aggregateType: 'certificate', aggregateId: c.cert_no, aggregateVersion: version, traceId: traceId(req), actor: principal(req).sub,
        payload: { certNo: c.cert_no, status: 'REVOKED', reason, revokedAt: new Date().toISOString(), courseId: c.course_id, courseName: c.course_name, name: c.name, issuedAt: c.issued_at } }));
      return { certNo: c.cert_no, status: 'REVOKED' };
    });
    res.json(out);
  }));

  /** Candidate asks for a name fix. */
  app.post('/certificates/:certNo/corrections', requireAuth('CANDIDATE'), ah(async (req, res) => {
    const b = z.object({ name: z.string().trim().min(2).max(100).regex(/^[\p{L} .'-]+$/u), reason: z.string().min(5).max(500) }).parse(req.body);
    const c: any = (await db.execute(sql`select * from certificates where cert_no = ${req.params.certNo}`)).rows[0];
    // Same answer for "not found" and "not yours" so the endpoint can't be used to probe numbers.
    if (!c || !ownsCertificate(principal(req), c)) throw new HttpError(404, 'not_found', 'certificate not found');
    if (c.status !== 'VALID') throw new HttpError(409, 'not_valid', `certificate is ${c.status}`);
    const row = await db.transaction(async (tx) => {
      const r: any = (await tx.execute(sql`insert into corrections (cert_no, requested_name, reason, requested_by) values (${c.cert_no}, ${b.name}, ${b.reason}, ${principal(req).sub}) returning *`)).rows[0];
      await appendEvent(tx, makeEvent({ type: EventTypes.CorrectionRequested, aggregateType: 'correction', aggregateId: r.id, aggregateVersion: 1, traceId: traceId(req), actor: principal(req).sub, payload: { correctionId: r.id, certNo: c.cert_no, from: c.name, to: b.name } }));
      return r;
    });
    res.status(201).json(row);
  }));

  app.get('/corrections', requireAuth('STATE'), ah(async (_req, res) => res.json((await db.execute(sql`select * from corrections where status = 'PENDING' order by created_at`)).rows)));

  /** Approve → old certificate REPLACED (points to new), new certificate VALID. One transaction, nothing lost. */
  app.post('/corrections/:id/decision', requireAuth('STATE'), ah(async (req, res) => {
    const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), reason: z.string().max(500).optional() }).parse(req.body);
    const out = await db.transaction(async (tx) => {
      const corr: any = (await tx.execute(sql`select * from corrections where id = ${req.params.id} for update`)).rows[0];
      if (!corr) throw new HttpError(404, 'not_found', 'correction not found');
      if (corr.status !== 'PENDING') throw new HttpError(409, 'already_decided', `correction is ${corr.status}`);
      const actor = principal(req).sub;
      if (b.decision === 'REJECT') {
        await tx.execute(sql`update corrections set status = 'REJECTED', decided_by = ${actor}, decision_reason = ${b.reason ?? null}, decided_at = now() where id = ${corr.id}`);
        await appendEvent(tx, makeEvent({ type: EventTypes.CorrectionRejected, aggregateType: 'correction', aggregateId: corr.id, aggregateVersion: 2, traceId: traceId(req), actor, payload: { correctionId: corr.id, reason: b.reason } }));
        return { status: 'REJECTED' };
      }
      const old = await lockCert(tx, corr.cert_no);
      if (old.status !== 'VALID') throw new HttpError(409, 'not_valid', `certificate is ${old.status}`);
      const newNo = newCertNo();
      const v = old.version + 1;
      // order matters: retire the old one first so "one VALID per candidate+course" holds at every instant
      await tx.execute(sql`update certificates set status = 'REPLACED', replaced_by = ${newNo}, version = ${v} where id = ${old.id}`);
      await appendEvent(tx, makeEvent({ type: EventTypes.CertificateReplaced, aggregateType: 'certificate', aggregateId: old.cert_no, aggregateVersion: v, traceId: traceId(req), actor,
        payload: { certNo: old.cert_no, status: 'REPLACED', replacedBy: newNo, correctionId: corr.id, courseId: old.course_id, courseName: old.course_name, name: old.name, issuedAt: old.issued_at } }));
      await issueCertificate(tx, ctx, { certNo: newNo, issueKey: `correction:${corr.id}`, batchId: old.batch_id, candidateRef: old.candidate_ref, name: corr.requested_name, phone: old.phone,
        courseId: old.course_id, courseName: old.course_name, ruleVersion: old.rule_version, override: old.override, replaces: old.cert_no }, traceId(req), actor);
      await tx.execute(sql`update corrections set status = 'APPROVED', decided_by = ${actor}, decided_at = now(), new_cert_no = ${newNo} where id = ${corr.id}`);
      return { status: 'APPROVED', oldCertNo: old.cert_no, newCertNo: newNo };
    });
    res.json(out);
  }));

  /** Download: needs the signed link that was sent to the candidate's phone. In production → pre-signed S3/CDN URL. */
  app.get('/certificates/:certNo/pdf', ah(async (req, res) => {
    const { certNo } = req.params;
    if (!checkHmacToken(certNo, String(req.query.t ?? ''), ctx.downloadSecret)) throw new HttpError(403, 'invalid_link', 'link is invalid or expired');
    const file = path.join(ctx.storageDir, 'certificates', `${certNo}.pdf`);
    if (!/^NSM-[0-9A-Z-]+$/.test(certNo) || !fs.existsSync(file)) throw new HttpError(404, 'not_found', 'certificate not found');
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('cache-control', 'private, max-age=3600');
    fs.createReadStream(file).pipe(res);
  }));

  /** State office: search/list certificates (by batch, number or name). */
  app.get('/certificates', requireAuth('STATE'), ah(async (req, res) => {
    const batchId = req.query.batchId ? String(req.query.batchId) : null;
    const search = req.query.q ? `%${String(req.query.q).trim()}%` : null;
    const r = await db.execute(sql`select cert_no, candidate_ref, name, course_id, course_name, batch_id, status, replaced_by, replaces, rule_version, override, issued_at
      from certificates where true ${batchId ? sql`and batch_id = ${batchId}` : sql``}
      ${search ? sql`and (cert_no ilike ${search} or name ilike ${search} or candidate_ref ilike ${search})` : sql``}
      order by issued_at desc limit 100`);
    res.json(r.rows);
  }));

  const publicBase = process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080/api/cert';
  /** Candidate (logged in with phone + SMS code): every certificate issued to that phone number. */
  app.get('/my/certificates', requireAuth('CANDIDATE'), ah(async (req, res) => {
    const phone = principal(req).phone ?? '';
    const certs = (await db.execute(sql`select cert_no, name, course_id, course_name, status, replaced_by, replaces, issued_at, qr from certificates where phone = ${phone} order by issued_at desc`)).rows as any[];
    const corrections = (await db.execute(sql`select c.* from corrections c join certificates x on x.cert_no = c.cert_no where x.phone = ${phone} order by c.created_at desc`)).rows;
    res.json({
      phone,
      certificates: certs.map((c) => ({ ...c, qr: undefined,
        downloadUrl: `${publicBase}/certificates/${c.cert_no}/pdf?t=${hmacToken(c.cert_no, ctx.downloadSecret, 3600)}`,
        verifyUrl: `${ctx.verifyUrl}#${c.qr}` })),
      corrections,
    });
  }));

  if (process.env.DEMO_MODE === 'true') {
    app.get('/dev/candidates', ah(async (_req, res) => {
      res.json((await db.execute(sql`select distinct on (candidate_ref) candidate_ref, name, course_name, issued_at from certificates order by candidate_ref, issued_at desc limit 200`)).rows
        .sort((a: any, b: any) => +new Date(b.issued_at) - +new Date(a.issued_at)).slice(0, 30));
    }));
  }

  app.get('/certificates/:certNo', requireAuth('STATE', 'CANDIDATE'), ah(async (req, res) => {
    const c: any = (await db.execute(sql`select * from certificates where cert_no = ${req.params.certNo}`)).rows[0];
    const p = principal(req);
    if (!c || (p.role === 'CANDIDATE' && !ownsCertificate(p, c))) throw new HttpError(404, 'not_found', 'certificate not found');
    const history = (await db.execute(sql`select * from events where aggregate_id = ${c.cert_no} order by id`)).rows.map(rowToEnvelope);
    res.json({ ...c, history });
  }));

  app.get('/batches/:batchId/issuance', requireAuth('STATE', 'CENTRE'), ah(async (req, res) => {
    const r = await db.execute(sql`select status, count(*)::int as n from issuance_jobs where batch_id = ${req.params.batchId} group by status`);
    res.json(Object.fromEntries(r.rows.map((x: any) => [x.status, x.n])));
  }));

  /** The system's own record of what happened, for rebuilding read models (moment 11). */
  app.get('/internal/events', requireInternal, ah(async (req, res) => {
    const after = Number(req.query.after ?? 0), limit = Math.min(Number(req.query.limit ?? 1000), 5000);
    const r = await db.execute(sql`select * from events where id > ${after} and aggregate_type = 'certificate' order by id limit ${limit}`);
    res.json({ events: r.rows.map(rowToEnvelope), nextAfter: r.rows.length ? Number((r.rows.at(-1) as any).id) : after });
  }));

  app.use(errorHandler);
  return app;
}
