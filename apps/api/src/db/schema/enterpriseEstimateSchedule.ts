import {
  date,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { EstimateScheduleDraft } from '@fieldline/contracts';
import type { z } from 'zod';

export const projectEstimateScheduleDrafts = pgSchema('enterprise_suite').table(
  'project_estimate_schedule_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    estimateRevisionId: uuid('estimate_revision_id').notNull(),
    estimateVersion: integer('estimate_version').notNull(),
    templateRevisionId: uuid('template_revision_id').notNull(),
    templateName: text('template_name').notNull(),
    plannedStart: date('planned_start').notNull(),
    tasks: jsonb('tasks').$type<z.infer<typeof EstimateScheduleDraft>['tasks']>().notNull(),
    revision: integer('revision').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    publishedByUserId: uuid('published_by_user_id'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publicationReason: text('publication_reason'),
    publicationRequestId: uuid('publication_request_id'),
    publicationRequestHash: varchar('publication_request_hash', { length: 64 }),
  },
);
