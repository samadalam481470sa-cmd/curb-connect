import { createHash } from 'node:crypto';
import {
  PrepareSalesContract,
  SalesContractPacket,
  SalesContractPacketPage,
  SalesContractPreparation,
} from '@fieldline/contracts';
import { renderToBuffer, type SalesContractDraftSnapshot } from '@fieldline/pdf';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { contacts, customers } from '../../db/schema/crm';
import {
  salesContractPackets as packets,
  salesLegalTemplateRevisions as templates,
} from '../../db/schema/enterpriseSalesContracts';
import { salesEstimatePricingApprovals as pricing } from '../../db/schema/enterpriseSalesEstimatePricing';
import { enterpriseSalesLeads as leads } from '../../db/schema/enterpriseSalesLeads';
import {
  salesProposalIssues as issues,
  salesProposalTemplateRevisions as proposalTemplates,
} from '../../db/schema/enterpriseSalesProposals';
import { organizations } from '../../db/schema/orgs';
import { proposals, proposalSelections, proposalVersions } from '../../db/schema/proposals';
import { requireOrg, tenantTx } from '../../http/context';
import { beforeCursor, decodeCursor, msTrunc, pageResult } from '../../http/pagination';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { auditRequest } from '../../services/audit';
import { checkEnabled } from './access';
import { leadScope } from './salesLeads';
import { legalTemplateDto, salesLegalTemplates } from './salesLegalTemplates';

const path = '/enterprise/sales/opportunities/:opportunityId/contract-packets';
const params = z.object({ opportunityId: z.uuid() });
const config = { permission: 'enterprise_sales:manage' } as const;
const tags = ['enterprise'];
const cache = 'private, no-store';
type Actor = ReturnType<typeof requireOrg>;
const summary = {
  id: packets.id,
  number: packets.number,
  revision: packets.revision,
  opportunityId: packets.opportunityId,
  proposalId: packets.proposalId,
  acceptedProposalVersionId: packets.acceptedProposalVersionId,
  templateRevisionId: packets.templateRevisionId,
  totalMinor: packets.totalMinor,
  currency: packets.currency,
  pdfSha256: packets.pdfSha256,
  recipients: packets.recipients,
  createdAt: packets.createdAt,
};
type Packet = Pick<typeof packets.$inferSelect, keyof typeof summary>;

function receipt(row: Packet) {
  const {
    id,
    number,
    revision,
    opportunityId,
    proposalId,
    acceptedProposalVersionId,
    templateRevisionId,
    totalMinor,
    currency,
  } = row;
  return {
    id,
    number,
    revision,
    opportunityId,
    proposalId,
    acceptedProposalVersionId,
    templateRevisionId,
    totalMinor,
    currency,
    status: 'draft' as const,
    sha256: row.pdfSha256,
    signers: row.recipients.map(({ id, name }) => ({ id, name })),
    preparedAt: row.createdAt.toISOString(),
  };
}

async function opportunity(tx: Tx, actor: Actor, id: string, lock = false) {
  if (!actor.permissions.has('enterprise_sales:intake')) throw problem('forbidden');
  const query = tx
    .select({ id: leads.id, name: leads.name })
    .from(leads)
    .where(and(leadScope(actor), eq(leads.id, id)));
  const [record] = lock ? await query.for('update') : await query;
  if (!record) throw problem('not_found');
  return record;
}

