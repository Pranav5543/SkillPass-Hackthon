import { pgTable, text, integer, timestamp, uuid, jsonb, index } from 'drizzle-orm/pg-core';
export { inbox } from '@skillpass/shared/src/tables.ts';

/** Exactly one notification per certificate (unique cert_no), driven through a small state machine. */
export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  certNo: text('cert_no').notNull().unique(),
  phone: text('phone').notNull(),
  message: text('message').notNull(),
  traceId: text('trace_id').notNull(),
  // PENDING → WA_SENT → DELIVERED          (happy path)
  // PENDING → (WA fails ×N / no receipt) → SMS_PENDING → SMS_SENT → DELIVERED
  // anything → FAILED after all retries   (alerted, retried manually)
  status: text('status').notNull().default('PENDING'),
  channel: text('channel'),
  waAttempts: integer('wa_attempts').notNull().default(0),
  smsAttempts: integer('sms_attempts').notNull().default(0),
  waMessageId: text('wa_message_id'),
  smsMessageId: text('sms_message_id'),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  history: jsonb('history').notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
}, (t) => [index('notif_due_idx').on(t.status, t.nextAttemptAt)]);
