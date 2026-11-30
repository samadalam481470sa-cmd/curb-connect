import { integer, jsonb, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { ProjectProposalCustomerScope } from '@fieldline/contracts';
import type { z } from 'zod';

export const projectEstimateProposalApprovals = pgSchema('enterprise_suite').table(
  'project_estimate_proposal_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    estimateRevisionId: uuid('estimate_revision_id').notNull(),
    estimateVersion: integer('estimate_version').notNull(),
    pricingCalculationId: uuid('pricing_calculation_id').notNull(),
    templateRevisionId: uuid('template_revision_id').notNull(),
    scope: jsonb('scope').$type<z.infer<typeof ProjectProposalCustomerScope>>().notNull(),
    scopeSha256: varchar('scope_sha256', { length: 64 }).notNull(),
    approvalReason: text('approval_reason').notNull(),
    approvedByUserId: uuid('approved_by_user_id').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
  },
);
