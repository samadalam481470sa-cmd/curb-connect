import { z } from 'zod';
import { PurchaseSourceLine } from './enterprisePurchaseSourceLines';

const id = z.uuid();
const revision = z.number().int().positive();
const assignment = z.object({
  id,
  vendorId: id,
  vendorName: z.string(),
  tradeName: z.string(),
  scope: z.string(),
  scopeRevision: revision,
});
const order = z.object({
  id,
  vendorId: id,
  title: z.string(),
  revision,
  amountMinor: z.number().int().nonnegative(),
  address: z.string(),
});
const lot = z.object({ id, lotNumber: z.string(), address: z.string() });
const plan = z.object({
  id,
  filename: z.string(),
  revision,
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
});
const siteContact = z.strictObject({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(7).max(40),
});
const dispatchBudget = z.object({
  version: revision,
  allocationMinor: z.string().regex(/^\d+$/),
  committedMinor: z.string().regex(/^\d+$/),
  remainingMinor: z.string().regex(/^-?\d+$/),
});
export const DispatchDraftOptions = z.object({
  currency: z.string().length(3),
  budget: dispatchBudget.nullable(),
  assignments: z.array(assignment),
  purchaseOrders: z.array(order),
  lots: z.array(lot),
  plans: z.array(plan),
});
export const SaveDispatchDraft = z
  .strictObject({
    assignmentId: id,
    purchaseOrderId: id,
    purchaseOrderRevision: revision,
    lotId: id,
    requestedStartAt: z.iso.datetime({ offset: true }),
    requestedEndAt: z.iso.datetime({ offset: true }),
    planRevisionIds: z
      .array(id)
      .min(1)
      .max(30)
      .refine((values) => new Set(values).size === values.length, 'Select each plan only once.'),
    siteContact,
    safetyInstructions: z.string().trim().min(1).max(3000),
    clientRequestId: id,
  })
  .refine((input) => Date.parse(input.requestedEndAt) > Date.parse(input.requestedStartAt), {
    path: ['requestedEndAt'],
    message: 'The requested end must follow the start.',
  });
export const DispatchDraftSnapshot = z.object({
  builderName: z.string(),
  projectName: z.string(),
  assignment,
  purchaseOrder: order,
  lot,
  plans: z.array(plan),
  recipientEmail: z.email(),
  budget: dispatchBudget.nullable(),
  currency: z.string().length(3),
  requestedStartAt: z.iso.datetime(),
  requestedEndAt: z.iso.datetime(),
  siteContact,
  safetyInstructions: z.string(),
});
export const DispatchDraft = z.object({
  draftId: id,
  projectId: id,
  revision,
  createdAt: z.iso.datetime(),
  status: z.literal('draft'),
  snapshot: DispatchDraftSnapshot,
});
export const DispatchDraftList = z.object({ items: z.array(DispatchDraft) });

export const DispatchWorkOrderPreview = z.object({
  draftId: id,
  revision,
  recipientEmail: z.email(),
  builderName: z.string(),
  projectName: z.string(),
  vendorName: z.string(),
  tradeName: z.string(),
  scope: z.string(),
  scopeRevision: revision,
  purchaseOrderId: id,
  purchaseOrderRevision: revision,
  lotNumber: z.string(),
  address: z.string(),
  requestedStartAt: z.iso.datetime(),
  requestedEndAt: z.iso.datetime(),
  siteContact,
  safetyInstructions: z.string(),
  attachments: z.array(plan),
  compensation: z
    .object({ amountMinor: z.number().int().nonnegative(), currency: z.string().length(3) })
    .nullable(),
  subject: z.string(),
  body: z.string(),
});

export const DispatchApprovalPolicyChange = z.strictObject({
  separateSpendAboveMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(5).max(500),
});

export const DispatchApprovalPolicy = DispatchApprovalPolicyChange.extend({
  revision,
  createdAt: z.iso.datetime(),
});

export const DispatchApprovalPolicies = z.object({ revisions: z.array(DispatchApprovalPolicy) });

export const DispatchChecklistItem = z.object({
  itemNumber: z.number().int().positive(),
  label: z.string().trim().min(1).max(300),
  required: z.boolean(),
});
export const DispatchChecklistSnapshot = z.object({
  templateId: id,
  revision,
  name: z.string(),
  items: z.array(DispatchChecklistItem).min(1).max(100),
});
export const DispatchChecklistOption = DispatchChecklistSnapshot.omit({ items: true });

