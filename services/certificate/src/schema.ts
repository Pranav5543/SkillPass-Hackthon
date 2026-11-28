import { pgTable, text, serial, integer, jsonb, timestamp, uuid, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export { events, inbox } from '@skillpass/shared/src/tables.ts';

export const certificates = pgTable('certificates', {
  id: uuid('id').primaryKey().defaultRandom(),
  certNo: text('cert_no').notNull().unique(),          // never shared by two certificates
  issueKey: text('issue_key').notNull().unique(),      // batch:<id>:<candidate> | correction:<id> → idempotent issuance
  candidateRef: text('candidate_ref').notNull(),
  courseId: text('course_id').notNull(),
  courseName: text('course_name').notNull(),
  batchId: uuid('batch_id').notNull(),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  ruleVersion: integer('rule_version').notNull(),
  override: jsonb('override'),
  status: text('status').notNull().default('VALID'),   // VALID | REVOKED | REPLACED
  replacedBy: text('replaced_by'),
  replaces: text('replaces'),
  revokeReason: text('revoke_reason'),
  qr: text('qr').notNull(),                            // signed compact payload
  version: integer('version').notNull().default(1),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // A candidate can never hold two VALID certificates for the same course.
  uniqueIndex('one_valid_cert_per_course').on(t.candidateRef, t.courseId).where(sql`status = 'VALID'`),
]);

/** One row per certificate to produce. Workers claim rows with SKIP LOCKED; a crash just releases the row. */
export const issuanceJobs = pgTable('issuance_jobs', {
  id: serial('id').primaryKey(),
  issueKey: text('issue_key').notNull().unique(),
  certNo: text('cert_no').notNull().unique(),          // decided up front → retries reuse the same number & file
  batchId: uuid('batch_id').notNull(),
  payload: jsonb('payload').notNull(),
  traceId: text('trace_id').notNull(),
  status: text('status').notNull().default('PENDING'), // PENDING | DONE | SKIPPED
  note: text('note'),
  attempts: integer('attempts').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  doneAt: timestamp('done_at', { withTimezone: true }),
}, (t) => [index('jobs_pending_idx').on(t.id).where(sql`status = 'PENDING'`)]);

export const corrections = pgTable('corrections', {
  id: uuid('id').primaryKey().defaultRandom(),
  certNo: text('cert_no').notNull(),
  requestedName: text('requested_name').notNull(),
  reason: text('reason').notNull(),
  requestedBy: text('requested_by').notNull(),
  status: text('status').notNull().default('PENDING'), // PENDING | APPROVED | REJECTED
  decidedBy: text('decided_by'),
  decisionReason: text('decision_reason'),
  newCertNo: text('new_cert_no'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [uniqueIndex('one_pending_correction').on(t.certNo).where(sql`status = 'PENDING'`)]);
