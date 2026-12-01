import { boolean, date, integer, pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
const scope = () => ({
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
});
const time = (column: string) => timestamp(column, { withTimezone: true }).notNull().defaultNow();
const receipt = () => ({
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

export const enterpriseRfqVendorProfiles = suite.table('bid_vendor_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  revision: integer('revision').notNull(),
  name: varchar('name', { length: 180 }).notNull(),
  recipientEmail: varchar('recipient_email', { length: 254 }).notNull(),
  tradeIds: uuid('trade_ids').array().notNull(),
  regions: varchar('regions', { length: 6 }).array().notNull(),
  insuranceValidThrough: date('insurance_valid_through'),
  insuranceReviewReference: varchar('insurance_review_reference', { length: 300 }).notNull(),
  invitationConsent: boolean('invitation_consent').notNull(),
  consentReference: varchar('consent_reference', { length: 300 }).notNull(),
  approvalReason: varchar('approval_reason', { length: 700 }).notNull(),
  reviewedByUserId: uuid('reviewed_by_user_id').notNull(),
  reviewedAt: time('reviewed_at'),
  ...receipt(),
});

export const enterpriseRfqMarkets = suite.table('bid_rfq_markets', {
  ...scope(),
  region: varchar('region', { length: 6 }).notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: time('recorded_at'),
});

export const enterpriseRfqInvitations = suite.table('bid_rfq_invitations', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  region: varchar('region', { length: 6 }).notNull(),
  vendorId: uuid('vendor_id').notNull(),
  profileId: uuid('profile_id').notNull(),
  profileRevision: integer('profile_revision').notNull(),
  vendorName: varchar('vendor_name', { length: 180 }).notNull(),
  recipientEmail: varchar('recipient_email', { length: 254 }).notNull(),
  createdByUserId: uuid('created_by_user_id').notNull(),
  createdAt: time('created_at'),
});

export const enterpriseRfqInvitationRequests = suite.table('bid_rfq_invitation_requests', {
  ...scope(),
  ...receipt(),
  createdByUserId: uuid('created_by_user_id').notNull(),
  invitationIds: uuid('invitation_ids').array().notNull(),
});
