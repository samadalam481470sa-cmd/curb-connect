import type { RfqDeliveryState, VendorOnboardingInvitation } from '@fieldline/contracts';
import { jsonb, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
type Trades = z.infer<typeof VendorOnboardingInvitation>['trades'];

export const enterpriseVendorOnboardingInvites = suite.table('vendor_onboarding_invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  legalName: text('legal_name').notNull(),
  normalizedName: text('normalized_name').notNull(),
  contactEmail: text('contact_email').notNull(),
  verificationReference: text('verification_reference').notNull(),
  trades: jsonb('trades').$type<Trades>().notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  invitedByUserId: uuid('invited_by_user_id').notNull(),
  invitedAt: timestamp('invited_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  delivery: text('delivery').$type<z.infer<typeof RfqDeliveryState>>().notNull().default('queued'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
