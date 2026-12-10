import type { DispatchDraftSnapshot } from '@fieldline/contracts';
import { integer, jsonb, pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const dispatchDraftRevisions = suite.table('dispatch_draft_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  draftId: uuid('draft_id').notNull(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  revision: integer('revision').notNull(),
  assignmentId: uuid('assignment_id').notNull(),
  lotId: uuid('lot_id').notNull(),
  purchaseOrderId: uuid('purchase_order_id').notNull(),
  snapshot: jsonb('snapshot').$type<z.infer<typeof DispatchDraftSnapshot>>().notNull(),
  createdByUserId: uuid('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});
