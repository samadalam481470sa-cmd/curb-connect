import type { VendorQualificationReceipt } from '@fieldline/contracts';
import {
  date,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';

type Receipt = z.infer<typeof VendorQualificationReceipt>;
const suite = pgSchema('enterprise_suite');
export const enterpriseVendorQualificationDecisions = suite.table(
  'vendor_qualification_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    vendorId: uuid('vendor_id').notNull(),
    qualificationRevisionId: uuid('qualification_revision_id').notNull(),
    revision: integer('revision').notNull(),
    decision: text('decision').$type<Receipt['decision']>().notNull(),
    note: text('note').notNull(),
    riskDisposition: text('risk_disposition').$type<Receipt['riskDisposition']>().notNull(),
    riskReviewReference: text('risk_review_reference').notNull(),
    reviewedCredentials: jsonb('reviewed_credentials')
      .$type<Receipt['reviewedCredentials']>()
      .notNull(),
    nextReviewOn: date('next_review_on'),
    decidedByUserId: uuid('decided_by_user_id').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
  },
);
