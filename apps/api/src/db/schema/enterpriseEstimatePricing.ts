import { integer, jsonb, pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { ProjectEstimatePricingCalculation } from '@fieldline/contracts';
import type { z } from 'zod';

export const projectEstimatePricingCalculations = pgSchema('enterprise_suite').table(
  'project_estimate_pricing_calculations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    estimateRevisionId: uuid('estimate_revision_id').notNull(),
    usedEstimateVersion: integer('used_estimate_version').notNull(),
    savedEstimateVersion: integer('saved_estimate_version').notNull(),
    calculation: jsonb('calculation')
      .$type<z.infer<typeof ProjectEstimatePricingCalculation>>()
      .notNull(),
    createdByUserId: uuid('created_by_user_id').notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
);
