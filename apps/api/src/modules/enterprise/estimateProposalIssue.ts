import { createHash, randomUUID } from 'node:crypto';
import {
  IssueProjectEstimateProposal,
  ProjectProposalIssueOptions,
  ProjectProposalPacket,
} from '@fieldline/contracts';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { contacts, customers } from '../../db/schema/crm';
import { projectEstimateProposalApprovals as approvals } from '../../db/schema/enterpriseEstimateProposalApproval';
import { projectEstimateProposalPackets as packets } from '../../db/schema/enterpriseEstimateProposalIssue';
import { enterpriseMediaHomeownerRecipients as grants } from '../../db/schema/enterpriseMediaHomeowner';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { emailConfigured } from '../../services/networkNotify';
import { audit, checkEnabled, checkProject } from './access';
import {
  currentProjectEstimateProposalApproval,
  proposalApprovalDto,
} from './estimateProposalApprovals';
import {
  proposalPacketDocument,
  proposalPacketDto,
  proposalPacketEmailHash,
  proposalPacketRecipient,
  proposalPacketSummary,
  proposalPacketToken,
  proposalPacketTokenHash,
  proposalPacketUrl,
  verifiedProposalRecipient,
  type ProposalPacket,
} from './estimateProposalPacketData';
import { checkedRevision } from './estimates';
import { companyPricing } from './salesEstimateSources';

const path = '/enterprise/projects/:projectId/estimates/:revisionId/proposal';
const params = z.object({ projectId: z.uuid(), revisionId: z.uuid() });
const tags = ['enterprise'];
const config = {
  permission: 'proposal:send',
  rateLimit: { max: 35, timeWindow: '1 minute' },
} as const;
const cache = 'private, no-store';
type Scope = z.infer<typeof params> & { orgId: string };

function packetScope(scope: Scope) {
  return and(
    eq(packets.orgId, scope.orgId),
    eq(packets.projectId, scope.projectId),
    eq(packets.estimateRevisionId, scope.revisionId),
  );
}

async function choices(tx: Tx, scope: Scope) {
  const recent = tx
    .selectDistinctOn([grants.contactId], {
      id: grants.contactId,
      active: grants.active,
    })
    .from(grants)
    .where(and(eq(grants.orgId, scope.orgId), eq(grants.projectId, scope.projectId)))
    .orderBy(grants.contactId, desc(grants.revision))
    .as('active_proposal_contacts');
  return tx
    .select({ id: contacts.id, name: contacts.displayName })
    .from(recent)
    .innerJoin(
      contacts,
      and(
        eq(contacts.orgId, scope.orgId),
        eq(contacts.id, recent.id),
        eq(contacts.status, 'active'),
        isNull(contacts.deletedAt),
      ),
    )
    .innerJoin(
      customers,
      and(
        eq(customers.orgId, contacts.orgId),
        eq(customers.id, contacts.customerId),
        eq(customers.status, 'active'),
        isNull(customers.deletedAt),
      ),
    )
    .where(eq(recent.active, true))
    .orderBy(asc(contacts.displayName), asc(contacts.id))
    .limit(100);
}

async function readPacket(tx: Tx, scope: Scope) {
  const [row] = await tx
    .select({ packet: proposalPacketSummary, approval: approvals })
    .from(packets)
    .innerJoin(
      approvals,
      and(
        eq(approvals.id, packets.approvalId),
        eq(approvals.orgId, packets.orgId),
        eq(approvals.projectId, packets.projectId),
        eq(approvals.estimateRevisionId, packets.estimateRevisionId),
      ),
    )
    .where(packetScope(scope));
  return row;
}

async function accessUrl(
  tx: Tx,
  packet: ProposalPacket,
  date: string,
  settings: { secret: string; origin: string },
) {
  if (packet.validUntil < date) return null;
  const recipient = await proposalPacketRecipient(tx, packet, packet.recipientId);
  const token = proposalPacketToken(settings.secret, packet);
  if (
    proposalPacketTokenHash(token) !== packet.tokenHash ||
    !verifiedProposalRecipient(recipient, packet, settings.secret)
  )
    return null;
  return proposalPacketUrl(settings.origin, packet.projectId, token);
}

