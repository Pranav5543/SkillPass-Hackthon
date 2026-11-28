import { sql } from 'drizzle-orm';
import { loop, logger, EventTypes, type Db, type EventEnvelope, type Tx } from '@skillpass/shared';
import { issueCertificate, newCertNo, type IssuerCtx } from './issuer.ts';

/** BatchApproved → one issuance job per qualifying candidate. Re-delivery is harmless (inbox + ON CONFLICT). */
export async function onBatchEvent(e: EventEnvelope, tx: Tx | null) {
  if (e.type !== EventTypes.BatchApproved || !tx) return;
  const p = e.payload;
  for (const c of p.candidates) {
    const job = { ...c, courseId: p.courseId, courseName: p.courseName, ruleVersion: p.ruleVersion, batchId: p.batchId };
    await tx.execute(sql`insert into issuance_jobs (issue_key, cert_no, batch_id, payload, trace_id)
      values (${`batch:${p.batchId}:${c.candidateRef}`}, ${newCertNo()}, ${p.batchId}, ${JSON.stringify(job)}::jsonb, ${e.traceId})
      on conflict (issue_key) do nothing`);
  }
  logger.info({ traceId: e.traceId, batchId: p.batchId, jobs: p.candidates.length }, 'issuance jobs queued');
}

let issuedByThisProcess = 0;
const crashAfter = Number(process.env.CRASH_AFTER ?? 0); // test hook: die mid-transaction after N certificates

/**
 * Issuance worker. Claim → issue → mark done, all in ONE transaction:
 * either the certificate, its event and the job's DONE status all exist, or none do.
 */
export function startIssuanceWorker(db: Db, ctx: IssuerCtx, id: number) {
  return loop(`issuer-${id}`, 300, async () => {
    return db.transaction(async (tx) => {
      const r = await tx.execute(sql`select * from issuance_jobs where status = 'PENDING' order by id limit 1 for update skip locked`);
      const job: any = r.rows[0];
      if (!job) return false;
      const p = job.payload;
      await tx.execute(sql`update issuance_jobs set attempts = attempts + 1 where id = ${job.id}`);
      try {
        await tx.transaction(async (sp) => { // savepoint: a duplicate-certificate violation must not lose the job update
          await issueCertificate(sp, ctx, {
            certNo: job.cert_no, issueKey: job.issue_key, batchId: job.batch_id, candidateRef: p.candidateRef, name: p.name, phone: p.phone,
            courseId: p.courseId, courseName: p.courseName, ruleVersion: p.ruleVersion, override: p.override,
          }, job.trace_id, 'system:issuer');
        });
        await tx.execute(sql`update issuance_jobs set status = 'DONE', done_at = now() where id = ${job.id}`);
      } catch (e: any) {
        if (e.code === '23505' && String(e.constraint ?? e.detail).includes('one_valid_cert_per_course')) {
          await tx.execute(sql`update issuance_jobs set status = 'SKIPPED', note = 'candidate already holds a valid certificate for this course', done_at = now() where id = ${job.id}`);
          logger.warn({ traceId: job.trace_id, candidateRef: p.candidateRef }, 'skipped: already certified for course');
        } else throw e;
      }
      issuedByThisProcess++;
      if (crashAfter && issuedByThisProcess >= crashAfter) {
        logger.error({ issuedByThisProcess }, 'CRASH_AFTER reached: simulating hard crash mid-transaction');
        process.exit(137);
      }
      return true;
    });
  });
}
