import { pgTable, text, integer, timestamp, uuid, jsonb, boolean, primaryKey, unique, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export { inbox } from '@skillpass/shared/src/tables.ts';

/** Read model. Owned by verification only, rebuilt from certificate events. Holds no phone numbers. */
export const certStatus = pgTable('cert_status', {
  certNo: text('cert_no').primaryKey(),
  status: text('status').notNull(),
  holderMasked: text('holder_masked').notNull(),
  courseId: text('course_id').notNull(),
  courseName: text('course_name').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  replacedBy: text('replaced_by'),
  replaces: text('replaces'),
  version: integer('version').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const partners = pgTable('partners', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull().unique(),      // sha256 of the API key; the key itself is never stored
  webhookUrl: text('webhook_url'),
  webhookSecret: text('webhook_secret'),             // whsec_... (Standard Webhooks)
  perMinute: integer('per_minute').notNull().default(5000), // certificates checked per minute
  active: boolean('active').notNull().default(true),
});

/** "Portal P checked certificate C" → P is notified if C is later cancelled or replaced. */
export const partnerChecks = pgTable('partner_checks', {
  partnerId: text('partner_id').notNull(),
  certNo: text('cert_no').notNull(),
  firstCheckedAt: timestamp('first_checked_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.partnerId, t.certNo] }), index('checks_cert_idx').on(t.certNo)]);

export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),       // = webhook-id header; stable across retries so partners can de-duplicate
  partnerId: text('partner_id').notNull(),
  certNo: text('cert_no').notNull(),
  eventId: uuid('event_id').notNull(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  status: text('status').notNull().default('PENDING'), // PENDING | DELIVERED | DEAD
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
}, (t) => [unique('delivery_once').on(t.partnerId, t.eventId), index('deliveries_due_idx').on(t.nextAttemptAt).where(sql`status = 'PENDING'`)]);