async function accepted(tx: Tx, orgId: string, opportunityId: string) {
  const [row] = await tx
    .select({
      id: proposals.id,
      versionId: proposalVersions.id,
      version: proposalVersions.versionNumber,
      number: proposals.number,
      currency: proposals.currency,
      totalMinor: proposalSelections.totalMinor,
      customerId: proposals.customerId,
      contactId: proposals.contactId,
      buyer: customers.displayName,
      company: organizations.displayName,
      pricing: pricing.approvalSnapshot,
      pdfHash: issues.pdfSha256,
      paymentTerms: proposalTemplates.paymentTerms,
      taxTreatment: proposalTemplates.taxTreatment,
    })
    .from(issues)
    .innerJoin(
      proposals,
      and(
        eq(proposals.orgId, issues.orgId),
        eq(proposals.id, issues.proposalId),
        eq(proposals.status, 'accepted'),
        eq(proposals.acceptedVersionId, issues.proposalVersionId),
        eq(proposals.currentVersionId, issues.proposalVersionId),
      ),
    )
    .innerJoin(
      proposalVersions,
      and(
        eq(proposalVersions.orgId, issues.orgId),
        eq(proposalVersions.id, issues.proposalVersionId),
        eq(proposalVersions.proposalId, proposals.id),
        eq(proposalVersions.status, 'accepted'),
        isNotNull(proposalVersions.sentAt),
      ),
    )
    .innerJoin(
      proposalSelections,
      and(
        eq(proposalSelections.orgId, issues.orgId),
        eq(proposalSelections.proposalVersionId, proposalVersions.id),
        eq(proposalSelections.totalMinor, issues.totalMinor),
      ),
    )
    .innerJoin(
      pricing,
      and(
        eq(pricing.orgId, issues.orgId),
        eq(pricing.id, issues.estimateRevisionId),
        eq(pricing.opportunityId, issues.opportunityId),
      ),
    )
    .innerJoin(
      proposalTemplates,
      and(
        eq(proposalTemplates.orgId, issues.orgId),
        eq(proposalTemplates.id, issues.templateRevisionId),
      ),
    )
    .innerJoin(
      customers,
      and(
        eq(customers.orgId, issues.orgId),
        eq(customers.id, proposals.customerId),
        isNull(customers.deletedAt),
      ),
    )
    .innerJoin(organizations, eq(organizations.id, issues.orgId))
    .where(and(eq(issues.orgId, orgId), eq(issues.opportunityId, opportunityId)));
  return row &&
    row.contactId &&
    row.totalMinor === row.pricing.totalMinor &&
    row.currency === row.pricing.currency
    ? row
    : undefined;
}

async function pickSigners(tx: Tx, orgId: string, customerId: string) {
  const candidates = await tx
    .select({ id: contacts.id, name: contacts.displayName, email: contacts.email })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        eq(contacts.customerId, customerId),
        eq(contacts.status, 'active'),
        isNotNull(contacts.email),
        isNull(contacts.deletedAt),
      ),
    )
    .orderBy(asc(contacts.displayName), asc(contacts.id));
  return candidates.flatMap(({ id, name, email }) => {
    const value = z.email().safeParse(email?.trim());
    return value.success ? [{ id, name, email: value.data.toLowerCase() }] : [];
  });
}

function scope(orgId: string, opportunityId: string) {
  return and(eq(packets.orgId, orgId), eq(packets.opportunityId, opportunityId));
}

function currentPacket(tx: Tx, orgId: string, opportunityId: string) {
  return tx
    .select()
    .from(packets)
    .where(scope(orgId, opportunityId))
    .orderBy(desc(packets.revision))
    .limit(1);
}

