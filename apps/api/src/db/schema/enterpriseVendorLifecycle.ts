import type { VendorSuspensionReason } from '@fieldline/contracts';
import { pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const vendorSuspensions = suite.table('vendor_suspensions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  qualificationDecisionId: uuid('qualification_decision_id').notNull(),
  reasonCode: text('reason_code').$type<z.infer<typeof VendorSuspensionReason>>().notNull(),
  note: text('note').notNull(),
  remediationPlan: text('remediation_plan'),
  reviewAt: timestamp('review_at', { withTimezone: true }),
  suspendedByUserId: uuid('suspended_by_user_id').notNull(),
  suspendedAt: timestamp('suspended_at', { withTimezone: true }).notNull().defaultNow(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
});
