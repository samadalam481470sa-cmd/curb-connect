import { boolean, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
export const enterpriseBidPurchasePolicies = suite.table('bid_auto_purchase_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  revision: integer('revision').notNull(),
  enabled: boolean('enabled').notNull(),
  reason: text('reason').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
});
