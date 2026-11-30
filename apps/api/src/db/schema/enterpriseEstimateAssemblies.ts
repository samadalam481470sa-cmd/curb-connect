import { jsonb, integer, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { EstimateAssemblyComponent, EnterpriseEstimateUnit } from '@fieldline/contracts';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');

export const estimateAssemblyRevisions = suite.table('estimate_assembly_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  assemblyId: uuid('assembly_id').notNull(),
  previousRevisionId: uuid('previous_revision_id'),
  revisionNumber: integer('revision_number').notNull(),
  name: text('name').notNull(),
  currency: varchar('currency', { length: 3 }).notNull(),
  driverUnit: text('driver_unit').$type<EnterpriseEstimateUnit>().notNull(),
  components: jsonb('components').$type<z.infer<typeof EstimateAssemblyComponent>[]>().notNull(),
  reason: text('reason').notNull(),
  publishedByUserId: uuid('published_by_user_id').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

export const projectEstimateAssemblyApplications = suite.table(
  'project_estimate_assembly_applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    estimateRevisionId: uuid('estimate_revision_id').notNull(),
    assemblyRevisionId: uuid('assembly_revision_id').notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    createdByUserId: uuid('created_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
);
