import { z } from 'zod';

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
