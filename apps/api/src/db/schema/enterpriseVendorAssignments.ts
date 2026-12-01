import type { VendorProjectScopeGrant } from '@fieldline/contracts';
import { boolean, integer, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
export const vendorProjectAssignmentPolicies = suite.table('vendor_project_assignment_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  revision: integer('revision').notNull(),
  marketRegion: varchar('market_region', { length: 6 }).notNull(),
  acceptingAssignments: boolean('accepting_assignments').notNull(),
  capacity: integer('capacity').notNull(),
  managerMembershipId: uuid('manager_membership_id'),
  reason: text('reason').notNull(),
  recordedByUserId: uuid('recorded_by_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
});

export const vendorProjectAssignments = suite.table('vendor_project_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  tradeId: uuid('trade_id').notNull(),
  scopeGrant: text('scope_grant').$type<z.infer<typeof VendorProjectScopeGrant>>().notNull(),
  policyId: uuid('policy_id').notNull(),
  qualificationDecisionId: uuid('qualification_decision_id').notNull(),
  projectName: text('project_name').notNull(),
  vendorLegalName: text('vendor_legal_name').notNull(),
  tradeName: text('trade_name').notNull(),
  approvedTradeScope: text('approved_trade_scope'),
  approvedTradeRevision: integer('approved_trade_revision').notNull(),
  assignmentReason: text('assignment_reason').notNull(),
  assignedByUserId: uuid('assigned_by_user_id').notNull(),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
});
