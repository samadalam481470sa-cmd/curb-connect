import {
  bigint,
  integer,
  jsonb,
  numeric,
  pgSchema,
  smallint,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  EnterpriseEstimateLine,
  EstimateAssemblyLineSource,
  EnterpriseEstimateStatus,
  EnterpriseEstimateUnit,
  EnterpriseTakeoffTransferResult,
  ProjectEstimatePricingSnapshot,
} from '@fieldline/contracts';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
const id = () => uuid('id').primaryKey().defaultRandom();
const org = () => uuid('org_id').notNull();
const project = () => uuid('project_id').notNull();
const createdBy = () => uuid('created_by_user_id').notNull();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const enterpriseEstimates = suite.table('project_estimates', {
  id: id(),
  orgId: org(),
  projectId: project(),
  title: text('title').notNull(),
  createdByUserId: createdBy(),
  createdAt: createdAt(),
  clientRequestId: uuid('client_request_id').notNull(),
});

export const enterpriseEstimateRevisions = suite.table('project_estimate_revisions', {
  id: id(),
  orgId: org(),
  projectId: project(),
  estimateId: uuid('estimate_id').notNull(),
  revisionNumber: integer('revision_number').notNull(),
  revision: integer('revision').notNull().default(1),
  currency: varchar('currency', { length: 3 }).notNull(),
  quantityPrecision: smallint('quantity_precision').notNull(),
  status: text('status')
    .$type<z.infer<typeof EnterpriseEstimateStatus>>()
    .notNull()
    .default('draft'),
  createdByUserId: createdBy(),
  createdAt: createdAt(),
  approvedByUserId: uuid('approved_by_user_id'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  approvalReason: text('approval_reason'),
  sourceRevisionId: uuid('source_revision_id'),
  revisionReason: text('revision_reason'),
  revisionRequestId: uuid('revision_request_id'),
  revisionRequestHash: varchar('revision_request_hash', { length: 64 }),
  pricingSnapshot: jsonb('pricing_snapshot').$type<z.infer<typeof ProjectEstimatePricingSnapshot>>(),
});

export const enterpriseEstimateLines = suite.table('project_estimate_lines', {
  id: id(),
  orgId: org(),
  projectId: project(),
  estimateRevisionId: uuid('estimate_revision_id').notNull(),
  ordinal: integer('ordinal').notNull(),
  description: text('description').notNull(),
  unit: text('unit').$type<EnterpriseEstimateUnit>().notNull(),
  quantity: numeric('quantity'),
  sourceReviewId: uuid('source_review_id'),
  assemblySource: jsonb('assembly_source').$type<z.infer<typeof EstimateAssemblyLineSource>>(),
  lineageId: uuid('lineage_id'),
  unitPriceMinor: bigint('unit_price_minor', { mode: 'number' }),
  lastChangeReason: text('last_change_reason'),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  createdByUserId: createdBy(),
  createdAt: createdAt(),
  clientRequestId: uuid('client_request_id').notNull(),
});

export const enterpriseEstimateLineEdits = suite.table('project_estimate_line_edits', {
  id: id(),
  orgId: org(),
  projectId: project(),
  estimateRevisionId: uuid('estimate_revision_id').notNull(),
  estimateLineId: uuid('estimate_line_id').notNull(),
  resultingRevision: integer('resulting_revision').notNull(),
  reason: text('reason').notNull(),
  actorUserId: uuid('actor_user_id').notNull(),
  createdAt: createdAt(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  beforeLine: jsonb('before_line').$type<z.infer<typeof EnterpriseEstimateLine>>().notNull(),
  afterLine: jsonb('after_line').$type<z.infer<typeof EnterpriseEstimateLine>>().notNull(),
});

export const enterpriseEstimateTransfers = suite.table('project_estimate_transfers', {
  id: id(),
  orgId: org(),
  projectId: project(),
  estimateRevisionId: uuid('estimate_revision_id').notNull(),
  sourceReviewId: uuid('source_review_id').notNull(),
  appliedRevision: integer('applied_revision').notNull(),
  createdByUserId: createdBy(),
  createdAt: createdAt(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  receipt: jsonb('receipt').$type<z.infer<typeof EnterpriseTakeoffTransferResult>>().notNull(),
});

export const enterpriseEstimateTransferMappings = suite.table(
  'project_estimate_transfer_mappings',
  {
    id: id(),
    orgId: org(),
    projectId: project(),
    estimateRevisionId: uuid('estimate_revision_id').notNull(),
    transferId: uuid('transfer_id').notNull(),
    estimateLineId: uuid('estimate_line_id').notNull(),
    oldQuantity: numeric('old_quantity'),
    oldSourceReviewId: uuid('old_source_review_id'),
    newQuantity: numeric('new_quantity').notNull(),
    unroundedQuantity: numeric('unrounded_quantity').notNull(),
    replacementReason: text('replacement_reason'),
  },
);
