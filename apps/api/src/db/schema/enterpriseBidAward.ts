import {
  bigint,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { BidAwardFxConversion, EnterpriseBidAwardBudget, EnterpriseBidAwardRecord, SelectedBidAwardAlternate } from '@fieldline/contracts';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');

export const enterpriseBidAwardApprovals = suite.table('bid_award_approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  quoteId: uuid('quote_id').notNull(),
  reviewId: uuid('review_id').notNull(),
  costCodeId: uuid('cost_code_id').notNull(),
  checkedPackageRevision: integer('checked_package_revision').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  fxConversion: jsonb('fx_conversion').$type<z.infer<typeof BidAwardFxConversion>>(),
  selectedAlternates: jsonb('selected_alternates').$type<SelectedBidAwardAlternate[]>().notNull().default([]),
  budget: jsonb('budget').$type<z.infer<typeof EnterpriseBidAwardBudget>>().notNull(),
  reason: text('reason').notNull(),
  approvedByUserId: uuid('approved_by_user_id').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  autoDraftDeliveryAddressId: uuid('auto_draft_delivery_address_id'),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});
export const enterpriseBidApprovedAwards = suite.table('bid_approved_awards', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  quoteId: uuid('quote_id').notNull(),
  approvalId: uuid('approval_id').notNull(),
  packageRevision: integer('package_revision').notNull(),
  reason: text('reason').notNull(),
  outcomes: jsonb('outcomes')
    .$type<z.infer<typeof EnterpriseBidAwardRecord>['outcomes']>()
    .notNull(),
  fxConversion: jsonb('fx_conversion').$type<z.infer<typeof BidAwardFxConversion>>(),
  selectedAlternates: jsonb('selected_alternates').$type<SelectedBidAwardAlternate[]>().notNull().default([]),
  budget: jsonb('budget').$type<z.infer<typeof EnterpriseBidAwardBudget>>().notNull(),
  awardedByUserId: uuid('awarded_by_user_id').notNull(),
  awardedAt: timestamp('awarded_at', { withTimezone: true }).notNull().defaultNow(),
});
