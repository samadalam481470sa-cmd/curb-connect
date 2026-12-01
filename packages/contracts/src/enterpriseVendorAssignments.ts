import { z } from 'zod';
import { ProcurementRegion } from './enterpriseRfqInvitations';

const id = z.uuid();
const revision = z.number().int().positive();
export const VendorProjectScopeGrant = z.enum(['project_summary', 'trade_scope']);
const policyInput = z.strictObject({
  marketRegion: ProcurementRegion,
  acceptingAssignments: z.boolean(),
  capacity: z.number().int().min(1).max(200),
  managerMembershipId: id.nullable().default(null),
  reason: z.string().trim().min(5).max(500),
});
export const SetVendorAssignmentPolicy = policyInput.extend({ clientRequestId: id });
export const VendorAssignmentPolicy = policyInput.extend({
  id,
  revision,
  recordedAt: z.iso.datetime(),
});
export const AssignVendorProject = z.strictObject({
  vendorId: id,
  projectId: id,
  tradeId: id,
  scopeGrant: VendorProjectScopeGrant,
  policyRevision: revision,
  qualificationDecisionId: id,
  assignmentReason: z.string().trim().min(5).max(500),
  clientRequestId: id,
});
export const VendorGrantedProject = z.object({
  id,
  projectId: id,
  projectName: z.string(),
  tradeName: z.string(),
  scopeGrant: VendorProjectScopeGrant,
  approvedTradeScope: z.string().nullable(),
  assignedAt: z.iso.datetime(),
});
export const VendorGrantedProjectList = z.object({ items: z.array(VendorGrantedProject) });
export const VendorProjectAssignment = VendorGrantedProject.extend({
  vendorId: id,
  vendorLegalName: z.string(),
  tradeId: id,
  policyId: id,
  qualificationDecisionId: id,
  approvedTradeRevision: revision,
  assignmentReason: z.string(),
});
const applicant = z.object({
  id,
  legalName: z.string(),
  qualificationDecisionId: id,
  trades: z.array(z.object({ id, name: z.string() })),
});
export const VendorAssignmentWorkspace = z.object({
  policy: VendorAssignmentPolicy.nullable(),
  history: z.array(VendorAssignmentPolicy),
  assigned: z.array(VendorProjectAssignment),
  applicants: z.array(applicant),
  canAssign: z.boolean(),
  regions: z.array(z.object({ code: ProcurementRegion, name: z.string() })),
  managers: z.array(z.object({ id, name: z.string() })),
});
