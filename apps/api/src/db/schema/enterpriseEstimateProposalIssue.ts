import {
  customType,
  date,
  integer,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { ProjectProposalDeliveryState } from '@fieldline/contracts';
import type { z } from 'zod';

const bytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const instant = (name: string) => timestamp(name, { withTimezone: true });
export const projectEstimateProposalPackets = pgSchema('enterprise_suite').table(
  'project_estimate_proposal_packets',
  {
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    estimateRevisionId: uuid('estimate_revision_id').notNull(),
    estimateVersion: integer('estimate_version').notNull(),
    approvalId: uuid('approval_id').notNull(),
    recipientId: uuid('recipient_id').notNull(),
    recipientGrantId: uuid('recipient_grant_id').notNull(),
    recipientName: text('recipient_name').notNull(),
    recipientEmailHash: varchar('recipient_email_hash', { length: 64 }),
    number: varchar('number', { length: 40 }).notNull(),
    validUntil: date('valid_until').notNull(),
    pdfBytes: bytes('pdf_bytes').notNull(),
    pdfSha256: varchar('pdf_sha256', { length: 64 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    delivery: text('delivery').$type<z.infer<typeof ProjectProposalDeliveryState>>().notNull(),
    deliveryUpdatedAt: instant('delivery_updated_at').notNull().defaultNow(),
    createdByUserId: uuid('created_by_user_id').notNull(),
    createdAt: instant('created_at').notNull().defaultNow(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    acceptedAt: instant('accepted_at'),
    acceptanceRequestId: uuid('acceptance_request_id'),
  },
);
