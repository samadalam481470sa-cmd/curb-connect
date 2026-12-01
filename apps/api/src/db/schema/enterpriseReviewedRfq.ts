import { boolean, integer, jsonb, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { ReviewedRfqCostCode, ReviewedRfqDocument } from '@fieldline/contracts';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
const receipt = () => ({
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});
const org = () => uuid('org_id').notNull();
const project = () => uuid('project_id').notNull();
const time = (name: string) => timestamp(name, { withTimezone: true });
export const enterpriseBidScopeTemplates = suite.table('bid_scope_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: org(),
  tradeId: uuid('trade_id').notNull(),
  trade: varchar('trade', { length: 100 }).notNull(),
  name: varchar('name', { length: 180 }).notNull(),
  scope: text('scope').notNull(),
  revision: integer('revision').notNull(),
  reason: varchar('reason', { length: 700 }).notNull(),
  approvedByUserId: uuid('approved_by_user_id').notNull(),
  approvedAt: time('approved_at').notNull().defaultNow(),
  ...receipt(),
});
export const enterpriseReviewedRfqs = suite.table('bid_reviewed_rfqs', {
  packageId: uuid('package_id').primaryKey(),
  orgId: org(),
  projectId: project(),
  title: varchar('title', { length: 180 }).notNull(),
  tradeId: uuid('trade_id').notNull(),
  trade: varchar('trade', { length: 100 }).notNull(),
  templateRevisionId: uuid('template_revision_id').notNull(),
  templateName: varchar('template_name', { length: 180 }).notNull(),
  templateRevision: integer('template_revision').notNull(),
  templateScope: text('template_scope').notNull(),
  scope: text('scope').notNull(),
  dueAt: time('due_at').notNull(),
  allowAlternates: boolean('allow_alternates').notNull().default(false),
  siteVisitRequired: boolean('site_visit_required').notNull().default(false),
  autoRemind: boolean('auto_remind').notNull().default(true),
  documents: jsonb('documents').$type<z.infer<typeof ReviewedRfqDocument>[]>().notNull(),
  costCodes: jsonb('cost_codes').$type<z.infer<typeof ReviewedRfqCostCode>[]>().notNull(),
  preparedByUserId: uuid('prepared_by_user_id').notNull(),
  preparedAt: time('prepared_at').notNull().defaultNow(),
  ...receipt(),
});
export const enterpriseReviewedRfqIssues = suite.table('bid_reviewed_rfq_issues', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: org(),
  projectId: project(),
  packageId: uuid('package_id').notNull(),
  packageRevision: integer('package_revision').notNull(),
  reason: varchar('reason', { length: 700 }).notNull(),
  issuedByUserId: uuid('issued_by_user_id').notNull(),
  issuedAt: time('issued_at').notNull().defaultNow(),
  ...receipt(),
});