export const RequestDispatchApproval = z.strictObject({
  completionChecklist: z.strictObject({ templateId: id, revision }).nullish(),
  includeCompensation: z.boolean().default(true),
  clientRequestId: id,
});

const approvalStep = z.enum(['work_order', 'spend']);
const approvalOutcome = z.enum(['approved', 'returned']);

export const DecideDispatchApproval = z.strictObject({
  step: approvalStep,
  outcome: approvalOutcome,
  reason: z.string().trim().min(5).max(500),
  clientRequestId: id,
});

export const DispatchApproval = z.object({
  draftId: id,
  draftRevision: revision,
  status: z.enum(['pending_work_order', 'pending_spend', 'approved', 'returned']),
  policyRevision: revision,
  completionChecklist: DispatchChecklistSnapshot.nullable(),
  requiresSpendApproval: z.boolean(),
  includeCompensation: z.boolean(),
  amountMinor: z.number().int().nonnegative(),
  currency: z.string().length(3),
  scope: z.string(),
  requestedStartAt: z.iso.datetime(),
  requestedEndAt: z.iso.datetime(),
  budget: dispatchBudget,
  pdfSha256: z.string().regex(/^[a-f0-9]{64}$/),
  requestedAt: z.iso.datetime(),
  canDecide: z.boolean(),
  decisions: z.array(
    z.object({
      step: approvalStep,
      outcome: approvalOutcome,
      reason: z.string(),
      decidedAt: z.iso.datetime(),
    }),
  ),
});

const dispatchRecipient = z.strictObject({
  connectionId: id,
  companyName: z.string(),
  maskedEmail: z.string(),
});

const deliveryStatus = z.enum([
  'queued',
  'processing',
  'confirmed',
  'failed',
  'unknown',
  'not_connected',
]);

export const DispatchOfferResponse = z.object({
  id,
  offerId: id,
  draftId: id,
  draftRevision: revision,
  decision: z.enum(['accepted', 'declined', 'change_requested']),
  reason: z.string().nullable(),
  recordedAt: z.iso.datetime(),
});

export const DispatchIssueReceipt = z.object({
  batchId: id,
  draftId: id,
  draftRevision: revision,
  purchaseOrderId: id,
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  delivery: deliveryStatus,
  attempt: revision,
  recipient: dispatchRecipient,
  contractorResponse: DispatchOfferResponse.nullable(),
  contractorSchedule: z
    .object({
      crewName: z.string(),
      startsAt: z.iso.datetime(),
      endsAt: z.iso.datetime(),
    })
    .nullable(),
});

export const DispatchIssuePreview = z.object({
  draftId: id,
  draftRevision: revision,
  templateRevision: revision,
  purchaseOrderId: id,
  projectName: z.string(),
  vendorName: z.string(),
  address: z.string(),
  requestedStartAt: z.iso.datetime(),
  requestedEndAt: z.iso.datetime(),
  files: z.array(z.string()),
  recipients: z.array(dispatchRecipient),
  receipt: DispatchIssueReceipt.nullable(),
});

export const IssueDispatchWorkOrder = z.strictObject({
  connectionId: id,
  templateRevision: revision,
});

export const DecideDispatchOffer = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('accepted'),
    acknowledgedScope: z.literal(true),
    acknowledgedSchedule: z.literal(true),
    acknowledgedCompensation: z.literal(true),
    clientRequestId: id,
  }),
  z.strictObject({
    decision: z.enum(['declined', 'change_requested']),
    reason: z.string().trim().min(5).max(2000),
    clientRequestId: id,
  }),
]);

export const DispatchOfferDetail = DispatchWorkOrderPreview.omit({
  recipientEmail: true,
  subject: true,
  body: true,
}).extend({
  offerId: id,
  expiresAt: z.iso.datetime(),
  response: DispatchOfferResponse.nullable(),
});

export const ResendDispatchWorkOrder = z.strictObject({
  reason: z.string().trim().min(5).max(500),
});

