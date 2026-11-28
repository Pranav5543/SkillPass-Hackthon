import { sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import type { Db, DbOrTx } from './db.ts';
import type { EventEnvelope } from './events.ts';
import { logger } from './logger.ts';
import { loop } from './loop.ts';

/** Must be called inside the same transaction as the state change it describes. */
export async function appendEvent(tx: DbOrTx, e: EventEnvelope) {
  await tx.execute(sql`
    insert into events (event_id, type, aggregate_type, aggregate_id, aggregate_version, payload, trace_id, actor, occurred_at)
    values (${e.eventId}, ${e.type}, ${e.aggregateType}, ${e.aggregateId}, ${e.aggregateVersion},
            ${JSON.stringify(e.payload)}::jsonb, ${e.traceId}, ${e.actor ?? null}, ${e.occurredAt})`);
}

export function rowToEnvelope(r: any): EventEnvelope {
  return {
    eventId: r.event_id, type: r.type, aggregateType: r.aggregate_type, aggregateId: r.aggregate_id,
    aggregateVersion: Number(r.aggregate_version), payload: r.payload, traceId: r.trace_id, actor: r.actor,
    occurredAt: new Date(r.occurred_at).toISOString(),
  };
}

/**
 * Outbox relay: moves committed events to the broker.
 * - FOR UPDATE SKIP LOCKED: any number of relay instances can run safely.
 * - If we crash after XADD but before marking published, the event is sent again:
 *   at-least-once delivery, made exactly-once by consumers' inbox.
 */
export function startOutboxRelay(opts: { db: Db; redis: Redis; stream: string; intervalMs?: number }) {
  const { db, redis, stream } = opts;
  return loop('outbox-relay', opts.intervalMs ?? 200, async () => {
    let moved = 0;
    await db.transaction(async (tx) => {
      const res = await tx.execute(sql`
        select * from events where published_at is null order by id limit 200 for update skip locked`);
      if (res.rows.length === 0) return;
      const pipe = redis.pipeline();
      for (const r of res.rows) pipe.xadd(stream, 'MAXLEN', '~', '1000000', '*', 'event', JSON.stringify(rowToEnvelope(r)));
      const out = await pipe.exec();
      if (out?.some(([err]) => err)) throw new Error('broker write failed');
      const ids = res.rows.map((r: any) => Number(r.id));
      await tx.execute(sql`update events set published_at = now() where id = any(${sql.raw(`array[${ids.join(',')}]::bigint[]`)})`);
      moved = ids.length;
    });
    if (moved) logger.debug({ stream, moved }, 'outbox relayed');
    return moved > 0;
  });
}
