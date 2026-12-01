import type { TakeoffTileManifest, TakeoffTileStatus } from '@fieldline/contracts';
import { integer, jsonb, pgSchema, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

type Status = z.infer<typeof TakeoffTileStatus>;
const suite = pgSchema('enterprise_suite');
const time = (column: string) => timestamp(column, { withTimezone: true }).notNull().defaultNow();

export const enterpriseTakeoffTilePreparations = suite.table('takeoff_tile_preparations', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  planId: uuid('plan_id').notNull(),
  sheetId: uuid('sheet_id').notNull(),
  sourceVersionId: uuid('source_version_id').notNull(),
  revision: integer('revision').notNull().default(1),
  state: varchar('state', { length: 15 }).$type<Exclude<Status['state'], 'unprepared'>>().notNull(),
  errorCode: varchar('error_code', { length: 40 }).$type<Status['errorCode']>(),
  manifest: jsonb('manifest').$type<z.infer<typeof TakeoffTileManifest>>(),
  objectGeneration: uuid('object_generation'),
  requestId: uuid('request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  requestedByUserId: uuid('requested_by_user_id').notNull(),
  createdAt: time('created_at'),
  updatedAt: time('updated_at'),
});