export const DispatchOfferInbox = z.object({
  items: z.array(
    z.object({
      offerId: id,
      draftId: id,
      revision,
      status: z.enum(['awaiting_response', 'accepted', 'declined', 'change_requested']),
      builderName: z.string(),
      projectName: z.string(),
      tradeName: z.string(),
      requestedStartAt: z.iso.datetime(),
      requestedEndAt: z.iso.datetime(),
    }),
  ),
});

export const DispatchOfferOutcome = z.object({
  status: z.enum(['expired', 'replaced']),
  contact: siteContact,
});

export const ConfirmDispatchCrew = z.strictObject({
  crewId: id,
  notes: z.string().trim().max(2000).nullable(),
  clientRequestId: id,
});

export const DispatchCrewReservation = z.object({
  id,
  crewId: id,
  crewName: z.string(),
  scheduleRevision: revision,
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  notes: z.string().nullable(),
  confirmedAt: z.iso.datetime(),
});

export const DispatchCrewSchedule = z.object({
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  crews: z.array(
    z.object({
      id,
      name: z.string(),
      conflicts: z.array(z.object({ startsAt: z.iso.datetime(), endsAt: z.iso.datetime() })),
    }),
  ),
  reservation: DispatchCrewReservation.nullable(),
});

export const ProjectDispatchSchedule = z.object({
  items: z.array(
    z.object({
      reservationId: id,
      draftId: id,
      draftRevision: revision,
      scheduleRevision: revision,
      crewName: z.string(),
      startsAt: z.iso.datetime(),
      endsAt: z.iso.datetime(),
    }),
  ),
});

export const DispatchFieldToday = z.object({
  date: z.iso.date(),
  userId: id,
  orgId: id,
  expiresAt: z.iso.datetime(),
  items: z.array(
    z.object({
      reservationId: id,
      draftId: id,
      draftRevision: revision,
      crewName: z.string(),
      builderName: z.string(),
      projectName: z.string(),
      tradeName: z.string(),
      address: z.string(),
      startsAt: z.iso.datetime(),
      endsAt: z.iso.datetime(),
      siteContact,
      scope: z.string(),
      safetyInstructions: z.string(),
    }),
  ),
});

const fieldActionMeta = {
  actorUserId: id,
  contractorOrgId: id,
  clientRequestId: id,
  deviceRecordedAt: z.iso.datetime({ offset: true }),
};

export const RecordDispatchFieldAction = z.discriminatedUnion('action', [
  z.strictObject({ ...fieldActionMeta, action: z.literal('start') }),
  z.strictObject({
    ...fieldActionMeta,
    action: z.literal('add_note'),
    note: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    ...fieldActionMeta,
    action: z.literal('block'),
    note: z.string().trim().min(5).max(2000),
  }),
  z.strictObject({
    ...fieldActionMeta,
    action: z.literal('resolve_blocker'),
    note: z.string().trim().min(5).max(2000),
  }),
]);

export const DispatchFieldAction = z.object({
  id,
  revision,
  action: z.enum(['start', 'add_note', 'block', 'resolve_blocker']),
  status: z.enum(['in_progress', 'blocked']),
  note: z.string().nullable(),
  deviceRecordedAt: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
});

export const DispatchFieldJournal = z.object({
  revision: z.number().int().min(0),
  status: z.enum(['not_started', 'in_progress', 'blocked']),
  items: z.array(DispatchFieldAction),
});

const DispatchChecklistAnswer = z.strictObject({
  itemNumber: z.number().int().positive(),
  done: z.boolean(),
});

export const DispatchCompletionPhoto = z.object({
  id,
  filename: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  capturedAt: z.iso.datetime(),
  receivedAt: z.iso.datetime(),
  captureFieldRevision: revision,
});

export const SubmitDispatchCompletion = z.strictObject({
  photoIds: z
    .array(id)
    .max(20)
    .refine((photos) => new Set(photos).size === photos.length, 'Attach each photo only once.')
    .default([]),
  contractorOrgId: id,
  actorUserId: id,
  clientRequestId: id,
  deviceRecordedAt: z.iso.datetime({ offset: true }),
  summary: z.string().trim().min(5).max(3000),
  answers: z
    .array(DispatchChecklistAnswer)
    .max(100)
    .refine(
      (answers) => new Set(answers.map(({ itemNumber }) => itemNumber)).size === answers.length,
      'Select one answer for each checklist item.',
    ),
});

