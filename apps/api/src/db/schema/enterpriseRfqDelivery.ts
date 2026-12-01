import type { RfqDeliveryState } from '@fieldline/contracts';
import { pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
const scope = () => ({
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  createdByUserId: uuid('created_by_user_id').notNull(),
});
const instant = (column: string) =>
  timestamp(column, { withTimezone: true }).notNull().defaultNow();

export const enterpriseRfqDeliveries = suite.table('bid_rfq_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  issueId: uuid('issue_id').notNull(),
  invitationId: uuid('invitation_id').notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  delivery: varchar('delivery', { length: 20 })
    .$type<z.infer<typeof RfqDeliveryState>>()
    .notNull()
    .default('queued'),
  createdAt: instant('created_at'),
  updatedAt: instant('updated_at'),
});

export const enterpriseRfqDeliveryRequests = suite.table('bid_rfq_delivery_requests', {
  ...scope(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  deliveryIds: uuid('delivery_ids').array().notNull(),
});
