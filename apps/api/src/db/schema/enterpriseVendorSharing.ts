import type { VendorSharingField } from '@fieldline/contracts';
import { integer, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const vendorProfileSharingRevisions = suite.table('vendor_profile_sharing_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  profileId: uuid('profile_id').notNull(),
  ownerOrgId: uuid('owner_org_id').notNull(),
  partnerOrgId: uuid('partner_org_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  pairKey: uuid('pair_key').notNull(),
  connectionRevision: integer('connection_revision').notNull(),
  partnerRevision: integer('partner_revision').notNull(),
  revision: integer('revision').notNull(),
  fields: text('fields').array().$type<z.infer<typeof VendorSharingField>[]>().notNull(),
  reason: text('reason').notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});
