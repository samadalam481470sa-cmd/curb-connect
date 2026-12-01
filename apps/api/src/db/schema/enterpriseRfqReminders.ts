import type { RfqReminderStatus } from '@fieldline/contracts';
import { boolean, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const enterpriseRfqReminders = suite.table('bid_rfq_reminders', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  invitationId: uuid('invitation_id').notNull(),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
  timezone: text('timezone').notNull(),
  status: text('status').$type<z.infer<typeof RfqReminderStatus>>().notNull().default('queued'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const enterpriseRfqReminderPolicies = suite.table('bid_rfq_reminder_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  revision: integer('revision').notNull(),
  enabled: boolean('enabled').notNull(),
  reason: text('reason').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
});
