import { sql } from 'drizzle-orm';
import { appendEvent, makeEvent, HttpError, type Tx, type Principal, EventTypes } from '@skillpass/shared';

export const STAGES = ['DISTRICT', 'QUALITY', 'STATE'] as const;
export type Stage = typeof STAGES[number];
export const STAGE_ROLE: Record<Stage, Principal['role']> = { DISTRICT: 'DISTRICT_OFFICER', QUALITY: 'QUALITY', STATE: 'STATE' };
export const QUORUM: Record<Stage, number> = { DISTRICT: Number(process.env.DISTRICT_QUORUM ?? 2), QUALITY: 1, STATE: 1 };
export const LARGE_BATCH = Number(process.env.LARGE_BATCH_SIZE ?? 50);
export const SLA_SECONDS = Number(process.env.STAGE_SLA_SECONDS ?? 48 * 3600);

export function nextStage(stage: Stage, candidateCount: number): Stage | null {
  if (stage === 'DISTRICT') return candidateCount > LARGE_BATCH ? 'QUALITY' : 'STATE';
  if (stage === 'QUALITY') return 'STATE';
  return null;
}

/** Emits an event for the batch and bumps its aggregate version — always in the caller's transaction. */
export async function emitBatchEvent(tx: Tx, batch: any, type: string, payload: object, traceId: string, actor: string) {
  const version = Number(batch.version) + 1;
  await tx.execute(sql`update batches set version = ${version}, updated_at = now() where id = ${batch.id}`);
  batch.version = version;
  await appendEvent(tx, makeEvent({ type, aggregateType: 'batch', aggregateId: batch.id, aggregateVersion: version, traceId, actor, payload }));
}

/** Who may sit in a district seat right now: the officer themself, or a colleague with an ACTIVE hand-over. */
export async function resolveSeat(tx: Tx, p: Principal, batchDistrict: string, onBehalfOf?: string): Promise<string> {
  if (!onBehalfOf || onBehalfOf === p.sub) {
    if (p.districtId !== batchDistrict) throw new HttpError(403, 'wrong_district', 'this batch is not in your district');
    return p.sub;
  }
  const r = await tx.execute(sql`
    select 1 from delegations where from_officer = ${onBehalfOf} and to_officer = ${p.sub} and from_district = ${batchDistrict}
      and revoked_at is null and starts_at <= now() and ends_at > now() limit 1`);
  if (r.rows.length === 0) throw new HttpError(403, 'no_active_delegation', `you have no active hand-over from ${onBehalfOf}`);
  return onBehalfOf;
}

export interface DecisionInput { decision: 'APPROVE' | 'REJECT' | 'SEND_BACK'; reason?: string; onBehalfOf?: string; expectedRound?: number }

/**
 * The heart of "two officers approve at the same moment → batch moves once".
 * 1. SELECT ... FOR UPDATE serialises all decisions on this batch.
 * 2. Unique (batch, stage, round, actor/seat) makes a double vote impossible even without the lock.
 * 3. Quorum is counted inside the lock, so exactly one transaction sees "quorum reached" and advances.
 */
export async function decide(tx: Tx, batchId: string, p: Principal, input: DecisionInput, traceId: string) {
  const res = await tx.execute(sql`select * from batches where id = ${batchId} for update`);
  const batch: any = res.rows[0];
  if (!batch) throw new HttpError(404, 'not_found', 'batch not found');
  if (batch.status !== 'IN_REVIEW') throw new HttpError(409, 'not_in_review', `batch is ${batch.status}`);
  const stage = batch.stage as Stage;
  if (STAGE_ROLE[stage] !== p.role) throw new HttpError(403, 'wrong_step', `batch is at ${stage} stage; your role is ${p.role}`);
  if (input.expectedRound !== undefined && input.expectedRound !== batch.round) throw new HttpError(409, 'stale', 'batch was resubmitted since you opened it');
  if (input.decision !== 'APPROVE' && !input.reason?.trim()) throw new HttpError(400, 'reason_required', 'a reason is required to reject or send back');

  const seat = stage === 'DISTRICT' ? await resolveSeat(tx, p, batch.district_id, input.onBehalfOf) : p.sub;
  try {
    await tx.execute(sql`insert into approvals (batch_id, stage, round, acted_by, on_behalf_of, decision, reason)
      values (${batchId}, ${stage}, ${batch.round}, ${p.sub}, ${seat}, ${input.decision}, ${input.reason ?? null})`);
  } catch (e: any) {
    if (e.code === '23505') throw new HttpError(409, 'already_decided', 'you (or this seat) already decided at this stage');
    throw e;
  }
  const actor = seat === p.sub ? p.sub : `${p.sub} for ${seat}`;

  if (input.decision === 'REJECT') {
    await tx.execute(sql`update batches set status = 'REJECTED', stage = null, due_at = null where id = ${batchId}`);
    await emitBatchEvent(tx, batch, EventTypes.BatchRejected, { batchId, stage, reason: input.reason }, traceId, actor);
    return { status: 'REJECTED' };
  }
  if (input.decision === 'SEND_BACK') {
    await tx.execute(sql`update batches set status = 'SENT_BACK', stage = null, due_at = null where id = ${batchId}`);
    await emitBatchEvent(tx, batch, EventTypes.BatchSentBack, { batchId, stage, reason: input.reason }, traceId, actor);
    return { status: 'SENT_BACK' };
  }

  const count = await tx.execute(sql`select count(*)::int as n from approvals where batch_id = ${batchId} and stage = ${stage} and round = ${batch.round} and decision = 'APPROVE'`);
  const approvalsSoFar = (count.rows[0] as any).n as number;
  if (approvalsSoFar < QUORUM[stage]) return { status: 'IN_REVIEW', stage, approvals: approvalsSoFar, needed: QUORUM[stage] };

  const cands = await tx.execute(sql`select * from candidates where batch_id = ${batchId} order by id`);
  const next = nextStage(stage, cands.rows.length);
  if (next) {
    await tx.execute(sql`update batches set stage = ${next}, due_at = now() + make_interval(secs => ${SLA_SECONDS}), escalated_at = null where id = ${batchId}`);
    await emitBatchEvent(tx, batch, EventTypes.BatchStageAdvanced, { batchId, from: stage, to: next }, traceId, actor);
    return { status: 'IN_REVIEW', stage: next };
  }
  // final approval → hand off to certificate service (asynchronously, via outbox)
  await tx.execute(sql`update batches set status = 'APPROVED', stage = null, due_at = null where id = ${batchId}`);
  const rv: any = (await tx.execute(sql`select r.version, c.name as course_name from rule_versions r join courses c on c.id = r.course_id where r.id = ${batch.rule_version_id}`)).rows[0];
  const qualifying = cands.rows.filter((c: any) => c.qualifies).map((c: any) => ({
    candidateRef: c.candidate_ref, name: c.name, phone: c.phone, attendancePct: c.attendance_pct, marks: c.marks,
    override: c.override_reason ? { reason: c.override_reason, by: c.override_by } : null,
  }));
  await emitBatchEvent(tx, batch, EventTypes.BatchApproved, {
    batchId, courseId: batch.course_id, courseName: rv.course_name, centreId: batch.centre_id, districtId: batch.district_id,
    ruleVersion: rv.version, ruleVersionId: batch.rule_version_id, candidates: qualifying,
  }, traceId, actor);
  return { status: 'APPROVED', certificatesRequested: qualifying.length };
}
