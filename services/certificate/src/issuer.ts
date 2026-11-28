import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { sql } from 'drizzle-orm';
import { appendEvent, makeEvent, signCompact, hmacToken, EventTypes, type Tx, type IssuerKeys } from '@skillpass/shared';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Random, non-sequential numbers: can't be guessed or enumerated. Uniqueness enforced by the DB. */
export function newCertNo() {
  const b = randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += CROCKFORD[b[i] % 32];
  return `NSM-${new Date().getFullYear() % 100}-${s.slice(0, 4)}-${s.slice(4)}`;
}

export interface IssueInput {
  certNo: string; issueKey: string; batchId: string; candidateRef: string; name: string; phone: string;
  courseId: string; courseName: string; ruleVersion: number; override?: unknown; replaces?: string | null;
}

export interface IssuerCtx { keys: IssuerKeys; storageDir: string; verifyUrl: string; downloadSecret: string }

async function renderPdf(file: string, i: IssueInput, qrText: string, issuedOn: string) {
  const qr = await QRCode.toBuffer(qrText, { errorCorrectionLevel: 'M', margin: 1, width: 220 });
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 50 });
  const tmp = `${file}.tmp-${process.pid}`;
  const out = fs.createWriteStream(tmp);
  doc.pipe(out);
  doc.fontSize(14).fillColor('#555').text('NAVODAYA SKILLS MISSION', { align: 'center' });
  doc.moveDown(0.5).fontSize(30).fillColor('#000').text('Certificate of Completion', { align: 'center' });
  doc.moveDown(1).fontSize(14).text('This is to certify that', { align: 'center' });
  doc.moveDown(0.5).fontSize(26).text(i.name, { align: 'center' });
  doc.moveDown(0.5).fontSize(14).text(`has successfully completed the course`, { align: 'center' });
  doc.moveDown(0.3).fontSize(18).text(`${i.courseName} (${i.courseId})`, { align: 'center' });
  doc.fontSize(11).fillColor('#333').text(`Certificate No: ${i.certNo}`, 50, 470).text(`Issued on: ${issuedOn}`).text(`Rule version: v${i.ruleVersion}`);
  if (i.replaces) doc.text(`Replaces certificate ${i.replaces}`);
  doc.image(qr, 640, 380, { width: 150 });
  doc.fontSize(8).text('Scan to verify', 670, 535);
  doc.end();
  await new Promise<void>((res, rej) => { out.on('finish', () => res()); out.on('error', rej); });
  fs.renameSync(tmp, file); // atomic: a reader never sees half a PDF; a retry just overwrites
}

/**
 * Issues one certificate inside the caller's transaction: signed QR, PDF, row, event.
 * Called again with the same input (after a crash) it produces the same number and file.
 */
export async function issueCertificate(tx: Tx, ctx: IssuerCtx, i: IssueInput, traceId: string, actor: string) {
  const issuedAt = new Date();
  const issuedOn = issuedAt.toISOString().slice(0, 10);
  const qrPayload = { v: 1, iss: 'NSM', n: i.certNo, nm: i.name, c: i.courseId, cn: i.courseName, d: issuedOn };
  const compact = signCompact(qrPayload, ctx.keys.privateKey);
  const qrText = `${ctx.verifyUrl}#${compact}`;
  const dir = path.join(ctx.storageDir, 'certificates');
  fs.mkdirSync(dir, { recursive: true });
  await renderPdf(path.join(dir, `${i.certNo}.pdf`), i, qrText, issuedOn);

  await tx.execute(sql`insert into certificates (cert_no, issue_key, candidate_ref, course_id, course_name, batch_id, name, phone, rule_version, override, replaces, qr, issued_at)
    values (${i.certNo}, ${i.issueKey}, ${i.candidateRef}, ${i.courseId}, ${i.courseName}, ${i.batchId}, ${i.name}, ${i.phone}, ${i.ruleVersion},
            ${i.override ? JSON.stringify(i.override) : null}::jsonb, ${i.replaces ?? null}, ${compact}, ${issuedAt.toISOString()})`);
  const token = hmacToken(i.certNo, ctx.downloadSecret, 60 * 60 * 24 * 30);
  await appendEvent(tx, makeEvent({
    type: EventTypes.CertificateIssued, aggregateType: 'certificate', aggregateId: i.certNo, aggregateVersion: 1, traceId, actor,
    payload: {
      certNo: i.certNo, status: 'VALID', candidateRef: i.candidateRef, name: i.name, phone: i.phone, courseId: i.courseId, courseName: i.courseName,
      batchId: i.batchId, ruleVersion: i.ruleVersion, override: i.override ?? null, replaces: i.replaces ?? null, issuedAt: issuedAt.toISOString(),
      downloadPath: `/certificates/${i.certNo}/pdf?t=${token}`,
    },
  }));
}
