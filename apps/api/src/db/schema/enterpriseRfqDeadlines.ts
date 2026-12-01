import { date, integer, pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
export const enterpriseRfqDeadlineExtensions = suite.table('bid_rfq_deadline_extensions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  issueId: uuid('issue_id').notNull(),
  revision: integer('revision').notNull(),
  previousDueAt: timestamp('previous_due_at', { withTimezone: true }).notNull(),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  dueOn: date('due_on').notNull(),
  reason: varchar('reason', { length: 700 }).notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
});
