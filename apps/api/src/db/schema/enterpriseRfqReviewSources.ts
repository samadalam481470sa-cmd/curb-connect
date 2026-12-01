import { integer, pgSchema, timestamp, uuid } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
export const enterpriseRfqReviewSources = suite.table('bid_rfq_review_sources', {
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  invitationId: uuid('invitation_id').notNull(),
  responseId: uuid('response_id').notNull(),
  quoteId: uuid('quote_id').notNull(),
  packageRevision: integer('package_revision').notNull(),
  preparedByUserId: uuid('prepared_by_user_id').notNull(),
  preparedAt: timestamp('prepared_at', { withTimezone: true }).notNull().defaultNow(),
});
