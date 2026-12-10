import type { VendorArchiveReviewRecord } from '@fieldline/contracts';
import { jsonb, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const vendorArchives = suite.table('vendor_archives', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  reason: text('reason').notNull(),
  reviewKey: varchar('review_key', { length: 64 }).notNull(),
  reviewedRecords: jsonb('reviewed_records')
    .$type<z.infer<typeof VendorArchiveReviewRecord>[]>()
    .notNull(),
  archivedByUserId: uuid('archived_by_user_id').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});
