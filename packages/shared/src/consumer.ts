import { sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import type { Db, Tx } from './db.ts';
import type { EventEnvelope } from './events.ts';
import { logger } from './logger.ts';
import { loop, type LoopHandle } from './loop.ts';

export type Handler = (e: EventEnvelope, tx: Tx | null) => Promise<void>;

interface ConsumerOpts {
  redis: Redis;            // dedicated connection (XREADGROUP blocks)
  stream: string;
  group: string;           // one group per consuming service
  consumer: string;        // unique per instance (hostname/pid)
  db?: Db;                 // if given, handler runs in a tx with inbox de-duplication
  handler: Handler;
  afterCommit?: (e: EventEnvelope) => Promise<void>; // e.g. cache invalidation: only after the DB change is visible
  maxAttempts?: number;    // after this, message goes to <stream>.dlq
  claimIdleMs?: number;    // messages unacked this long (crashed instance) are taken over
}

/**
 * Redis Streams consumer-group worker.
 * - At-least-once: a message is acked only after the handler's transaction commits.
 * - Exactly-once effect: inbox row (event_id PK) inserted in the same transaction.
 * - Crash safety: XAUTOCLAIM takes over messages a dead instance left pending.
 * - Poison messages: after maxAttempts they are parked in a DLQ stream, not retried forever.
 */
export function startConsumer(o: ConsumerOpts): LoopHandle {
  const maxAttempts = o.maxAttempts ?? 5;
  const claimIdleMs = o.claimIdleMs ?? 15000;
  let ready = false;

  const processOne = async (id: string, fields: string[]) => {
    const raw = fields[fields.indexOf('event') + 1];
    let evt: EventEnvelope;
    try { evt = JSON.parse(raw); } catch { await o.redis.xack(o.stream, o.group, id); return; }
    const log = logger.child({ traceId: evt.traceId, eventId: evt.eventId, type: evt.type, group: o.group });
    try {
      if (o.db) {
        await o.db.transaction(async (tx) => {
          const ins = await tx.execute(sql`insert into inbox (event_id, type) values (${evt.eventId}, ${evt.type}) on conflict do nothing returning event_id`);
          if (ins.rows.length === 0) { log.info('duplicate event ignored'); return; }
          await o.handler(evt, tx);
        });
      } else {
        await o.handler(evt, null);
      }
      if (o.afterCommit) await o.afterCommit(evt);
      await o.redis.xack(o.stream, o.group, id);
    } catch (err) {
      const pending: any = await o.redis.xpending(o.stream, o.group, '-', '+', 1, o.consumer).catch(() => []);
      const deliveries = pending?.find?.((p: any) => p[0] === id)?.[3] ?? 1;
      log.warn({ err: (err as Error).message, deliveries }, 'handler failed; will retry');
      if (deliveries >= maxAttempts) {
        await o.redis.xadd(`${o.stream}.dlq`, '*', 'event', raw, 'group', o.group, 'error', String((err as Error).message));
        await o.redis.xack(o.stream, o.group, id);
        log.error('moved to dead-letter stream');
      }
    }
  };

  return loop(`consumer:${o.group}`, 100, async () => {
    if (!ready) {
      await o.redis.xgroup('CREATE', o.stream, o.group, '0', 'MKSTREAM').catch((e: Error) => {
        if (!e.message.includes('BUSYGROUP')) throw e;
      });
      ready = true;
    }
    // 1. take over messages abandoned by crashed instances (or our own failed ones)
    const claimed: any = await o.redis.xautoclaim(o.stream, o.group, o.consumer, claimIdleMs, '0-0', 'COUNT', 50);
    for (const [id, fields] of claimed?.[1] ?? []) if (fields) await processOne(id, fields);
    // 2. new messages
    const res: any = await o.redis.xreadgroup('GROUP', o.group, o.consumer, 'COUNT', 50, 'BLOCK', 1000, 'STREAMS', o.stream, '>');
    if (!res) return false;
    for (const [id, fields] of res[0][1]) await processOne(id, fields);
    return true;
  });
}
