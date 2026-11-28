import { sql } from 'drizzle-orm';
import type { Db } from '@skillpass/shared';
import { applyCertEvent, stateHash } from './projection.ts';

/**
 * Rebuilds the read model from the certificate service's event log, inside ONE transaction:
 * readers keep seeing the old data until the new data is complete, then it switches atomically.
 */
export async function rebuild(db: Db, certServiceUrl: string) {
  const started = Date.now();
  let applied = 0;
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from cert_status`);
    let after = 0;
    for (;;) {
      const r = await fetch(`${certServiceUrl}/internal/events?after=${after}&limit=2000`, { headers: { 'x-internal-token': process.env.INTERNAL_TOKEN ?? 'dev-internal-token' } });
      if (!r.ok) throw new Error(`event log unavailable: ${r.status}`);
      const page = await r.json() as { events: any[]; nextAfter: number };
      for (const e of page.events) { await applyCertEvent(tx, e); applied++; }
      if (page.events.length === 0) break;
      after = page.nextAfter;
    }
  });
  return { eventsReplayed: applied, ms: Date.now() - started, ...(await stateHash(db)) };
}
