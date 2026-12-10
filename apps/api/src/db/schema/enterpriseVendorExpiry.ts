import type { VendorExpiryWarningReceipt } from '@fieldline/contracts';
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
type Receipt = z.infer<typeof VendorExpiryWarningReceipt>;

export const vendorExpiryWarningPolicies = suite.table('vendor_expiry_warning_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  revision: integer('revision').notNull(),
  enabled: boolean('enabled').notNull(),
  reason: text('reason').notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

export const vendorCredentialExpiryWarnings = suite.table('vendor_credential_expiry_warnings', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  qualificationDecisionId: uuid('qualification_decision_id').notNull(),
  credentialId: uuid('credential_id').notNull(),
  leadDays: integer('lead_days').$type<Receipt['leadDays']>().notNull(),
  expiresOn: date('expires_on').notNull(),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
  status: text('status').$type<Receipt['status']>().notNull().default('queued'),
  settledAt: timestamp('settled_at', { withTimezone: true }),
});
