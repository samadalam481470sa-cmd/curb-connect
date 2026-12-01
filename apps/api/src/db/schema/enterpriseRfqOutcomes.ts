import { pgSchema, text, uuid } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');

export const enterpriseRfqOutcomes = suite.table('bid_rfq_outcomes', {
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  invitationId: uuid('invitation_id').notNull(),
  responseId: uuid('response_id').notNull(),
  outcome: text('outcome', { enum: ['selected', 'declined'] }).notNull(),
});