const estimateProposalIssue: FastifyPluginAsyncZod = async (app) => {
  const settings = { secret: app.config.session.secret, origin: app.config.appOrigin };
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: ProjectProposalIssueOptions } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'share');
        const [issued, profile, approval] = await Promise.all([
          readPacket(tx, scope),
          companyPricing(tx, orgId),
          currentProjectEstimateProposalApproval(tx, scope, revision),
        ]);
        return {
          companyDate: profile.effectiveOn,
          estimateVersion: revision.revision,
          approvalId: approval?.id ?? null,
          recipients: issued || !approval ? [] : await choices(tx, scope),
          packet: issued
            ? proposalPacketDto(
                issued.packet,
                proposalApprovalDto(issued.approval).scope,
                await accessUrl(tx, issued.packet, profile.effectiveOn, settings),
              )
            : null,
        };
      });
      return reply.header('cache-control', cache).send(result);
    },
  );
  app.post(
    path,
    {
      config,
      schema: {
        tags,
        params,
        body: IssueProjectEstimateProposal,
        response: { 200: ProjectProposalPacket, 201: ProjectProposalPacket },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const expected = parseIfMatch(request);
      const input = request.body;
      const requestHash = createHash('sha256')
        .update(JSON.stringify([expected, input]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'update');
        const [prior, profile] = await Promise.all([
          readPacket(tx, scope),
          companyPricing(tx, orgId),
        ]);
        if (prior) {
          if (prior.packet.clientRequestId !== input.clientRequestId)
            throw problem('conflict', 'The approved estimate already has an issued proposal.');
          if (prior.packet.createdByUserId !== userId || prior.packet.requestHash !== requestHash)
            throw problem('conflict', 'This request already issued a different proposal.');
          return {
            created: false,
            data: proposalPacketDto(
              prior.packet,
              proposalApprovalDto(prior.approval).scope,
              await accessUrl(tx, prior.packet, profile.effectiveOn, settings),
            ),
          };
        }
        assertRevision(revision.revision, expected);
        const approval = await currentProjectEstimateProposalApproval(tx, scope, revision);
        if (!approval || approval.id !== input.approvalId)
          throw problem(
            'precondition_failed',
            'Use the current approved estimate and proposal scope.',
          );
        if (input.validUntil < profile.effectiveOn)
          throw problem(
            'validation_failed',
            'Choose a validity date on or after the company date.',
          );
        const recipient = await proposalPacketRecipient(tx, scope, input.recipientId);
        if (!recipient) throw problem('not_found');
        const safeScope = proposalApprovalDto(approval).scope;
        const id = randomUUID();
        const number = 'PRJ-' + id.replaceAll('-', '').toUpperCase();
        const now = new Date();
        const token = proposalPacketToken(settings.secret, { ...scope, id });
        const doc = await proposalPacketDocument(safeScope, {
          number,
          version: revision.revisionNumber,
          recipientName: recipient.name,
          validUntil: input.validUntil,
          now,
        });
        const delivery =
          emailConfigured(app.config) && recipient.email ? 'queued' : 'not_connected';
        const [packet] = await tx
          .insert(packets)
          .values({
            id,
            number,
            orgId,
            projectId: scope.projectId,
            estimateRevisionId: scope.revisionId,
            estimateVersion: expected,
            approvalId: approval.id,
            recipientId: recipient.id,
            recipientGrantId: recipient.grantId,
            recipientName: recipient.name,
            recipientEmailHash: recipient.email
              ? proposalPacketEmailHash(settings.secret, recipient.email)
              : null,
            validUntil: input.validUntil,
            pdfBytes: doc.buffer,
            pdfSha256: doc.sha256,
            tokenHash: proposalPacketTokenHash(token),
            delivery,
            createdByUserId: userId,
            createdAt: now,
            clientRequestId: input.clientRequestId,
            requestHash,
          })
          .returning(proposalPacketSummary);
        if (!packet) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'project_estimate_proposal',
          packet.id,
          'estimating.proposal_issued',
          null,
          {
            approvalId: approval.id,
            recipientGrantId: packet.recipientGrantId,
            pdfSha256: packet.pdfSha256,
            delivery,
          },
        );
        await enqueue(tx, {
          orgId,
          task: 'estimating.proposal_issued',
          aggregateType: 'project_estimate_proposal',
          aggregateId: packet.id,
          payload: { packetId: packet.id, projectId: scope.projectId },
          correlationId: request.id,
          jobKey: 'estimating.proposal_issued:' + packet.id,
        });
        return {
          created: true,
          data: proposalPacketDto(
            packet,
            safeScope,
            proposalPacketUrl(settings.origin, scope.projectId, token),
          ),
        };
      });
      setEtag(reply, result.data.estimateVersion);
      return reply
        .code(result.created ? 201 : 200)
        .header('cache-control', cache)
        .send(result.data);
    },
  );
  app.get(path + '/pdf', { config, schema: { tags, params } }, async (request, reply) => {
    const { orgId } = requireOrg(request);
    const scope = { orgId, ...request.params };
    const pdf = await tenantTx(request, async (tx) => {
      await checkEnabled(tx, orgId);
      await checkProject(tx, orgId, scope.projectId, 'share');
      const [row] = await tx
        .select({ bytes: packets.pdfBytes, hash: packets.pdfSha256, number: packets.number })
        .from(packets)
        .where(packetScope(scope));
      if (!row) throw problem('not_found');
      return row;
    });
    return reply
      .type('application/pdf')
      .header('cache-control', cache)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename="${pdf.number}.pdf"`)
      .header('etag', '"' + pdf.hash + '"')
      .send(pdf.bytes);
  });
};

export default estimateProposalIssue;
