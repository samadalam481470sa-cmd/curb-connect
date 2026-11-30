import { createHash, createHmac } from 'node:crypto';
import type { ProjectProposalCustomerScope } from '@fieldline/contracts';
import { renderToBuffer } from '@fieldline/pdf';
import { and, eq, getTableColumns, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { contacts, customers } from '../../db/schema/crm';
import { projectEstimateProposalPackets as packets } from '../../db/schema/enterpriseEstimateProposalIssue';
import { latestHomeownerRecipient } from './jobsiteHomeownerAccess';

const { pdfBytes: _pdfBytes, ...summary } = getTableColumns(packets);
export const proposalPacketSummary = summary;
export type ProposalPacket = Omit<typeof packets.$inferSelect, 'pdfBytes'>;
export type ProposalCustomerScope = z.infer<typeof ProjectProposalCustomerScope>;
type Project = Pick<ProposalPacket, 'orgId' | 'projectId'>;

export function proposalPacketToken(
  secret: string,
  row: Pick<ProposalPacket, 'id' | 'orgId' | 'projectId'>,
) {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['project-estimate-proposal', row.orgId, row.projectId, row.id]))
    .digest('base64url');
}
export function proposalPacketTokenHash(token: string) {
  return createHash('sha256')
    .update('project-proposal-access:' + token)
    .digest('hex');
}
export function proposalPacketEmailHash(secret: string, email: string) {
  return createHmac('sha256', secret)
    .update('project-proposal-recipient:' + email)
    .digest('hex');
}
export function proposalPacketUrl(origin: string, projectId: string, token: string) {
  const url = new URL('/portal/homeowner/projects/' + projectId + '/proposal', origin);
  url.hash = new URLSearchParams({ t: token }).toString();
  return url.href;
}

export async function proposalPacketRecipient(tx: Tx, scope: Project, contactId: string) {
  const [[contact], grant] = await Promise.all([
    tx
      .select({ id: contacts.id, name: contacts.displayName, email: contacts.email })
      .from(contacts)
      .innerJoin(
        customers,
        and(
          eq(customers.orgId, contacts.orgId),
          eq(customers.id, contacts.customerId),
          eq(customers.status, 'active'),
          isNull(customers.deletedAt),
        ),
      )
      .where(
        and(
          eq(contacts.orgId, scope.orgId),
          eq(contacts.id, contactId),
          eq(contacts.status, 'active'),
          isNull(contacts.deletedAt),
        ),
      ),
    latestHomeownerRecipient(tx, scope, contactId),
  ]);
  return contact && grant?.active ? { ...contact, grantId: grant.id } : null;
}

export function verifiedProposalRecipient(
  recipient: Awaited<ReturnType<typeof proposalPacketRecipient>>,
  packet: ProposalPacket,
  secret: string,
) {
  if (!recipient || recipient.grantId !== packet.recipientGrantId) return null;
  const emailHash = recipient.email ? proposalPacketEmailHash(secret, recipient.email) : null;
  return emailHash === packet.recipientEmailHash ? recipient : null;
}

export function proposalPacketDocument(
  approved: ProposalCustomerScope,
  identity: {
    number: string;
    version: number;
    recipientName: string;
    validUntil: string;
    now: Date;
  },
) {
  const money = (amountMinor: number) => ({ amountMinor, currency: approved.currency });
  const optionId = 'approved-project-scope';
  return renderToBuffer({
    kind: 'proposal',
    meta: {
      documentId: identity.number,
      revision: identity.version,
      issuedAt: identity.now.toISOString(),
      timeZone: 'UTC',
      organization: { name: approved.companyName },
    },
    customer: { name: identity.recipientName, addressLines: [] },
    title: approved.title,
    budgetary: false,
    options: [
      {
        id: optionId,
        name: 'Approved scope',
        scope: approved.inclusions,
        exclusions: approved.exclusions,
        lines: [
          { description: 'Base scope', total: money(approved.scopeMinor) },
          ...approved.allowances.map(({ label, amountMinor }) => ({
            description: 'Allowance · ' + label,
            total: money(amountMinor),
          })),
          { description: 'Tax', total: money(approved.taxMinor) },
        ],
        total: money(approved.totalMinor),
      },
    ],
    optionalAddOns: [],
    selectedOptionId: optionId,
    paymentTerms: approved.paymentTerms,
    taxTreatment: approved.taxTreatment,
    terms: [
      ...approved.terms,
      'Open the private proposal link and confirm acceptance of this revision before the validity date ends.',
    ],
    validUntil: identity.validUntil + 'T12:00:00.000Z',
  });
}

export function proposalPacketDto(
  packet: ProposalPacket,
  scope: ProposalCustomerScope,
  accessUrl: string | null,
) {
  return {
    id: packet.id,
    approvalId: packet.approvalId,
    number: packet.number,
    estimateVersion: packet.estimateVersion,
    recipientName: packet.recipientName,
    validUntil: packet.validUntil,
    totalMinor: scope.totalMinor,
    currency: scope.currency,
    pdfSha256: packet.pdfSha256,
    issuedAt: packet.createdAt.toISOString(),
    acceptedAt: packet.acceptedAt?.toISOString() ?? null,
    delivery: packet.delivery,
    deliveryUpdatedAt: packet.deliveryUpdatedAt.toISOString(),
    accessUrl,
  };
}
