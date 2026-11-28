import { sql } from 'drizzle-orm';
import { loop, logger, EventTypes, type Db, type EventEnvelope, type Tx } from '@skillpass/shared';

const cfg = {
  providersUrl: process.env.PROVIDERS_URL ?? 'http://localhost:4100',
  waMax: Number(process.env.WA_MAX_ATTEMPTS ?? 3),
  smsMax: Number(process.env.SMS_MAX_ATTEMPTS ?? 6),
  receiptTimeoutSec: Number(process.env.WA_RECEIPT_TIMEOUT_SECONDS ?? 20),
  ratePerSec: Number(process.env.SEND_RATE_PER_SECOND ?? 50), // pacing: we don't create our own thundering herd
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080/api/cert',
};
const backoff = (n: number) => Math.min(2 ** n, 60);

/** CertificateIssued → queue one notification. Re-delivery of the event is a no-op (inbox + unique cert_no). */
export async function onCertificateEvent(e: EventEnvelope, tx: Tx | null) {
  if (e.type !== EventTypes.CertificateIssued || !tx) return;
  const p = e.payload;
  const message = `Navodaya Skills Mission: congratulations ${p.name}! Your certificate ${p.certNo} for ${p.courseName} is ready: ${cfg.publicBaseUrl}${p.downloadPath}`;
  await tx.execute(sql`insert into notifications (cert_no, phone, message, trace_id) values (${p.certNo}, ${p.phone}, ${message}, ${e.traceId}) on conflict (cert_no) do nothing`);
}

async function send(channel: 'whatsapp' | 'sms', n: any) {
  // Idempotency key per notification+channel: if a "timed out" send actually went through, the retry is de-duplicated by the provider.
  const r = await fetch(`${cfg.providersUrl}/${channel}/send`, {
    method: 'POST', signal: AbortSignal.timeout(3000), headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to: n.phone, text: n.message, idempotencyKey: `${n.id}:${channel}`, callbackUrl: `${process.env.SELF_URL ?? 'http://localhost:4004'}/receipts` }),
  });
  if (!r.ok) throw new Error(`${channel} HTTP ${r.status}`);
  return (await r.json()).messageId as string;
}

const note = (s: string) => sql`history = history || ${JSON.stringify([{ at: new Date().toISOString(), note: s }])}::jsonb`;

async function step(db: Db, n: any) {
  const log = logger.child({ traceId: n.trace_id, certNo: n.cert_no });
  // waiting for a WhatsApp receipt that never came → fall back to SMS
  if (n.status === 'WA_SENT') {
    await db.execute(sql`update notifications set status = 'SMS_PENDING', next_attempt_at = now(), ${note('no WhatsApp receipt in time → SMS fallback')} where id = ${n.id} and status = 'WA_SENT'`);
    log.warn('no WhatsApp receipt; falling back to SMS');
    return;
  }
  const channel = n.status === 'SMS_PENDING' ? 'sms' : 'whatsapp';
  try {
    const messageId = await send(channel, n);
    if (channel === 'whatsapp') {
      await db.execute(sql`update notifications set status = 'WA_SENT', channel = 'whatsapp', wa_attempts = wa_attempts + 1, wa_message_id = ${messageId},
        next_attempt_at = now() + make_interval(secs => ${cfg.receiptTimeoutSec}), ${note('WhatsApp accepted')} where id = ${n.id}`);
    } else {
      // SMS has no reliable receipt in our mock contract; accepted = done, a late "failed" receipt reopens it.
      await db.execute(sql`update notifications set status = 'SMS_SENT', channel = 'sms', sms_attempts = sms_attempts + 1, sms_message_id = ${messageId},
        ${note('SMS accepted')} where id = ${n.id}`);
    }
  } catch (e) {
    const err = (e as Error).message;
    if (channel === 'whatsapp') {
      const attempts = n.wa_attempts + 1;
      const next = attempts >= cfg.waMax ? 'SMS_PENDING' : 'PENDING';
      await db.execute(sql`update notifications set status = ${next}, wa_attempts = ${attempts}, next_attempt_at = now() + make_interval(secs => ${next === 'SMS_PENDING' ? 0 : backoff(attempts)}),
        ${note(`WhatsApp failed (${err})${next === 'SMS_PENDING' ? ' → SMS fallback' : ''}`)} where id = ${n.id}`);
      log.warn({ err, attempts }, 'whatsapp send failed');
    } else {
      const attempts = n.sms_attempts + 1;
      const next = attempts >= cfg.smsMax ? 'FAILED' : 'SMS_PENDING';
      await db.execute(sql`update notifications set status = ${next}, sms_attempts = ${attempts}, next_attempt_at = now() + make_interval(secs => ${backoff(attempts)}),
        ${note(`SMS failed (${err})`)} where id = ${n.id}`);
      log[next === 'FAILED' ? 'error' : 'warn']({ err, attempts }, next === 'FAILED' ? 'notification FAILED on both channels: needs attention' : 'sms send failed');
    }
  }
}

export function startDispatcher(db: Db) {
  return loop('notification-dispatcher', 250, async () => {
    // claim a paced slice: bump next_attempt_at so other instances skip these rows while we work (no lock held during HTTP)
    const r = await db.execute(sql`update notifications set next_attempt_at = now() + interval '15 seconds'
      where id in (select id from notifications where status in ('PENDING','SMS_PENDING','WA_SENT') and next_attempt_at <= now()
                   order by next_attempt_at limit ${Math.max(1, Math.round(cfg.ratePerSec / 4))} for update skip locked)
      returning *`);
    await Promise.all(r.rows.map((n) => step(db, n)));
    return false; // fixed cadence = pacing
  });
}

/** Provider delivery receipts (may arrive late, twice, or never). */
export async function onReceipt(db: Db, b: { messageId: string; channel: string; status: 'delivered' | 'failed' }) {
  const col = b.channel === 'whatsapp' ? sql`wa_message_id` : sql`sms_message_id`;
  if (b.status === 'delivered') {
    await db.execute(sql`update notifications set status = 'DELIVERED', delivered_at = coalesce(delivered_at, now()), ${note(`${b.channel} delivered`)}
      where ${col} = ${b.messageId} and status <> 'DELIVERED'`);
  } else if (b.channel === 'whatsapp') {
    await db.execute(sql`update notifications set status = 'SMS_PENDING', next_attempt_at = now(), ${note('WhatsApp receipt: failed → SMS fallback')}
      where wa_message_id = ${b.messageId} and status = 'WA_SENT'`);
  } else {
    await db.execute(sql`update notifications set status = 'SMS_PENDING', next_attempt_at = now() + interval '5 seconds', ${note('SMS receipt: failed → retry')}
      where sms_message_id = ${b.messageId} and status = 'SMS_SENT'`);
  }
}
