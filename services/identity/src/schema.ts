import { pgTable, text, integer, timestamp, uuid, boolean, index } from 'drizzle-orm/pg-core';

/** Staff accounts. Passwords are scrypt hashes; the password itself is never stored or logged. */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull(),                 // CENTRE | DISTRICT_OFFICER | QUALITY | STATE
  centreId: text('centre_id'),
  districtId: text('district_id'),
  passwordHash: text('password_hash').notNull(), // scrypt$N$salt$hash
  active: boolean('active').notNull().default(true),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdBy: text('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Candidate one-time codes (hashed, short-lived, limited attempts). */
export const otpCodes = pgTable('otp_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  phone: text('phone').notNull(),
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('otp_phone_idx').on(t.phone, t.createdAt)]);

/** Who logged in / failed, when, from where — security audit trail. */
export const authEvents = pgTable('auth_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  subject: text('subject').notNull(),
  kind: text('kind').notNull(),                 // LOGIN_OK | LOGIN_FAILED | LOCKED | OTP_SENT | OTP_OK | OTP_FAILED | USER_CREATED | USER_DISABLED
  ip: text('ip'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});
