import { pgTable, bigserial, uuid, text, integer, jsonb, timestamp, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/**
 * Append-only event log. It is BOTH the transactional outbox (published_at)
 * and the service's permanent record of what happened (never deleted).
 */
export const events = pgTable('events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  eventId: uuid('event_id').notNull().unique(),
  type: text('type').notNull(),
  aggregateType: text('aggregate_type').notNull(),
  aggregateId: text('aggregate_id').notNull(),
  aggregateVersion: integer('aggregate_version').notNull(),
  payload: jsonb('payload').notNull(),
  traceId: text('trace_id').notNull(),
  actor: text('actor'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
}, (t) => [
  index('events_unpublished_idx').on(t.id).where(sql`published_at is null`),
  index('events_aggregate_idx').on(t.aggregateId),
]);

/** Transactional inbox: an event id is processed at most once per service. */
export const inbox = pgTable('inbox', {
  eventId: uuid('event_id').primaryKey(),
  type: text('type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
});
