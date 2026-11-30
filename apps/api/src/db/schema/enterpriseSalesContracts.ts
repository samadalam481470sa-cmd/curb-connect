import type { SalesContractDraftSnapshot } from '@fieldline/pdf';
import {
  bigint,
  customType,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
const bytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const meta = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  revision: integer('revision').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: text('request_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const salesLegalTemplateRevisions = suite.table('sales_legal_template_revisions', {
  ...meta(),
  name: text('name').notNull(),
  jurisdiction: text('jurisdiction').notNull(),
  terms: jsonb('terms').$type<string[]>().notNull(),
  approvalReason: text('approval_reason').notNull(),
  approvedByUserId: uuid('approved_by_user_id').notNull(),
});
export const salesContractPackets = suite.table('sales_contract_packets', {
  ...meta(),
  opportunityId: uuid('opportunity_id').notNull(),
  proposalId: uuid('proposal_id').notNull(),
  acceptedProposalVersionId: uuid('accepted_proposal_version_id').notNull(),
  templateRevisionId: uuid('template_revision_id').notNull(),
  number: text('number').notNull(),
  totalMinor: bigint('total_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull(),
  recipients: jsonb('recipients').$type<{ id: string; name: string; email: string }[]>().notNull(),
  snapshot: jsonb('snapshot').$type<SalesContractDraftSnapshot>().notNull(),
  pdfBytes: bytes('pdf_bytes').notNull(),
  pdfSha256: text('pdf_sha256').notNull(),
  preparedByUserId: uuid('prepared_by_user_id').notNull(),
});
