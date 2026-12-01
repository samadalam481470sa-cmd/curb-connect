import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');

export const enterpriseRfqSiteVisitWaivers = suite.table('bid_rfq_site_visit_waivers', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  invitationId: uuid('invitation_id').notNull(),
  packageRevision: integer('package_revision').notNull(),
  reason: text('reason').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  approvedByUserId: uuid('approved_by_user_id').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
});
