import { sql } from 'drizzle-orm';
import { Webhook } from 'standardwebhooks';
import { loop, logger, type Db } from '@skillpass/shared';

const MAX_AGE_HOURS = Number(process.env.WEBHOOK_MAX_AGE_HOURS ?? 72); // keep trying for 3 days: a portal offline for a day still hears
const backoffSec = (attempt: number) => Math.min(2 ** attempt, Number(process.env.WEBHOOK_MAX_BACKOFF_SECONDS ?? 3600));

/** Delivers queued partner webhooks, signed per the Standard Webhooks spec (HMAC-SHA256, id + timestamp + body). */
export function startWebhookWorker(db: Db) {
  return loop('webhook-worker', 500, async () => {
    const due = await db.transaction(async (tx) => {
      // claim: push next_attempt_at forward so other instances skip these while we send (no lock held during HTTP)
      const r = await tx.execute(sql`update webhook_deliveries d set next_attempt_at = now() + interval '30 seconds'
        where d.id in (select id from webhook_deliveries where status = 'PENDING' and next_attempt_at <= now() order by next_attempt_at limit 20 for update skip locked)
        returning d.*, (select row_to_json(p) from partners p where p.id = d.partner_id) as partner`);
      return r.rows as any[];
    });
    await Promise.all(due.map(async (d) => {
      const partner = d.partner;
      const body = JSON.stringify(d.payload);
      let ok = false, err = '';
      try {
        if (!partner?.webhook_url || !partner?.webhook_secret) throw new Error('partner has no webhook configured');
        const ts = new Date();
        const signature = new Webhook(partner.webhook_secret).sign(d.id, ts, body);
        const resp = await fetch(partner.webhook_url, { method: 'POST', body, signal: AbortSignal.timeout(3000), headers: {
          'content-type': 'application/json', 'webhook-id': d.id, 'webhook-timestamp': String(Math.floor(ts.getTime() / 1000)), 'webhook-signature': signature } });
        ok = resp.status >= 200 && resp.status < 300;
        if (!ok) err = `HTTP ${resp.status}`;
      } catch (e) { err = (e as Error).message; }
      if (ok) {
        await db.execute(sql`update webhook_deliveries set status = 'DELIVERED', delivered_at = now(), attempts = attempts + 1, last_error = null where id = ${d.id}`);
        logger.info({ deliveryId: d.id, partner: d.partner_id, certNo: d.cert_no }, 'webhook delivered');
      } else {
        const attempts = d.attempts + 1;
        const dead = Date.now() - new Date(d.created_at).getTime() > MAX_AGE_HOURS * 3600_000;
        await db.execute(sql`update webhook_deliveries set attempts = ${attempts}, last_error = ${err}, status = ${dead ? 'DEAD' : 'PENDING'},
          next_attempt_at = now() + make_interval(secs => ${backoffSec(attempts)}) where id = ${d.id}`);
        logger.warn({ deliveryId: d.id, partner: d.partner_id, attempts, err, dead }, 'webhook delivery failed; will retry');
      }
    }));
    return due.length > 0;
  });
}
