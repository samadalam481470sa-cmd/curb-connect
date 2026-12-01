import type { RfqResponse } from '@fieldline/contracts';
import {
  bigint,
  customType,
  date,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const scope = () => ({
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
  invitationId: uuid('invitation_id').notNull(),
});
const minor = (column: string) => bigint(column, { mode: 'number' }).notNull();

export const enterpriseRfqResponses = suite.table('bid_rfq_responses', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  deliveryId: uuid('delivery_id').notNull(),
  revision: integer('revision').notNull(),
  currency: varchar('currency', { length: 3 }).notNull(),
  lines: jsonb('lines').$type<z.infer<typeof RfqResponse>['lines']>().notNull(),
  alternates: jsonb('alternates')
    .$type<z.infer<typeof RfqResponse>['alternates']>()
    .notNull()
    .default([]),
  subtotalMinor: minor('subtotal_minor'),
  taxMinor: minor('tax_minor'),
  siteVisitConfirmation: text('site_visit_confirmation', { enum: ['attended', 'waived'] }),
  totalMinor: minor('total_minor'),
  inclusions: text('inclusions').array().notNull(),
  exclusions: text('exclusions').array().notNull(),
  leadTimeDays: integer('lead_time_days').notNull(),
  validUntil: date('valid_until').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

export const enterpriseRfqResponseAttachments = suite.table('bid_rfq_response_attachments', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  responseId: uuid('response_id').notNull(),
  position: integer('position').notNull(),
  filename: varchar('filename', { length: 120 }).notNull(),
  bytes: integer('bytes').notNull(),
  sha256Hex: varchar('sha256_hex', { length: 64 }).notNull(),
  pdfBytes: bytea('pdf_bytes').notNull(),
});
