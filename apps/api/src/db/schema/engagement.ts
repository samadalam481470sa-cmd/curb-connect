// Tables owned by the `engagement` module: customer view links for invoices, proposals and
// estimates (opened / clicked / signed tracking) and milestone payment schedules tied to job
// schedule milestones. Only the SHA-256 of a view-link token is the lookup key; the token
// itself is sealed with SESSION_SECRET so email workers can rebuild the link (same pattern
// as portal_tokens). An open is recorded only when the customer actually visits the link —
// email open pixels are blocked by many mail clients, so nothing here claims an open that
// was not recorded. Milestone payment amounts/dates are contractor-entered; null means not
// entered yet, never $0.
import { date, integer, text, uuid } from 'drizzle-orm/pg-core';
import { currencyColumn, minorUnits, revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';
import { invoices } from './invoices';
import { drawRequests } from './jobCost';
import { jobs } from './jobs';
import { progressBillingApplications } from './progressBilling';
import { scheduleTasks } from './projectManagement';
import { proposalVersions } from './proposals';

export const documentEngagements = tenantTable(
  'document_engagements',
  {
    /** 'invoice' | 'proposal' | 'estimate' (contracts EngagementSubjectTypeSchema). */
    subjectType: text('subject_type')
      .$type<'invoice' | 'proposal' | 'estimate'>()
      .notNull(),
    subjectId: uuid('subject_id').notNull(),
    /** The proposal version this link points at; null for invoices and estimates. */
    subjectVersionId: uuid('subject_version_id'),
    tokenHash: text('token_hash').notNull(),
    /** Link token sealed with SESSION_SECRET so email workers can rebuild the link. */
    sealedToken: text('sealed_token'),
    recipientName: text('recipient_name'),
    recipientEmail: text('recipient_email'),
    expiresAt: tsColumn('expires_at').notNull(),
    revokedAt: tsColumn('revoked_at'),
    createdByUserId: uuid('created_by_user_id'),
    /** Member to notify on first open (the member who sent the document), when known. */
    notifyUserId: uuid('notify_user_id'),
    firstOpenedAt: tsColumn('first_opened_at'),
    lastOpenedAt: tsColumn('last_opened_at'),
    openCount: integer('open_count').notNull().default(0),
    firstClickedAt: tsColumn('first_clicked_at'),
    lastClickedAt: tsColumn('last_clicked_at'),
    clickCount: integer('click_count').notNull().default(0),
    /** Set only when the customer actually signed (typed-name attestation). */
    signedAt: tsColumn('signed_at'),
    signerName: text('signer_name'),
    /** SHA-256 of the document terms that were signed. */
    documentSha256: text('document_sha256'),
    /** Signature envelope carrying the event log, when signed. */
    envelopeId: uuid('envelope_id'),
    /** When the first-open notification was sent (dedupe guard). */
    notifiedFirstOpenAt: tsColumn('notified_first_open_at'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.uniq('tokenHash'),
    h.idx('orgId', 'subjectType', 'subjectId'),
    h.fk('subjectVersionId', () => proposalVersions),
  ],
);

export const milestonePayments = tenantTable(
  'milestone_payments',
  {
    jobId: uuid('job_id').notNull(),
    /** Schedule milestone (task) this payment is tied to; null when unlinked. */
    scheduleTaskId: uuid('schedule_task_id'),
    title: text('title').notNull(),
    /** Contractor-entered amount; null = not entered yet (never shown as $0). */
    amountMinor: minorUnits('amount_minor'),
    currency: currencyColumn(),
    /** Contractor-entered due date; null = not set. */
    dueOn: date('due_on'),
    status: text('status')
      .$type<'planned' | 'due' | 'invoiced' | 'paid' | 'waived'>()
      .notNull()
      .default('planned'),
    drawRequestId: uuid('draw_request_id'),
    progressApplicationId: uuid('progress_application_id'),
    invoiceId: uuid('invoice_id'),
    paidAt: tsColumn('paid_at'),
    note: text('note'),
    sortOrder: integer('sort_order').notNull().default(0),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('scheduleTaskId', () => scheduleTasks),
    h.fk('drawRequestId', () => drawRequests),
    h.fk('progressApplicationId', () => progressBillingApplications),
    h.fk('invoiceId', () => invoices),
    h.idx('orgId', 'jobId', 'sortOrder'),
    h.idx('orgId', 'jobId', 'status'),
  ],
);
