import type {
  DispatchChecklistSnapshot,
  DispatchQuantityBasis,
  DispatchDraftSnapshot,
  DispatchWorkOrderPreview,
} from '@fieldline/contracts';
import {
  bigint,
  boolean,
  customType,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const dispatchDraftRevisions = suite.table('dispatch_draft_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  draftId: uuid('draft_id').notNull(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  revision: integer('revision').notNull(),
  assignmentId: uuid('assignment_id').notNull(),
  lotId: uuid('lot_id').notNull(),
  purchaseOrderId: uuid('purchase_order_id').notNull(),
  snapshot: jsonb('snapshot').$type<z.infer<typeof DispatchDraftSnapshot>>().notNull(),
  createdByUserId: uuid('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const workOrderScope = () => ({
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  draftId: uuid('draft_id').notNull(),
  draftRevision: integer('draft_revision').notNull(),
});

export const dispatchApprovalPolicies = suite.table('dispatch_approval_policies', {
  orgId: uuid('org_id').notNull(),
  revision: integer('revision').notNull(),
  separateSpendAboveMinor: bigint('separate_spend_above_minor', { mode: 'number' }).notNull(),
  reason: text('reason').notNull(),
  createdByUserId: uuid('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dispatchApprovalRequests = suite.table('dispatch_approval_requests', {
  ...workOrderScope(),
  policyRevision: integer('policy_revision').notNull(),
  requiresSpendApproval: boolean('requires_spend_approval').notNull(),
  completionChecklist:
    jsonb('completion_checklist').$type<z.infer<typeof DispatchChecklistSnapshot>>(),
  completionQuantityBasis: jsonb('completion_quantity_basis').$type<
    z.infer<typeof DispatchQuantityBasis>
  >(),
  budgetSnapshot: jsonb('budget_snapshot')
    .$type<NonNullable<z.infer<typeof DispatchDraftSnapshot>['budget']>>()
    .notNull(),
  recipientManifest: jsonb('recipient_manifest')
    .$type<z.infer<typeof DispatchWorkOrderPreview>>()
    .notNull(),
  pdfSha256: varchar('pdf_sha256', { length: 64 }).notNull(),
  pdfBytes: bytea('pdf_bytes').notNull(),
  requestedByUserId: uuid('requested_by_user_id').notNull(),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
});

export const dispatchApprovalDecisions = suite.table('dispatch_approval_decisions', {
  ...workOrderScope(),
  step: text('step', { enum: ['work_order', 'spend'] }).notNull(),
  outcome: text('outcome', { enum: ['approved', 'returned'] }).notNull(),
  reason: text('reason').notNull(),
  decidedByUserId: uuid('decided_by_user_id').notNull(),
  decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
});