export const salesContractPacketRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/enterprise/sales/contracts',
    {
      config,
      schema: {
        tags,
        querystring: z.object({
          cursor: z.string().max(256).optional(),
          limit: z.coerce.number().int().min(1).max(50).default(20),
        }),
        response: { 200: SalesContractPacketPage },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      if (!actor.permissions.has('enterprise_sales:intake')) throw problem('forbidden');
      const { cursor, limit } = request.query;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, actor.orgId);
        const latest = tx
          .selectDistinctOn([packets.opportunityId], {
            opportunityId: packets.opportunityId,
            packetId: packets.id,
          })
          .from(packets)
          .where(eq(packets.orgId, actor.orgId))
          .orderBy(packets.opportunityId, desc(packets.revision))
          .as('latest_contract_packet');
        const rows = await tx
          .select({ packet: summary, opportunityName: leads.name })
          .from(packets)
          .innerJoin(
            latest,
            and(eq(latest.opportunityId, packets.opportunityId), eq(latest.packetId, packets.id)),
          )
          .innerJoin(
            leads,
            and(eq(leads.orgId, packets.orgId), eq(leads.id, packets.opportunityId)),
          )
          .where(
            and(
              eq(packets.orgId, actor.orgId),
              leadScope(actor),
              beforeCursor(packets.createdAt, packets.id, decodeCursor(cursor)),
            ),
          )
          .orderBy(desc(msTrunc(packets.createdAt)), desc(packets.id))
          .limit(limit + 1);
        return pageResult(
          rows,
          limit,
          ({ packet }) => ({ at: packet.createdAt, id: packet.id }),
          ({ packet, opportunityName }) => ({ ...receipt(packet), opportunityName }),
        );
      });
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.get(
    path,
    {
      config,
      schema: { tags, params, response: { 200: SalesContractPreparation } },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { opportunityId } = request.params;
      const data = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, actor.orgId);
        const lead = await opportunity(tx, actor, opportunityId);
        const [source, availableTemplates, [packet]] = await Promise.all([
          accepted(tx, actor.orgId, opportunityId),
          salesLegalTemplates(tx, actor.orgId),
          currentPacket(tx, actor.orgId, opportunityId),
        ]);
        const signers = source ? await pickSigners(tx, actor.orgId, source.customerId) : [];
        return {
          opportunityId,
          opportunityName: lead.name,
          proposal: source
            ? {
                id: source.id,
                versionId: source.versionId,
                number: source.number,
                totalMinor: source.totalMinor,
                currency: source.currency,
              }
            : null,
          proposalContactId: source?.contactId ?? null,
          eligibleSigners: signers.map(({ id, name }) => ({ id, name })),
          approvedTemplates: availableTemplates.map(legalTemplateDto),
          current: packet ? receipt(packet) : null,
        };
      });
      setEtag(reply, data.current?.revision ?? 0);
      return reply.header('cache-control', cache).send(data);
    },
  );

  app.post(
    path,
    {
      config: { ...config, rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags,
        params,
        body: PrepareSalesContract,
        response: { 200: SalesContractPacket, 201: SalesContractPacket },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { opportunityId } = request.params;
      const expected = parseIfMatch(request);
      const input = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([input, expected]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, actor.orgId);
        await opportunity(tx, actor, opportunityId, true);
        const [prior] = await tx
          .select()
          .from(packets)
          .where(
            and(
              scope(actor.orgId, opportunityId),
              eq(packets.clientRequestId, input.clientRequestId),
            ),
          );
        if (prior) {
          if (prior.requestHash !== hash || prior.preparedByUserId !== actor.userId) {
            throw problem('conflict', 'This request already prepared a different contract draft.');
          }
          return { created: false, row: prior };
        }
        const [current] = await currentPacket(tx, actor.orgId, opportunityId);
        assertRevision(current?.revision ?? 0, expected);
        const source = await accepted(tx, actor.orgId, opportunityId);
        if (
          !source ||
          source.id !== input.proposalId ||
          source.versionId !== input.acceptedProposalVersionId
        ) {
          throw problem(
            'conflict',
            'Review the current accepted proposal before preparing a contract draft.',
          );
        }
        const [template] = await tx
          .select()
          .from(templates)
          .where(and(eq(templates.orgId, actor.orgId), eq(templates.id, input.templateRevisionId)));
        if (!template) throw problem('not_found');
        const guard = 'sales-legal-template:' + actor.orgId + ':' + template.name.toLowerCase();
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${guard}, 0))`);
        const [latest] = await tx
          .select({ id: templates.id })
          .from(templates)
          .where(
            and(
              eq(templates.orgId, actor.orgId),
              sql`lower(${templates.name}) = lower(${template.name})`,
            ),
          )
          .orderBy(desc(templates.revision))
          .limit(1);
        if (latest?.id !== template.id)
          throw problem('conflict', 'Select the current approved legal template.');
        const eligible = new Map(
          (await pickSigners(tx, actor.orgId, source.customerId)).map((person) => [
            person.id,
            person,
          ]),
        );
        const recipients = input.signerIds.flatMap((id) => {
          const person = eligible.get(id);
          return person ? [person] : [];
        });
        if (
          !source.contactId ||
          !input.signerIds.includes(source.contactId) ||
          recipients.length !== input.signerIds.length ||
          new Set(recipients.map(({ email }) => email)).size !== recipients.length
        ) {
          throw problem(
            'validation_failed',
            'Choose the proposal contact and distinct eligible signers from that buyer.',
          );
        }
        const now = new Date();
        const revision = expected + 1;
        const number = 'CON-' + source.number.replace(/^PROP-/, '');
        const snapshot: SalesContractDraftSnapshot = {
          kind: 'sales_contract_draft',
          meta: {
            documentId: number,
            revision,
            issuedAt: now.toISOString(),
            timeZone: 'UTC',
            organization: { name: source.company },
          },
          buyer: source.buyer,
          signerNames: recipients.map(({ name }) => name),
          proposalNumber: source.number,
          proposalVersion: source.version,
          templateName: template.name,
          templateRevision: template.revision,
          jurisdiction: template.jurisdiction,
          acceptedDocumentSha256: source.pdfHash,
          paymentTerms: source.paymentTerms,
          taxTreatment: source.taxTreatment,
          total: { amountMinor: source.totalMinor, currency: source.currency },
          inclusions: source.pricing.includedScope,
          exclusions: source.pricing.excludedScope,
          allowances: source.pricing.allowances.map(({ description, amountMinor }) => ({
            label: description,
            amount: { amountMinor, currency: source.currency },
          })),
          terms: template.terms,
        };
        const pdf = await renderToBuffer(snapshot);
        const [row] = await tx
          .insert(packets)
          .values({
            orgId: actor.orgId,
            opportunityId,
            proposalId: source.id,
            acceptedProposalVersionId: source.versionId,
            templateRevisionId: template.id,
            number,
            revision,
            totalMinor: source.totalMinor,
            currency: source.currency,
            recipients,
            snapshot,
            pdfBytes: pdf.buffer,
            pdfSha256: pdf.sha256,
            preparedByUserId: actor.userId,
            clientRequestId: input.clientRequestId,
            requestHash: hash,
            createdAt: now,
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId: actor.orgId,
          action: 'sales.contract_draft_prepared',
          resourceType: 'enterprise_sales_contract_packet',
          resourceId: row.id,
          after: {
            opportunityId,
            proposalId: source.id,
            acceptedProposalVersionId: source.versionId,
            templateRevisionId: template.id,
            signerIds: input.signerIds,
            revision,
            totalMinor: source.totalMinor,
            currency: source.currency,
          },
        });
        return { created: true, row };
      });
      setEtag(reply, result.row.revision);
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(receipt(result.row));
    },
  );

  app.get(
    path + '/:packetId/pdf',
    {
      config,
      schema: { tags, params: params.extend({ packetId: z.uuid() }) },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { opportunityId, packetId } = request.params;
      const row = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, actor.orgId);
        await opportunity(tx, actor, opportunityId);
        const [stored] = await tx
          .select()
          .from(packets)
          .where(and(scope(actor.orgId, opportunityId), eq(packets.id, packetId)));
        if (!stored) throw problem('not_found');
        return stored;
      });
      const filename = 'contract-' + row.id + '-draft.pdf';
      return reply
        .type('application/pdf')
        .header('cache-control', cache)
        .header('etag', '"' + row.pdfSha256 + '"')
        .header('content-disposition', 'attachment; filename="' + filename + '"')
        .send(row.pdfBytes);
    },
  );
};
