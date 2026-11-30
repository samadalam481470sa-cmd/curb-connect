import {
  AcceptProjectEstimateProposal,
  GuestProjectEstimateProposal,
  ProjectProposalGuestAccess,
  ProjectProposalCustomerScope,
} from '@fieldline/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseProjects, enterpriseSettings } from '../../db/schema/enterprise';
import { projectEstimateProposalApprovals as approvals } from '../../db/schema/enterpriseEstimateProposalApproval';
import { projectEstimateProposalPackets as packets } from '../../db/schema/enterpriseEstimateProposalIssue';
import { organizations } from '../../db/schema/orgs';
import { platformTx } from '../../http/context';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { auditRequest } from '../../services/audit';
import {
  proposalPacketRecipient,
  proposalPacketSummary,
  proposalPacketTokenHash,
  verifiedProposalRecipient,
  type ProposalPacket,
} from '../enterprise/estimateProposalPacketData';
import { companyPricing } from '../enterprise/salesEstimateSources';

const path = '/portal/homeowner/projects/:projectId/proposal';
const params = z.object({ projectId: z.uuid() });
const config = { auth: 'none', rateLimit: { max: 25, timeWindow: '1 minute' } } as const;
const tags = ['portal'];
const operation = 'portal.homeowner_estimate_proposal';
const cache = 'private, no-store';

function packetKey(row: Pick<ProposalPacket, 'orgId' | 'projectId' | 'id'>) {
  return and(
    eq(packets.orgId, row.orgId),
    eq(packets.projectId, row.projectId),
    eq(packets.id, row.id),
  );
}

async function validated(tx: Tx, projectId: string, token: string, secret: string, lock?: boolean) {
  const [base] = await tx
    .select({ id: packets.id, orgId: packets.orgId, projectId: packets.projectId })
    .from(packets)
    .where(
      and(eq(packets.projectId, projectId), eq(packets.tokenHash, proposalPacketTokenHash(token))),
    );
  if (!base) throw problem('not_found');
  const [project] = await tx
    .select({ id: enterpriseProjects.id })
    .from(enterpriseProjects)
    .where(and(eq(enterpriseProjects.orgId, base.orgId), eq(enterpriseProjects.id, projectId)))
    .for('share');
  const [org] = await tx
    .select({ id: organizations.id })
    .from(organizations)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, organizations.id), eq(enterpriseSettings.enabled, true)),
    )
    .where(and(eq(organizations.id, base.orgId), eq(organizations.status, 'active')));
  if (!project || !org) throw problem('not_found');
  const query = tx.select(proposalPacketSummary).from(packets).where(packetKey(base));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw problem('not_found');
  const [profile, recipient] = await Promise.all([
    companyPricing(tx, row.orgId),
    proposalPacketRecipient(tx, row, row.recipientId),
  ]);
  if (row.validUntil < profile.effectiveOn || !verifiedProposalRecipient(recipient, row, secret))
    throw problem('not_found');
  return row;
}

async function guestView(
  tx: Tx,
  row: ProposalPacket,
): Promise<z.infer<typeof GuestProjectEstimateProposal>> {
  const [approval] = await tx
    .select({ scope: approvals.scope })
    .from(approvals)
    .where(
      and(
        eq(approvals.orgId, row.orgId),
        eq(approvals.projectId, row.projectId),
        eq(approvals.estimateRevisionId, row.estimateRevisionId),
        eq(approvals.id, row.approvalId),
      ),
    );
  if (!approval) throw problem('not_found');
  return {
    number: row.number,
    recipientName: row.recipientName,
    scope: ProjectProposalCustomerScope.parse(approval.scope),
    pdfSha256: row.pdfSha256,
    validUntil: row.validUntil,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
  };
}

const homeownerEstimateProposals: FastifyPluginAsyncZod = async (app) => {
  const secret = app.config.session.secret;
  app.post(
    path,
    {
      config,
      schema: {
        tags,
        params,
        body: ProjectProposalGuestAccess,
        response: { 200: GuestProjectEstimateProposal },
      },
    },
    async (request, reply) => {
      const result = await platformTx(request, operation, async (tx) =>
        guestView(tx, await validated(tx, request.params.projectId, request.body.token, secret)),
      );
      return reply.header('cache-control', cache).send(result);
    },
  );
  app.post(
    path + '/pdf',
    { config, schema: { tags, params, body: ProjectProposalGuestAccess } },
    async (request, reply) => {
      const doc = await platformTx(request, operation, async (tx) => {
        const row = await validated(tx, request.params.projectId, request.body.token, secret);
        const [stored] = await tx
          .select({ bytes: packets.pdfBytes })
          .from(packets)
          .where(packetKey(row));
        if (!stored) throw problem('not_found');
        return { ...stored, hash: row.pdfSha256, number: row.number };
      });
      return reply
        .type('application/pdf')
        .header('cache-control', cache)
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', `attachment; filename="${doc.number}.pdf"`)
        .header('etag', '"' + doc.hash + '"')
        .send(doc.bytes);
    },
  );
  app.post(
    path + '/accept',
    {
      config,
      schema: {
        tags,
        params,
        body: AcceptProjectEstimateProposal,
        response: { 200: GuestProjectEstimateProposal },
      },
    },
    async (request, reply) => {
      const result = await platformTx(request, operation, async (tx) => {
        const { token, clientRequestId, pdfSha256 } = request.body;
        const row = await validated(tx, request.params.projectId, token, secret, true);
        if (row.pdfSha256 !== pdfSha256)
          throw problem('precondition_failed', 'Open this proposal revision before accepting it.');
        if (row.acceptanceRequestId === clientRequestId) return guestView(tx, row);
        if (row.acceptedAt) throw problem('conflict', 'This proposal was already accepted.');
        const [recorded] = await tx
          .update(packets)
          .set({ acceptedAt: new Date(), acceptanceRequestId: clientRequestId })
          .where(packetKey(row))
          .returning(proposalPacketSummary);
        if (!recorded) throw problem('internal');
        await auditRequest(request, tx, {
          orgId: row.orgId,
          actorType: 'portal',
          actorLabel: 'Project proposal recipient',
          action: 'estimating.proposal_accepted',
          resourceType: 'project_estimate_proposal',
          resourceId: row.id,
          after: {
            pdfSha256: row.pdfSha256,
            estimateRevisionId: row.estimateRevisionId,
            recipientGrantId: row.recipientGrantId,
          },
        });
        await tx.execute(sql`select set_config('app.org_id', ${row.orgId}, true)`);
        await enqueue(tx, {
          orgId: row.orgId,
          task: 'estimating.proposal_accepted',
          aggregateType: 'project_estimate_proposal',
          aggregateId: row.id,
          payload: { packetId: row.id, projectId: row.projectId },
          correlationId: request.id,
          jobKey: 'estimating.proposal_accepted:' + row.id,
        });
        return guestView(tx, recorded);
      });
      return reply.header('cache-control', cache).send(result);
    },
  );
};

export default homeownerEstimateProposals;
