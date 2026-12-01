import { bigint, integer, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { TakeoffCadSource, TakeoffImageSource } from '@fieldline/contracts';
import type { z } from 'zod';

type Receipt = z.infer<typeof TakeoffImageSource | typeof TakeoffCadSource>;
export const enterpriseTakeoffRasterSources = pgSchema('enterprise_suite').table(
  'takeoff_raster_sources',
  {
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    title: varchar('title', { length: 180 }).notNull(),
    filename: varchar('filename', { length: 200 }).notNull(),
    mediaType: text('media_type').$type<Receipt['mediaType']>().notNull(),
    storageKey: text('storage_key').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    sha256Hex: varchar('sha256_hex', { length: 64 }).notNull(),
    state: text('state').$type<Receipt['state']>().notNull(),
    errorCode: varchar('error_code', { length: 50 }).$type<Receipt['errorCode']>(),
    documentVersionId: uuid('document_version_id'),
    widthPixels: integer('width_pixels'),
    heightPixels: integer('height_pixels'),
    cadWidthPoints: integer('cad_width_points'),
    cadHeightPoints: integer('cad_height_points'),
    cadUnits: varchar('cad_units', { length: 30 }),
    revision: integer('revision').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').notNull(),
    retryRequestId: uuid('retry_request_id'),
    retryByUserId: uuid('retry_by_user_id'),
    retryBaseRevision: integer('retry_base_revision'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
);

export const enterpriseTakeoffRasterSourceRequests = pgSchema('enterprise_suite').table(
  'takeoff_raster_source_requests',
  {
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    createdByUserId: uuid('created_by_user_id').notNull(),
  },
);
