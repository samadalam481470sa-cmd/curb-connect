import { date, integer, numeric, pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
export const enterpriseBidFxRates = suite.table('bid_fx_rates', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  sourceCurrency: varchar('source_currency', { length: 3 }).notNull(),
  targetCurrency: varchar('target_currency', { length: 3 }).notNull(),
  effectiveOn: date('effective_on').notNull(),
  revision: integer('revision').notNull(),
  rate: numeric('rate', { precision: 20, scale: 12 }).notNull(),
  sourceReference: varchar('source_reference', { length: 300 }).notNull(),
  approvalReason: varchar('approval_reason', { length: 700 }).notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});
