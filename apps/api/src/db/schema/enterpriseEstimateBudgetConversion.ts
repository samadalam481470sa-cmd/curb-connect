import { jsonb, pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { EstimateBudgetConversionReceipt } from '@fieldline/contracts';
import type { z } from 'zod';

export const projectEstimateBudgetConversions = pgSchema('enterprise_suite').table(
  'project_estimate_budget_conversions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    estimateRevisionId: uuid('estimate_revision_id').notNull(),
    proposalId: uuid('proposal_id').notNull(),
    budgetId: uuid('budget_id').notNull(),
    receipt: jsonb('receipt').$type<z.infer<typeof EstimateBudgetConversionReceipt>>().notNull(),
    createdByUserId: uuid('created_by_user_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
);
