import { sql } from 'drizzle-orm';
import { loop, logger, EventTypes, type Db } from '@skillpass/shared';
import { emitBatchEvent } from './workflow.ts';

/** Nothing sits past its deadline unnoticed: overdue batches raise BatchEscalated (safe with many instances). */
export function startSlaEscalator(db: Db, intervalMs = 2000) {
  return loop('sla-escalator', intervalMs, async () => {
    let n = 0;
    await db.transaction(async (tx) => {
      const r = await tx.execute(sql`select * from batches where status = 'IN_REVIEW' and due_at < now() and escalated_at is null
        order by due_at limit 50 for update skip locked`);
      for (const b of r.rows as any[]) {
        await tx.execute(sql`update batches set escalated_at = now() where id = ${b.id}`);
        await emitBatchEvent(tx, b, EventTypes.BatchEscalated, { batchId: b.id, stage: b.stage, districtId: b.district_id, dueAt: b.due_at, escalateTo: b.stage === 'DISTRICT' ? 'DISTRICT_HEAD' : 'STATE' }, `sla-${b.id}`, 'system:sla');
        logger.warn({ batchId: b.id, stage: b.stage }, 'batch escalated: past its deadline');
        n++;
      }
    });
    return n > 0;
  });
}