export const DispatchCompletionSubmission = z.object({
  photos: z.array(DispatchCompletionPhoto),
  id,
  revision,
  fieldRevision: revision,
  summary: z.string(),
  answers: z.array(DispatchChecklistItem.extend({ done: z.boolean() })),
  deviceRecordedAt: z.iso.datetime(),
  submittedAt: z.iso.datetime(),
});

export const DispatchCompletionWorkspace = z.object({
  availablePhotos: z.array(DispatchCompletionPhoto),
  checklist: DispatchChecklistSnapshot.nullable(),
  fieldRevision: z.number().int().nonnegative(),
  canSubmit: z.boolean(),
  submission: DispatchCompletionSubmission.nullable(),
  reviewStatus: z
    .enum([
      'submitted',
      'inspection_passed',
      'inspection_failed',
      'accepted',
      'partially_accepted',
      'rejected',
      'correction_requested',
      'reopened',
    ])
    .nullable(),
  correctionFindings: z.string().nullable(),
});

const measuredQuantity = z.string().regex(/^\d{1,8}(?:\.\d{1,6})?$/);
const workQuantity = PurchaseSourceLine.pick({ scopeCode: true, label: true, unit: true }).extend({
  quantity: measuredQuantity.refine((value) => /[1-9]/.test(value)),
});

export const DispatchQuantityBasis = z.object({
  purchaseOrderId: id,
  purchaseOrderRevision: revision,
  awardId: id,
  lines: z.array(workQuantity).min(1).max(60),
});

const quantityDecision = workQuantity
  .pick({ scopeCode: true })
  .extend({ quantity: measuredQuantity });

const reviewMeta = {
  findings: z.string().trim().max(3000).nullable(),
  clientRequestId: id,
};
export const RecordDispatchCompletionReview = z
  .discriminatedUnion('step', [
    z.strictObject({
      step: z.literal('inspection'),
      outcome: z.enum(['passed', 'failed']),
      ...reviewMeta,
    }),
    z.strictObject({
      step: z.literal('decision'),
      outcome: z.enum(['accepted', 'rejected', 'correction_requested', 'partially_accepted']),
      quantities: z.array(quantityDecision).max(60).optional(),
      ...reviewMeta,
    }),
    z.strictObject({
      step: z.literal('reopen'),
      outcome: z.literal('reopened'),
      ...reviewMeta,
    }),
  ])
  .refine(
    ({ outcome, findings }) =>
      outcome === 'passed' || outcome === 'accepted' || (findings?.length ?? 0) >= 5,
    { path: ['findings'], message: 'Record your findings for this review.' },
  )
  .refine(
    (command) => {
      if (command.step !== 'decision') return true;
      if (command.outcome !== 'partially_accepted') return command.quantities === undefined;
      const lines = command.quantities ?? [];
      return (
        lines.length > 0 && new Set(lines.map(({ scopeCode }) => scopeCode)).size === lines.length
      );
    },
    {
      path: ['quantities'],
      message: 'Enter distinct work-order quantities for partial acceptance.',
    },
  );

export const DispatchCompletionReviewItem = z.object({
  submission: DispatchCompletionSubmission,
  draftId: id,
  draftRevision: revision,
  vendorName: z.string(),
  plans: z.array(plan),
  status: z.enum([
    'submitted',
    'inspection_passed',
    'inspection_failed',
    'accepted',
    'partially_accepted',
    'rejected',
    'correction_requested',
    'reopened',
  ]),
  history: z.array(
    z.object({
      step: z.enum(['inspection', 'decision', 'reopen']),
      outcome: z.enum([
        'passed',
        'failed',
        'accepted',
        'partially_accepted',
        'rejected',
        'correction_requested',
        'reopened',
      ]),
      findings: z.string().nullable(),
      recordedAt: z.iso.datetime(),
    }),
  ),
  correction: z.object({ id, findings: z.string(), openedAt: z.iso.datetime() }).nullable(),
  canInspect: z.boolean(),
  canReview: z.boolean(),
  canReopen: z.boolean(),
  quantityLines: z.array(workQuantity.extend({ remainingQuantity: measuredQuantity })),
  acceptedQuantities: z.array(quantityDecision),
});

export const DispatchCompletionReviewQueue = z.object({
  items: z.array(DispatchCompletionReviewItem),
});
