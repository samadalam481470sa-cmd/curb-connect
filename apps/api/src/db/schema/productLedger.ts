// Tables owned by the `productLedger` module: the per-job budget ledger
// (budget worksheet + versioned estimates + actuals in one view).
//
//   * budget_ledgers: one ledger per job, optionally tied to a stored
//     estimate (and the revision it was seeded from) and/or a plan-takeoff
//     project. `baseline_version_id` is the first approved version; it is
//     a plain uuid here because budget_versions references this table —
//     the composite tenant FK is declared in migration 0148 instead
//     (same pattern as jobs.land_house_id).
//   * budget_versions: one worksheet version. Draft versions are
//     editable while the ledger is open; approval by both parties
//     (budget_approvals) freezes the version. A change order creates a
//     new version; approved versions are never edited, only superseded.
//   * budget_lines: the lines of one version. Amounts are
//     quantity × entered unit price, or an entered lump sum; NULL means
//     "not entered" and is shown as missing, never $0.
//   * budget_approvals: dual-party approval records (builder + customer)
//     with the SHA-256 of the exact version content approved.
import { integer, text, uuid } from 'drizzle-orm/pg-core';
import { currencyColumn, minorUnits, rateColumn, revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';
import { changeOrders } from './changeorders';
import { estimates, estimateRevisions } from './estimates';
import { jobs } from './jobs';
import { planTakeoffProjects } from './planTakeoff';

export type LedgerStatus = 'open' | 'locked';
export type BudgetVersionStatus = 'draft' | 'pending_approval' | 'approved' | 'superseded';
export type BudgetLineKind = 'work' | 'allowance';
export type BudgetLineSource = 'manual' | 'estimate' | 'takeoff' | 'job_cost' | 'change_order';
export type BudgetLineConfidence = 'entered' | 'estimate' | 'takeoff' | 'missing';
export type ApprovalParty = 'builder' | 'customer';

export const budgetLedgers = tenantTable(
  'budget_ledgers',
  {
    jobId: uuid('job_id').notNull(),
    label: text('label').notNull(),
    status: text('status').$type<LedgerStatus>().notNull().default('open'),
    currency: currencyColumn(),
    estimateId: uuid('estimate_id'),
    /** The estimate revision version 1 was seeded from, when seeded. */
    estimateRevisionId: uuid('estimate_revision_id'),
    takeoffProjectId: uuid('takeoff_project_id'),
    /** First approved version (the locked baseline). Plain uuid: FK in migration 0148. */
    baselineVersionId: uuid('baseline_version_id'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('jobId', () => jobs),
    h.fk('estimateId', () => estimates),
    h.fk('estimateRevisionId', () => estimateRevisions),
    h.fk('takeoffProjectId', () => planTakeoffProjects),
    h.idx('orgId', 'jobId'),
    h.idx('orgId', 'estimateId'),
  ],
);

export const budgetVersions = tenantTable(
  'budget_versions',
  {
    ledgerId: uuid('ledger_id').notNull(),
    versionNumber: integer('version_number').notNull(),
    status: text('status').$type<BudgetVersionStatus>().notNull().default('draft'),
    /** The change order that created this version, when it came from one. */
    changeOrderId: uuid('change_order_id'),
    /** Sum of priced lines at freeze time; NULL when no line is priced. */
    totalMinor: minorUnits('total_minor'),
    unpricedLineCount: integer('unpriced_line_count').notNull().default(0),
    note: text('note'),
    createdByUserId: uuid('created_by_user_id'),
    frozenAt: tsColumn('frozen_at'),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('ledgerId', () => budgetLedgers, 'cascade'),
    h.fk('changeOrderId', () => changeOrders),
    h.uniq('orgId', 'ledgerId', 'versionNumber'),
    h.idx('orgId', 'ledgerId', 'status'),
    h.idx('orgId', 'changeOrderId'),
  ],
);

export const budgetLines = tenantTable(
  'budget_lines',
  {
    ledgerId: uuid('ledger_id').notNull(),
    versionId: uuid('version_id').notNull(),
    costCode: text('cost_code').notNull(),
    division: text('division'),
    trade: text('trade'),
    label: text('label').notNull(),
    kind: text('kind').$type<BudgetLineKind>().notNull().default('work'),
    /** Measured or entered quantity; NULL = not entered. */
    quantity: rateColumn('quantity'),
    unit: text('unit'),
    /** Contractor-entered unit price; NULL = "Price missing". */
    unitPriceMinor: minorUnits('unit_price_minor'),
    /** quantity × unit price, or an entered lump sum; NULL when an input is missing. */
    amountMinor: minorUnits('amount_minor'),
    sourceType: text('source_type').$type<BudgetLineSource>().notNull().default('manual'),
    sourceId: uuid('source_id'),
    sourceLabel: text('source_label'),
    confidence: text('confidence').$type<BudgetLineConfidence>().notNull().default('missing'),
    sortOrder: integer('sort_order').notNull().default(0),
    revision: revisionColumn(),
  },
  (_t, h) => [
    h.fk('ledgerId', () => budgetLedgers, 'cascade'),
    h.fk('versionId', () => budgetVersions, 'cascade'),
    h.idx('orgId', 'versionId', 'sortOrder'),
    h.idx('orgId', 'ledgerId', 'costCode'),
  ],
);

export const budgetApprovals = tenantTable(
  'budget_approvals',
  {
    ledgerId: uuid('ledger_id').notNull(),
    versionId: uuid('version_id').notNull(),
    party: text('party').$type<ApprovalParty>().notNull(),
    signerName: text('signer_name').notNull(),
    /** SHA-256 of the exact version content approved (see logic.budgetVersionHash). */
    documentSha256: text('document_sha256').notNull(),
    method: text('method').notNull().default('typed_name_attestation'),
    recordedByUserId: uuid('recorded_by_user_id'),
    approvedAt: tsColumn('approved_at').notNull().defaultNow(),
  },
  (_t, h) => [
    h.fk('ledgerId', () => budgetLedgers, 'cascade'),
    h.fk('versionId', () => budgetVersions, 'cascade'),
    h.uniq('orgId', 'versionId', 'party'),
    h.idx('orgId', 'ledgerId'),
  ],
);
