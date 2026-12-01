// Product Ledger contracts: one budget ledger per job that holds the
// budget worksheet, versioned estimates and actuals together. Lines are
// grouped by division/trade and carry takeoff quantities linked from
// stored estimates and plan-takeoff measurements. A budget version is
// locked as the baseline only after both parties approve it (builder +
// customer, typed-name attestation). Once locked, lines change only
// through formal change orders, which create a new version; prior
// versions stay readable. Every amount is contractor-entered or carried
// from a stored record — a blank price stays "Price missing", never $0,
// and a total over unpriced lines is labeled partial, never invented.
import { z } from 'zod';
import { CurrencyCodeSchema, IsoDateTimeSchema, UuidSchema } from './common';

// ---------------------------------------------------------------- statuses

/** Ledger lifecycle: open (editable draft) → locked (baseline approved). */
export const LEDGER_STATUSES = ['open', 'locked'] as const;
export const LedgerStatusSchema = z.enum(LEDGER_STATUSES);
export type LedgerStatus = z.infer<typeof LedgerStatusSchema>;

export const BUDGET_VERSION_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'superseded',
] as const;
export const BudgetVersionStatusSchema = z.enum(BUDGET_VERSION_STATUSES);
export type BudgetVersionStatus = z.infer<typeof BudgetVersionStatusSchema>;

/** A priced scope line, or an allowance carried at an entered amount. */
export const BUDGET_LINE_KINDS = ['work', 'allowance'] as const;
export const BudgetLineKindSchema = z.enum(BUDGET_LINE_KINDS);
export type BudgetLineKind = z.infer<typeof BudgetLineKindSchema>;

/** Where a line came from. 'manual' = typed in on the ledger screen. */
export const BUDGET_LINE_SOURCES = [
  'manual',
  'estimate',
  'takeoff',
  'job_cost',
  'change_order',
] as const;
export const BudgetLineSourceSchema = z.enum(BUDGET_LINE_SOURCES);
export type BudgetLineSource = z.infer<typeof BudgetLineSourceSchema>;

/**
 * How much trust to put in a line amount:
 *  - entered: quantity and price both entered by the contractor;
 *  - estimate: carried from a stored estimate revision, not yet re-priced;
 *  - takeoff: quantity measured on a plan sheet, price entered;
 *  - missing: quantity or price is blank, so there is no amount.
 */
export const BUDGET_LINE_CONFIDENCE = ['entered', 'estimate', 'takeoff', 'missing'] as const;
export const BudgetLineConfidenceSchema = z.enum(BUDGET_LINE_CONFIDENCE);
export type BudgetLineConfidence = z.infer<typeof BudgetLineConfidenceSchema>;

/** The two parties whose approval locks a budget version. */
export const APPROVAL_PARTIES = ['builder', 'customer'] as const;
export const ApprovalPartySchema = z.enum(APPROVAL_PARTIES);
export type ApprovalParty = z.infer<typeof ApprovalPartySchema>;

// ---------------------------------------------------------------- records

