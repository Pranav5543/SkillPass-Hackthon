import { sql } from 'drizzle-orm';
import { sha256, EventTypes, type DbOrTx, type EventEnvelope, type Tx } from '@skillpass/shared';

export const CERT_EVENTS = new Set<string>([EventTypes.CertificateIssued, EventTypes.CertificateRevoked, EventTypes.CertificateReplaced]);

/** "Ravi Kumar" → "Ra** Ku***": enough for an employer to match the paper, not enough to harvest names. */
export function maskName(name: string) {
  return name.split(/\s+/).map((w) => w.slice(0, 2) + '*'.repeat(Math.max(1, w.length - 2))).join(' ');
}

/**
 * Applies one certificate event. Idempotent and order-safe: a row only moves to a HIGHER version,
 * so duplicates and late/out-of-order events can never roll a revocation back to VALID.
 */
export async function applyCertEvent(tx: DbOrTx, e: EventEnvelope) {
  if (!CERT_EVENTS.has(e.type)) return false;
  const p = e.payload;
  const r = await tx.execute(sql`
    insert into cert_status (cert_no, status, holder_masked, course_id, course_name, issued_at, replaced_by, replaces, version, updated_at)
    values (${p.certNo}, ${p.status}, ${maskName(p.name)}, ${p.courseId}, ${p.courseName}, ${new Date(p.issuedAt).toISOString()},
            ${p.replacedBy ?? null}, ${p.replaces ?? null}, ${e.aggregateVersion}, now())
    on conflict (cert_no) do update set status = excluded.status, replaced_by = coalesce(excluded.replaced_by, cert_status.replaced_by),
      replaces = coalesce(cert_status.replaces, excluded.replaces), version = excluded.version, updated_at = now()
    where cert_status.version < excluded.version
    returning cert_no`);
  return r.rows.length > 0;
}

/** Projector handler: update read model + queue partner webhooks, in the same transaction. */
export async function onCertificateEvent(e: EventEnvelope, tx: Tx | null) {
  if (!tx || !CERT_EVENTS.has(e.type)) return;
  const changed = await applyCertEvent(tx, e);
  if (changed && e.type !== EventTypes.CertificateIssued) {
    const payload = { type: e.type === EventTypes.CertificateRevoked ? 'certificate.revoked' : 'certificate.replaced',
      timestamp: e.occurredAt, data: { certNo: e.payload.certNo, status: e.payload.status, replacedBy: e.payload.replacedBy ?? null, reason: e.payload.reason ?? null } };
    await tx.execute(sql`insert into webhook_deliveries (partner_id, cert_no, event_id, type, payload)
      select partner_id, cert_no, ${e.eventId}, ${payload.type}, ${JSON.stringify(payload)}::jsonb from partner_checks where cert_no = ${e.payload.certNo}
      on conflict (partner_id, event_id) do nothing`);
  }
}

/** Fingerprint of everything verification would answer — used to prove a rebuild gives identical answers. */
export async function stateHash(db: DbOrTx) {
  const r = await db.execute(sql`select cert_no, status, holder_masked, course_id, replaced_by, replaces, version from cert_status order by cert_no`);
  return { count: r.rows.length, hash: sha256(JSON.stringify(r.rows)) };
}
