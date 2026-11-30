import { z } from 'zod';

const id = z.uuid();
const revision = z.number().int().positive();
const reason = z.string().trim().min(3).max(1000);
const person = z.object({ id, name: z.string() });
const positiveCapacity = z.number().int().min(1).max(1000);

export const SalesTerritoryInput = z.strictObject({
  membershipId: id,
  communityId: id.nullable(),
  capacity: positiveCapacity,
  active: z.boolean(),
  reason,
  clientRequestId: id,
});
export const SalesTerritory = z.object({
  id,
  membership: person,
  community: person.nullable(),
  capacity: positiveCapacity,
  active: z.boolean(),
  revision,
  reason,
});
export const SalesTerritoryOptions = z.object({
  communities: z.array(person),
  salespeople: z.array(person),
  territories: z.array(SalesTerritory),
});

export const SetSalesAssignmentPolicy = z.strictObject({
  enabled: z.boolean(),
  reason,
  clientRequestId: id,
});
export const SalesAssignmentPolicy = z.object({
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  history: z.array(
    z.object({ enabled: z.boolean(), revision, reason, recordedAt: z.iso.datetime() }),
  ),
  activeTerritoryCount: z.number().int().nonnegative(),
});

const command = z.strictObject({ reason, clientRequestId: id });
export const AssignEnterpriseSalesLead = z.discriminatedUnion('mode', [
  command.extend({ mode: z.literal('direct'), ownerMembershipId: id }),
  command.extend({ mode: z.literal('round_robin') }),
]);
export const SalesLeadAssignment = z.object({
  id,
  revision,
  mode: z.enum(['direct', 'round_robin']),
  owner: person,
  previousOwnerMembershipId: id.nullable(),
  reason,
  assignedAt: z.iso.datetime(),
});
export const SalesLeadAssignmentOptions = z.object({
  id,
  name: z.string(),
  revision,
  owner: person.nullable(),
  roundRobinEnabled: z.boolean(),
  candidates: z.array(
    person.extend({ activeLeads: z.number().int().nonnegative(), capacity: positiveCapacity }),
  ),
  history: z.array(SalesLeadAssignment),
});

export const MAX_SALES_ASSIGNMENT_BATCH = 20;
const batchRow = z.strictObject({ leadId: id, revision, clientRequestId: id });
const batchRows = z
  .array(batchRow)
  .min(1)
  .max(MAX_SALES_ASSIGNMENT_BATCH)
  .refine(
    (rows) => new Set(rows.map((row) => row.leadId)).size === rows.length,
    'Choose each lead once.',
  )
  .refine(
    (rows) => new Set(rows.map((row) => row.clientRequestId)).size === rows.length,
    'Give each lead its own request ID.',
  );
export const AssignSalesPipelineBatch = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('direct'), ownerMembershipId: id, reason, rows: batchRows }),
  z.strictObject({ mode: z.literal('round_robin'), reason, rows: batchRows }),
]);
export const SalesPipelineBatchAssignment = z.object({
  items: z.array(
    z.discriminatedUnion('status', [
      z.object({ leadId: id, status: z.literal('assigned'), assignment: SalesLeadAssignment }),
      z.object({
        leadId: id,
        status: z.enum(['stale', 'ineligible', 'unavailable']),
        message: z.string(),
      }),
    ]),
  ),
});
