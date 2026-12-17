import type { DispatchCompletionSubmission } from '@fieldline/contracts';
import type { z } from 'zod';
import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
const scope = () => ({ orgId: uuid('org_id').notNull(), projectId: uuid('project_id').notNull() });
const time = (column: string) => timestamp(column, { withTimezone: true }).notNull();

export const dispatchOfferBatches = suite.table('dispatch_offer_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  draftId: uuid('draft_id').notNull(),
  draftRevision: integer('draft_revision').notNull(),
  purchaseOrderId: uuid('purchase_order_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  templateRevision: integer('template_revision').notNull(),
  issuedByUserId: uuid('issued_by_user_id').notNull(),
  issuedAt: time('issued_at').defaultNow(),
  expiresAt: time('expires_at'),
  requestKey: varchar('request_key', { length: 128 }).notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

export const dispatchOfferGrants = suite.table('dispatch_offer_grants', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  batchId: uuid('batch_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  recipientOrgId: uuid('recipient_org_id').notNull(),
  recipientUserId: uuid('recipient_user_id').notNull(),
  recipientEmail: text('recipient_email').notNull(),
  recipientCompanyName: text('recipient_company_name').notNull(),
  purpose: text('purpose', { enum: ['work_order'] }).notNull(),
});

export const dispatchOfferDeliveries = suite.table('dispatch_offer_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  grantId: uuid('grant_id').notNull(),
  attempt: integer('attempt').notNull(),
  status: text('status', {
    enum: ['queued', 'processing', 'confirmed', 'failed', 'unknown', 'not_connected'],
  }).notNull(),
  queuedByUserId: uuid('queued_by_user_id').notNull(),
  requestKey: varchar('request_key', { length: 128 }).notNull(),
  reason: text('reason'),
  queuedAt: time('queued_at').defaultNow(),
  updatedAt: time('updated_at').defaultNow(),
});

export const dispatchOfferResponses = suite.table('dispatch_offer_responses', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  grantId: uuid('grant_id').notNull(),
  recipientOrgId: uuid('recipient_org_id').notNull(),
  recipientUserId: uuid('recipient_user_id').notNull(),
  decision: text('decision', { enum: ['accepted', 'declined', 'change_requested'] }).notNull(),
  reason: text('reason'),
  acknowledgedScope: boolean('acknowledged_scope').notNull(),
  acknowledgedSchedule: boolean('acknowledged_schedule').notNull(),
  acknowledgedCompensation: boolean('acknowledged_compensation').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  recordedAt: time('recorded_at').defaultNow(),
});

export const dispatchCrewReservations = suite.table('dispatch_crew_reservations', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  responseId: uuid('response_id').notNull(),
  contractorOrgId: uuid('contractor_org_id').notNull(),
  crewId: uuid('crew_id').notNull(),
  scheduleRevision: integer('schedule_revision').notNull(),
  startsAt: time('starts_at'),
  endsAt: time('ends_at'),
  crewName: text('crew_name').notNull(),
  notes: text('notes'),
  confirmedByUserId: uuid('confirmed_by_user_id').notNull(),
  confirmedAt: time('confirmed_at').defaultNow(),
  clientRequestId: uuid('client_request_id').notNull(),
});

export const dispatchFieldEvents = suite.table('dispatch_field_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  reservationId: uuid('reservation_id').notNull(),
  contractorOrgId: uuid('contractor_org_id').notNull(),
  revision: integer('revision').notNull(),
  action: text('action', { enum: ['start', 'add_note', 'block', 'resolve_blocker'] }).notNull(),
  status: text('status', { enum: ['in_progress', 'blocked'] }).notNull(),
  note: text('note'),
  actorUserId: uuid('actor_user_id').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  deviceRecordedAt: time('device_recorded_at'),
  recordedAt: time('recorded_at').defaultNow(),
});

export const dispatchCompletionSubmissions = suite.table('dispatch_completion_submissions', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  reservationId: uuid('reservation_id').notNull(),
  contractorOrgId: uuid('contractor_org_id').notNull(),
  revision: integer('revision').notNull(),
  fieldRevision: integer('field_revision').notNull(),
  summary: text('summary').notNull(),
  answers: jsonb('checklist_results')
    .$type<z.infer<typeof DispatchCompletionSubmission>['answers']>()
    .notNull(),
  photos: jsonb('photo_evidence')
    .$type<z.infer<typeof DispatchCompletionSubmission>['photos']>()
    .notNull()
    .default([]),
  submittedByUserId: uuid('submitted_by_user_id').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  deviceRecordedAt: time('device_recorded_at'),
  submittedAt: time('submitted_at').defaultNow(),
});

export const dispatchCompletionReviews = suite.table('dispatch_completion_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  submissionId: uuid('submission_id').notNull(),
  step: text('step', { enum: ['inspection', 'decision', 'reopen'] }).notNull(),
  outcome: text('outcome', {
    enum: [
      'passed',
      'failed',
      'accepted',
      'partially_accepted',
      'rejected',
      'correction_requested',
      'reopened',
    ],
  }).notNull(),
  findings: text('findings'),
  reviewedByUserId: uuid('reviewed_by_user_id').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  recordedAt: time('recorded_at').defaultNow(),
});

export const dispatchCompletionCorrections = suite.table('dispatch_completion_corrections', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  submissionId: uuid('submission_id').notNull(),
  reservationId: uuid('reservation_id').notNull(),
  reviewId: uuid('review_id').notNull(),
  findings: text('findings').notNull(),
  openedAt: time('opened_at').defaultNow(),
});

export const dispatchAcceptedQuantities = suite.table('dispatch_accepted_quantities', {
  ...scope(),
  purchaseOrderId: uuid('purchase_order_id').notNull(),
  purchaseOrderRevision: integer('purchase_order_revision').notNull(),
  reviewId: uuid('review_id').notNull(),
  scopeCode: text('scope_code').notNull(),
  unit: text('unit').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 6 }).notNull(),
});
