import { pgTable, text, serial, integer, jsonb, timestamp, uuid, doublePrecision, boolean, unique, index } from 'drizzle-orm/pg-core';
export { events, inbox } from '@skillpass/shared/src/tables.ts';

export const courses = pgTable('courses', {
  id: text('id').primaryKey(),             // e.g. ELEC-101
  name: text('name').notNull(),
});

/** Immutable. A rule change = a new row with version+1. Batches pin the row they were judged by. */
export const ruleVersions = pgTable('rule_versions', {
  id: serial('id').primaryKey(),
  courseId: text('course_id').notNull().references(() => courses.id),
  version: integer('version').notNull(),
  criteria: jsonb('criteria').notNull(),   // [{id,label,logic}] — json-logic expressions
  description: text('description'),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [unique('rule_course_version_uq').on(t.courseId, t.version)]);

export const batches = pgTable('batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  centreId: text('centre_id').notNull(),
  districtId: text('district_id').notNull(),
  courseId: text('course_id').notNull().references(() => courses.id),
  ruleVersionId: integer('rule_version_id').references(() => ruleVersions.id),
  status: text('status').notNull().default('DRAFT'),   // DRAFT|IN_REVIEW|SENT_BACK|REJECTED|APPROVED
  stage: text('stage'),                                 // DISTRICT|QUALITY|STATE while IN_REVIEW
  round: integer('round').notNull().default(0),         // ++ on every (re)submission; old votes never count
  version: integer('version').notNull().default(0),     // aggregate version (events + optimistic checks)
  dueAt: timestamp('due_at', { withTimezone: true }),
  escalatedAt: timestamp('escalated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('batches_queue_idx').on(t.status, t.stage, t.districtId)]);

export const candidates = pgTable('candidates', {
  id: serial('id').primaryKey(),
  batchId: uuid('batch_id').notNull().references(() => batches.id, { onDelete: 'cascade' }),
  candidateRef: text('candidate_ref').notNull(),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  attendancePct: doublePrecision('attendance_pct').notNull(),
  marks: doublePrecision('marks').notNull(),
  practicalPassed: boolean('practical_passed'),
  qualifies: boolean('qualifies').notNull().default(false),
  reasons: jsonb('reasons').notNull().default([]),
  overrideReason: text('override_reason'),
  overrideBy: text('override_by'),
}, (t) => [unique('candidate_batch_ref_uq').on(t.batchId, t.candidateRef)]);

export const approvals = pgTable('approvals', {
  id: serial('id').primaryKey(),
  batchId: uuid('batch_id').notNull().references(() => batches.id),
  stage: text('stage').notNull(),
  round: integer('round').notNull(),
  actedBy: text('acted_by').notNull(),          // the human who clicked
  onBehalfOf: text('on_behalf_of').notNull(),   // = actedBy, or the officer who delegated
  decision: text('decision').notNull(),         // APPROVE|REJECT|SEND_BACK
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // a person votes once per stage/round, and an officer's seat is used once even through a delegate
  unique('approval_actor_uq').on(t.batchId, t.stage, t.round, t.actedBy),
  unique('approval_seat_uq').on(t.batchId, t.stage, t.round, t.onBehalfOf),
]);

export const delegations = pgTable('delegations', {
  id: serial('id').primaryKey(),
  fromOfficer: text('from_officer').notNull(),
  fromDistrict: text('from_district').notNull(),
  toOfficer: text('to_officer').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});
