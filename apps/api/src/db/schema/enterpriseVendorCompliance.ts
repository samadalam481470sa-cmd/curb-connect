import type { VendorCredentialFileType, VendorCredentialType } from '@fieldline/contracts';
import {
  boolean,
  date,
  integer,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const enterpriseVendorComplianceUploads = suite.table('vendor_compliance_uploads', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  ownerUserId: uuid('owner_user_id').notNull(),
  filename: text('filename').notNull(),
  contentType: text('content_type').$type<z.infer<typeof VendorCredentialFileType>>().notNull(),
  bytes: integer('bytes').notNull(),
  sha256Hex: varchar('sha256_hex', { length: 64 }).notNull(),
  scannedAt: timestamp('scanned_at', { withTimezone: true }).notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
});

export const enterpriseVendorComplianceCredentials = suite.table('vendor_compliance_credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  uploadId: uuid('upload_id').notNull(),
  documentType: text('document_type').$type<z.infer<typeof VendorCredentialType>>().notNull(),
  revision: integer('revision').notNull(),
  expiresOn: date('expires_on'),
  isRenewal: boolean('is_renewal').notNull().default(false),
  renewalOfId: uuid('renewal_of_id'),
  createdByUserId: uuid('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

export const enterpriseVendorComplianceReviewTasks = suite.table('vendor_compliance_review_tasks', {
  credentialId: uuid('credential_id').primaryKey(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  assignedToUserId: uuid('assigned_to_user_id').notNull(),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
});