export const BudgetLineSchema = z.object({
  id: UuidSchema,
  ledgerId: UuidSchema,
  versionId: UuidSchema,
  costCode: z.string(),
  /** CSI-style division as entered, e.g. "03 Concrete". Null = not entered. */
  division: z.string().nullable(),
  trade: z.string().nullable(),
  label: z.string(),
  kind: BudgetLineKindSchema,
  /** Measured or entered quantity; null = not entered, never assumed. */
  quantity: z.number().nullable(),
  unit: z.string().nullable(),
  /** Contractor-entered unit price; null = "Price missing". */
  unitPriceMinor: z.number().int().nullable(),
  /** quantity × unit price (or an entered lump sum); null when either input is missing. */
  amountMinor: z.number().int().nullable(),
  sourceType: BudgetLineSourceSchema,
  sourceId: UuidSchema.nullable(),
  sourceLabel: z.string().nullable(),
  confidence: BudgetLineConfidenceSchema,
  sortOrder: z.number().int(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type BudgetLine = z.infer<typeof BudgetLineSchema>;

export const BudgetVersionSchema = z.object({
  id: UuidSchema,
  ledgerId: UuidSchema,
  versionNumber: z.number().int(),
  status: BudgetVersionStatusSchema,
  /** The change order that created this version, when it came from one. */
  changeOrderId: UuidSchema.nullable(),
  changeOrderNumber: z.string().nullable(),
  /** Sum of priced lines; null when no line is priced. Partial when unpricedLineCount > 0. */
  totalMinor: z.number().int().nullable(),
  unpricedLineCount: z.number().int(),
  lineCount: z.number().int(),
  note: z.string().nullable(),
  createdByUserId: UuidSchema.nullable(),
  frozenAt: IsoDateTimeSchema.nullable(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type BudgetVersion = z.infer<typeof BudgetVersionSchema>;

export const BudgetApprovalSchema = z.object({
  id: UuidSchema,
  ledgerId: UuidSchema,
  versionId: UuidSchema,
  party: ApprovalPartySchema,
  signerName: z.string(),
  /** SHA-256 of the exact version content that was approved. */
  documentSha256: z.string(),
  method: z.string(),
  recordedByUserId: UuidSchema.nullable(),
  approvedAt: IsoDateTimeSchema,
});
export type BudgetApproval = z.infer<typeof BudgetApprovalSchema>;

export const BudgetLedgerSchema = z.object({
  id: UuidSchema,
  jobId: UuidSchema,
  jobNumber: z.string(),
  jobTitle: z.string(),
  label: z.string(),
  status: LedgerStatusSchema,
  currency: CurrencyCodeSchema,
  estimateId: UuidSchema.nullable(),
  estimateNumber: z.string().nullable(),
  estimateRevisionId: UuidSchema.nullable(),
  takeoffProjectId: UuidSchema.nullable(),
  /** The first approved version — the locked baseline. Null until locked. */
  baselineVersionId: UuidSchema.nullable(),
  baselineVersionNumber: z.number().int().nullable(),
  /** The latest approved version (baseline until a change-order version is approved). */
  currentApprovedVersionId: UuidSchema.nullable(),
  currentApprovedVersionNumber: z.number().int().nullable(),
  latestVersionNumber: z.number().int(),
  revision: z.number().int(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type BudgetLedger = z.infer<typeof BudgetLedgerSchema>;

export const BudgetLedgerListSchema = z.object({ items: z.array(BudgetLedgerSchema) });

export const BudgetLedgerDetailSchema = z.object({
  ledger: BudgetLedgerSchema,
  versions: z.array(BudgetVersionSchema),
  approvals: z.array(BudgetApprovalSchema),
  /** Lines of the latest version (the working draft, or the newest approved one). */
  lines: z.array(BudgetLineSchema),
  /** True when direct line edits are refused because the baseline is locked. */
  linesLocked: z.boolean(),
  linesLockedReason: z.string().nullable(),
});
export type BudgetLedgerDetail = z.infer<typeof BudgetLedgerDetailSchema>;

// ---------------------------------------------------------------- ledger view (piece 1)

export const LedgerViewLineSchema = BudgetLineSchema.extend({
  /** Actuals recorded against this cost code (job-cost entries only). */
  actualMinor: z.number().int(),
  actualEntryCount: z.number().int(),
  /** budget − actual; null when the line has no amount. */
  remainingMinor: z.number().int().nullable(),
});
export type LedgerViewLine = z.infer<typeof LedgerViewLineSchema>;

export const LedgerViewGroupSchema = z.object({
  /** Division as entered, or "No division entered". */
  division: z.string(),
  lines: z.array(LedgerViewLineSchema),
  budgetMinor: z.number().int().nullable(),
  actualMinor: z.number().int(),
  unpricedLineCount: z.number().int(),
});
export type LedgerViewGroup = z.infer<typeof LedgerViewGroupSchema>;

export const LedgerEstimateRevisionSummarySchema = z.object({
  id: UuidSchema,
  revisionNumber: z.number().int(),
  status: z.string(),
  totalMinor: z.number().int(),
  isCurrent: z.boolean(),
  isApproved: z.boolean(),
  createdAt: IsoDateTimeSchema,
});
export type LedgerEstimateRevisionSummary = z.infer<typeof LedgerEstimateRevisionSummarySchema>;

export const LedgerViewSchema = z.object({
  ledger: BudgetLedgerSchema,
  version: BudgetVersionSchema,
  groups: z.array(LedgerViewGroupSchema),
  /** Sum of priced lines in the shown version; null when nothing is priced. */
  totalBudgetMinor: z.number().int().nullable(),
  totalActualMinor: z.number().int(),
  unpricedLineCount: z.number().int(),
  /** Actuals on cost codes that have no budget line in this version. */
  unbudgetedActuals: z.array(
    z.object({
      costCode: z.string(),
      actualMinor: z.number().int(),
      entryCount: z.number().int(),
    }),
  ),
  /** The linked estimate and its revisions, when the ledger is tied to one. */
  estimate: z
    .object({
      id: UuidSchema,
      number: z.string(),
      status: z.string(),
      revisions: z.array(LedgerEstimateRevisionSummarySchema),
    })
    .nullable(),
  baselineTotalMinor: z.number().int().nullable(),
  /** Shown-version total minus baseline total; null when either is unknown. */
  varianceFromBaselineMinor: z.number().int().nullable(),
});
export type LedgerView = z.infer<typeof LedgerViewSchema>;

// ---------------------------------------------------------------- requests

export const CreateBudgetLedgerRequestSchema = z.object({
  jobId: UuidSchema,
  label: z.string().trim().min(1).max(200),
  estimateId: UuidSchema.nullable().optional(),
  takeoffProjectId: UuidSchema.nullable().optional(),
  /**
   * Where version 1 lines come from: the linked estimate's current
   * revision, the job's existing job-cost budget lines, or nothing.
   */
  seedFrom: z.enum(['estimate', 'job_cost', 'none']).default('none'),
});
export type CreateBudgetLedgerRequest = z.infer<typeof CreateBudgetLedgerRequestSchema>;

export const CreateBudgetLineRequestSchema = z.object({
  costCode: z.string().trim().min(1).max(24),
  division: z.string().trim().max(120).nullable().optional(),
  trade: z.string().trim().max(80).nullable().optional(),
  label: z.string().trim().min(1).max(300),
  kind: BudgetLineKindSchema.default('work'),
  quantity: z.number().min(0).max(1_000_000_000).nullable().optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  unitPriceMinor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  /** Entered lump sum for allowance lines; used when quantity × price is not available. */
  amountMinor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
});
export type CreateBudgetLineRequest = z.infer<typeof CreateBudgetLineRequestSchema>;

export const UpdateBudgetLineRequestSchema = z.object({
  costCode: z.string().trim().min(1).max(24).optional(),
  division: z.string().trim().max(120).nullable().optional(),
  trade: z.string().trim().max(80).nullable().optional(),
  label: z.string().trim().min(1).max(300).optional(),
  kind: BudgetLineKindSchema.optional(),
  quantity: z.number().min(0).max(1_000_000_000).nullable().optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  unitPriceMinor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  amountMinor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
});
export type UpdateBudgetLineRequest = z.infer<typeof UpdateBudgetLineRequestSchema>;

export const CreateLineFromMeasurementRequestSchema = z.object({
  measurementId: UuidSchema,
  costCode: z.string().trim().min(1).max(24),
  division: z.string().trim().max(120).nullable().optional(),
  trade: z.string().trim().max(80).nullable().optional(),
  /** Defaults to the measurement label. */
  label: z.string().trim().min(1).max(300).optional(),
  kind: BudgetLineKindSchema.default('work'),
  unitPriceMinor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
});
export type CreateLineFromMeasurementRequest = z.infer<
  typeof CreateLineFromMeasurementRequestSchema
>;

export const ApproveBudgetVersionRequestSchema = z.object({
  party: ApprovalPartySchema,
  signerName: z.string().trim().min(2).max(200),
  typedSignature: z.string().trim().min(2).max(200),
  consent: z.literal(true),
});
export type ApproveBudgetVersionRequest = z.infer<typeof ApproveBudgetVersionRequestSchema>;

export const BudgetApprovalResultSchema = z.object({
  ledger: BudgetLedgerSchema,
  version: BudgetVersionSchema,
  approvals: z.array(BudgetApprovalSchema),
  /** True when this approval completed the dual-party lock. */
  locked: z.boolean(),
});
export type BudgetApprovalResult = z.infer<typeof BudgetApprovalResultSchema>;

// ---------------------------------------------------------------- change orders (piece 3)

export const LedgerChangeOrderAdjustmentSchema = z.object({
  costCode: z.string().trim().min(1).max(24),
  /** Required when the adjustment creates a new line. */
  label: z.string().trim().max(300).optional(),
  division: z.string().trim().max(120).nullable().optional(),
  trade: z.string().trim().max(80).nullable().optional(),
  kind: BudgetLineKindSchema.optional(),
  quantity: z.number().min(0).max(1_000_000_000).nullable().optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  unitPriceMinor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  /** Relative change to the line amount (may be negative for credits). */
  amountDeltaMinor: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000).optional(),
  /** Absolute new line amount; use instead of a delta for unpriced lines. */
  setAmountMinor: z.number().int().min(0).max(1_000_000_000_000).optional(),
});
export type LedgerChangeOrderAdjustment = z.infer<typeof LedgerChangeOrderAdjustmentSchema>;

export const CreateLedgerChangeOrderRequestSchema = z.object({
  /** Change order number; generated per job when omitted. */
  number: z.string().trim().min(1).max(50).optional(),
  title: z.string().trim().min(2).max(300),
  reason: z.string().trim().min(3).max(5000),
  adjustments: z.array(LedgerChangeOrderAdjustmentSchema).min(1).max(200),
  scheduleImpactDays: z.number().int().min(0).max(3650).default(0),
});
export type CreateLedgerChangeOrderRequest = z.infer<typeof CreateLedgerChangeOrderRequestSchema>;

export const LedgerChangeOrderSchema = z.object({
  id: UuidSchema,
  number: z.string(),
  jobId: UuidSchema,
  status: z.string(),
  title: z.string(),
  reason: z.string(),
  adjustments: z.array(LedgerChangeOrderAdjustmentSchema),
  amountDeltaMinor: z.number().int(),
  scheduleImpactDays: z.number().int(),
  /** Set once the change order has been applied to the ledger. */
  appliedVersionId: UuidSchema.nullable(),
  appliedVersionNumber: z.number().int().nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type LedgerChangeOrder = z.infer<typeof LedgerChangeOrderSchema>;

export const LedgerChangeOrderListSchema = z.object({
  items: z.array(LedgerChangeOrderSchema),
});

export const ApplyChangeOrderResultSchema = z.object({
  version: BudgetVersionSchema,
  lines: z.array(BudgetLineSchema),
  /** True when this call created the version; false when it already existed. */
  created: z.boolean(),
});
export type ApplyChangeOrderResult = z.infer<typeof ApplyChangeOrderResultSchema>;

// ---------------------------------------------------------------- plan changes (piece 4)

export const PlanChangeSchema = z.object({
  lineId: UuidSchema,
  costCode: z.string(),
  label: z.string(),
  measurementId: UuidSchema.nullable(),
  measurementLabel: z.string().nullable(),
  /** Quantity snapshotted on the budget line. */
  budgetedQuantity: z.number().nullable(),
  /** Quantity on the stored measurement now; null when unmeasurable or inactive. */
  currentQuantity: z.number().nullable(),
  unit: z.string().nullable(),
  state: z.enum(['quantity_changed', 'measurement_inactive', 'quantity_now_unknown']),
  /** Suggested change-order amount delta when the line is priced; null otherwise. */
  suggestedDeltaMinor: z.number().int().nullable(),
});
export type PlanChange = z.infer<typeof PlanChangeSchema>;

export const PlanChangesResultSchema = z.object({
  changes: z.array(PlanChangeSchema),
  /** Set when the linked estimate has a newer revision than the one seeded from. */
  estimateUpdate: z
    .object({
      estimateId: UuidSchema,
      estimateNumber: z.string(),
      seededRevisionNumber: z.number().int().nullable(),
      currentRevisionNumber: z.number().int(),
      seededTotalMinor: z.number().int().nullable(),
      currentTotalMinor: z.number().int(),
    })
    .nullable(),
  /** Plain-language prompts; the budget is never auto-adjusted. */
  prompts: z.array(z.string()),
});
export type PlanChangesResult = z.infer<typeof PlanChangesResultSchema>;

// ---------------------------------------------------------------- recompute (piece 6)

export const RecomputeBudgetRequestSchema = z.object({
  /** Contractor-entered unit-cost overrides by cost code. */
  overrides: z
    .array(
      z.object({
        costCode: z.string().trim().min(1).max(24),
        unitPriceMinor: z.number().int().min(0).max(1_000_000_000_000),
      }),
    )
    .max(200)
    .default([]),
  /** Pull current quantities from linked takeoff measurements. */
  refreshQuantities: z.boolean().default(true),
  /** False = preview only. True writes the recomputed lines (open draft only). */
  apply: z.boolean().default(false),
});
export type RecomputeBudgetRequest = z.infer<typeof RecomputeBudgetRequestSchema>;

export const RecomputeLineResultSchema = z.object({
  lineId: UuidSchema,
  costCode: z.string(),
  label: z.string(),
  before: z.object({
    quantity: z.number().nullable(),
    unitPriceMinor: z.number().int().nullable(),
    amountMinor: z.number().int().nullable(),
    confidence: BudgetLineConfidenceSchema,
  }),
  after: z.object({
    quantity: z.number().nullable(),
    unitPriceMinor: z.number().int().nullable(),
    amountMinor: z.number().int().nullable(),
    confidence: BudgetLineConfidenceSchema,
  }),
  changed: z.boolean(),
  /** Why the after-amount is what it is, in plain words. */
  basis: z.string(),
});
export type RecomputeLineResult = z.infer<typeof RecomputeLineResultSchema>;

export const RecomputeBudgetResultSchema = z.object({
  applied: z.boolean(),
  lines: z.array(RecomputeLineResultSchema),
  beforeTotalMinor: z.number().int().nullable(),
  afterTotalMinor: z.number().int().nullable(),
  unpricedLineCount: z.number().int(),
  notes: z.array(z.string()),
});
export type RecomputeBudgetResult = z.infer<typeof RecomputeBudgetResultSchema>;

// ---------------------------------------------------------------- export + trail (piece 5)

export const BudgetExportSchema = z.discriminatedUnion('format', [
  z.object({
    format: z.literal('csv'),
    filename: z.string(),
    csv: z.string(),
  }),
  z.object({
    format: z.literal('pdf'),
    filename: z.string(),
    contentBase64: z.string(),
    sha256Hex: z.string(),
    pages: z.number().int(),
  }),
]);
export type BudgetExport = z.infer<typeof BudgetExportSchema>;

export const LedgerTrailEntrySchema = z.object({
  id: UuidSchema,
  occurredAt: IsoDateTimeSchema,
  action: z.string(),
  actorLabel: z.string().nullable(),
  actorUserId: UuidSchema.nullable(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  reason: z.string().nullable(),
});
export type LedgerTrailEntry = z.infer<typeof LedgerTrailEntrySchema>;

export const LedgerTrailSchema = z.object({ items: z.array(LedgerTrailEntrySchema) });

// ---------------------------------------------------------------- pickers

/** Estimates on a job, offered when creating a ledger. */
export const LedgerEstimateOptionSchema = z.object({
  id: UuidSchema,
  number: z.string(),
  status: z.string(),
  currentRevisionNumber: z.number().int().nullable(),
  currentRevisionTotalMinor: z.number().int().nullable(),
});
export type LedgerEstimateOption = z.infer<typeof LedgerEstimateOptionSchema>;

export const LedgerEstimateOptionListSchema = z.object({
  items: z.array(LedgerEstimateOptionSchema),
});

/** Active plan-takeoff measurements on a ledger's linked project. */
export const LedgerMeasurementOptionSchema = z.object({
  id: UuidSchema,
  label: z.string(),
  kind: z.string(),
  trade: z.string().nullable(),
  quantity: z.number().nullable(),
  unit: z.string(),
});
export type LedgerMeasurementOption = z.infer<typeof LedgerMeasurementOptionSchema>;

export const LedgerMeasurementOptionListSchema = z.object({
  items: z.array(LedgerMeasurementOptionSchema),
});

// ---------------------------------------------------------------- labels

export const LEDGER_STATUS_LABELS: Record<LedgerStatus, string> = {
  open: 'Open',
  locked: 'Locked baseline',
};

export const BUDGET_VERSION_STATUS_LABELS: Record<BudgetVersionStatus, string> = {
  draft: 'Draft',
  pending_approval: 'Awaiting approval',
  approved: 'Approved',
  superseded: 'Superseded',
};

export const BUDGET_LINE_KIND_LABELS: Record<BudgetLineKind, string> = {
  work: 'Work',
  allowance: 'Allowance',
};

export const BUDGET_LINE_SOURCE_LABELS: Record<BudgetLineSource, string> = {
  manual: 'Entered',
  estimate: 'Estimate',
  takeoff: 'Plan takeoff',
  job_cost: 'Job cost budget',
  change_order: 'Change order',
};

export const BUDGET_LINE_CONFIDENCE_LABELS: Record<BudgetLineConfidence, string> = {
  entered: 'Entered price',
  estimate: 'Estimate price',
  takeoff: 'Measured quantity',
  missing: 'Price missing',
};

export const APPROVAL_PARTY_LABELS: Record<ApprovalParty, string> = {
  builder: 'Builder',
  customer: 'Customer',
};
