import { createHash } from 'node:crypto';
import {
  DecideVendorQualification,
  RequiredVendorQualificationCredentials,
  VendorQualificationDirectory,
  VendorQualificationReceipt,
  VendorQualificationWorkspace,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseBidScopeTemplates as templates } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqVendorProfiles as rfqProfiles } from '../../db/schema/enterpriseRfqInvitations';
import {
  enterpriseVendorOnboardingInvites as invites,
  enterpriseVendorOnboardingProfileRevisions as profiles,
} from '../../db/schema/enterpriseVendorOnboarding';
import { enterpriseVendorQualificationDecisions as decisions } from '../../db/schema/enterpriseVendorQualification';
import { memberships } from '../../db/schema/team';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { notify } from '../../services/notifications';
import { audit, checkEnabled } from './access';
import { latestRfqVendorProfiles, lockRfqVendors } from './rfqVendors';
import { companyPricing } from './salesEstimateSources';
import { currentVendorCredentials, readVendorCredential } from './vendorCredentialData';
import { lockVendorOnboardingRecord, onboardingTokenHash } from './vendorOnboardingData';
import { suspendedVendor, suspensionDto } from './vendorSuspensionData';
import { scheduleVendorExpiryWarnings } from './vendorExpiryWarningData';

const root = '/enterprise/vendors/onboarding/:vendorId/qualification';
const config = { permission: 'vendor_compliance:review' } as const;
const params = z.object({ vendorId: z.uuid() });
const cache = 'private, no-store';
const tags = ['enterprise'];
type Workspace = z.infer<typeof VendorQualificationWorkspace>;

function receipt(row: typeof decisions.$inferSelect) {
  return VendorQualificationReceipt.parse({
    ...row,
    decidedAt: row.decidedAt.toISOString(),
  });
}

async function qualificationData(tx: Tx, orgId: string, vendorId: string) {
  const [invite] = await tx
    .select()
    .from(invites)
    .where(and(eq(invites.orgId, orgId), eq(invites.id, vendorId)));
  if (!invite) throw problem('not_found');
  const [profile] = await tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.orgId, orgId), eq(profiles.vendorId, vendorId)))
    .orderBy(desc(profiles.revision))
    .limit(1);
  const history = await tx
    .select()
    .from(decisions)
    .where(and(eq(decisions.orgId, orgId), eq(decisions.vendorId, vendorId)))
    .orderBy(desc(decisions.revision))
    .limit(200);
  const { effectiveOn } = await companyPricing(tx, orgId);
  const current = await currentVendorCredentials(tx, orgId, vendorId);
  const credentials = current.map(({ row, file }) => ({
    credentialId: row.id,
    uploadId: file.id,
    type: row.documentType,
    revision: row.revision,
    expiresOn: row.expiresOn,
    sha256: file.sha256Hex,
  }));
  const suspension = await suspendedVendor(tx, orgId, vendorId);
  return { invite, profile, history, current, credentials, effectiveOn, suspension };
}

function state(data: Awaited<ReturnType<typeof qualificationData>>): Workspace['status'] {
  if (data.suspension) return 'suspended';
  const [current] = data.history;
  if (!current || current.qualificationRevisionId !== data.profile?.id) return 'pending';
  if (
    current.decision === 'approved' &&
    current.nextReviewOn &&
    current.nextReviewOn < data.effectiveOn
  )
    return 'review_due';
  return current.decision;
}

function nextReviewDate(effectiveOn: string, expirations: string[]) {
  const review = new Date(effectiveOn + 'T00:00:00Z');
  review.setUTCDate(review.getUTCDate() + 365);
  return [review.toISOString().slice(0, 10), ...expirations].sort()[0]!;
}

/**
 * Keep the RFQ vendor list in step with onboarding qualification. An approved
 * vendor becomes invitable to reviewed RFQs under the same vendorId (the
 * onboarding invite id), filled only from the profile and credentials the
 * reviewer already validated in this transaction. A rejection pauses
 * invitations by turning consent off on a new profile revision.
 */
async function syncRfqVendorProfile(
  tx: Tx,
  input: {
    orgId: string;
    userId: string;
    vendorId: string;
    decisionId: string;
    decision: 'approved' | 'rejected';
    note: string;
    clientRequestId: string;
    profile: typeof profiles.$inferSelect;
    reviewedCredentials: Awaited<ReturnType<typeof qualificationData>>['credentials'];
  },
) {
  await lockRfqVendors(tx, input.orgId);
  const [current] = await latestRfqVendorProfiles(tx, input.orgId, [input.vendorId]);
  const revision = (current?.revision ?? 0) + 1;
  const reason = (prefix: string) => {
    const full = prefix + input.note;
    return full.length <= 700 ? full : prefix + 'Decision ' + input.decisionId + '.';
  };
  const requestHash = createHash('sha256')
    .update(JSON.stringify(['qualification-' + input.decision, input.decisionId, revision]))
    .digest('hex');
  if (input.decision === 'rejected') {
    if (!current) return;
    const [row] = await tx
      .insert(rfqProfiles)
      .values({
        orgId: input.orgId,
        vendorId: input.vendorId,
        revision,
        name: current.name,
        recipientEmail: current.recipientEmail,
        tradeIds: current.tradeIds,
        regions: current.regions,
        insuranceValidThrough: current.insuranceValidThrough,
        insuranceReviewReference: current.insuranceReviewReference,
        invitationConsent: false,
        consentReference: '',
        approvalReason: reason('Qualification rejected through vendor onboarding. '),
        reviewedByUserId: input.userId,
        clientRequestId: input.clientRequestId,
        requestHash,
      })
      .returning();
    if (!row) throw problem('internal');
    await audit(
      tx,
      input.orgId,
      input.userId,
      'bid_vendor',
      input.vendorId,
      'bid.vendor_qualified',
      { profileId: current.id, revision: current.revision },
      {
        profileId: row.id,
        revision: row.revision,
        qualificationDecisionId: input.decisionId,
        invitationConsent: false,
      },
    );
    return;
  }
  const primary =
    input.profile.contacts.find(({ primary }) => primary) ?? input.profile.contacts[0];
  if (!primary) throw problem('internal');
  const insurance = input.reviewedCredentials.find(({ type }) => type === 'insurance');
  const allRegions = input.profile.regions.map(({ code }) => code);
  // bid_vendor_profiles caps regions at 20; keep the first 20 and record the
  // truncation in the audit trail instead of failing the qualification.
  const regions = allRegions.slice(0, 20);
  const [row] = await tx
    .insert(rfqProfiles)
    .values({
      orgId: input.orgId,
      vendorId: input.vendorId,
      revision,
      name: input.profile.legalName,
      recipientEmail: primary.email,
      tradeIds: input.profile.trades.map(({ id }) => id),
      regions,
      insuranceValidThrough: insurance?.expiresOn ?? null,
      insuranceReviewReference: insurance
        ? 'Reviewed insurance credential ' + insurance.credentialId
        : '',
      invitationConsent: true,
      consentReference: 'Vendor onboarding invitation ' + input.vendorId,
      approvalReason: reason('Qualified through vendor onboarding. '),
      reviewedByUserId: input.userId,
      clientRequestId: input.clientRequestId,
      requestHash,
    })
    .returning();
  if (!row) throw problem('internal');
  await audit(
    tx,
    input.orgId,
    input.userId,
    'bid_vendor',
    input.vendorId,
    'bid.vendor_qualified',
    current ? { profileId: current.id, revision: current.revision } : null,
    {
      profileId: row.id,
      revision: row.revision,
      qualificationDecisionId: input.decisionId,
      ...(allRegions.length > regions.length
        ? { regionsTotal: allRegions.length, regionsBridged: regions.length }
        : {}),
    },
  );
}

const vendorQualification: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/enterprise/vendors/onboarding/qualifications',
    {
      config,
      schema: { tags, response: { 200: VendorQualificationDirectory } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        return tx
          .select({ id: invites.id, legalName: invites.legalName })
          .from(invites)
          .where(eq(invites.orgId, orgId))
          .orderBy(asc(invites.legalName), asc(invites.id))
          .limit(300);
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.get(
    root,
    {
      config,
      schema: { tags, params, response: { 200: VendorQualificationWorkspace } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const data = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        return qualificationData(tx, orgId, request.params.vendorId);
      });
      const revision = data.history[0]?.revision ?? 0;
      setEtag(reply, revision);
      return reply.header('cache-control', cache).send({
        status: state(data),
        suspension: data.suspension ? suspensionDto(data.suspension) : null,
        revision,
        effectiveOn: data.effectiveOn,
        legalName: data.profile?.legalName ?? data.invite.legalName,
        profile: data.profile
          ? {
              id: data.profile.id,
              revision: data.profile.revision,
              trades: data.profile.trades,
              regions: data.profile.regions,
            }
          : null,
        credentials: data.credentials,
        requiredCredentials: [...RequiredVendorQualificationCredentials],
        history: data.history.map(receipt),
      });
    },
  );

  app.post(
    root,
    {
      config: { ...config, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags,
        params,
        body: DecideVendorQualification,
        response: { 200: VendorQualificationReceipt, 201: VendorQualificationReceipt },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const {
        vendorId,
        qualificationRevisionId,
        decision,
        note,
        riskDisposition,
        riskReviewReference,
        clientRequestId,
      } = request.body;
      if (vendorId !== request.params.vendorId) throw problem('not_found');
      const revision = parseIfMatch(request);
      const credentialIds = [...request.body.credentialIds].sort();
      const hash = onboardingTokenHash(
        JSON.stringify([
          revision,
          qualificationRevisionId,
          decision,
          note,
          riskDisposition,
          riskReviewReference,
          credentialIds,
        ]),
      );
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await lockVendorOnboardingRecord(tx, vendorId);
        const [matching] = await tx
          .select()
          .from(decisions)
          .where(
            and(
              eq(decisions.orgId, orgId),
              eq(decisions.vendorId, vendorId),
              eq(decisions.clientRequestId, clientRequestId),
            ),
          );
        if (matching) {
          if (matching.decidedByUserId !== userId || matching.requestHash !== hash)
            throw problem(
              'conflict',
              'This request already recorded a different qualification decision.',
            );
          return { row: matching, created: false };
        }
        const data = await qualificationData(tx, orgId, vendorId);
        const [last] = data.history;
        assertRevision(last?.revision ?? 0, revision);
        if (!data.profile)
          throw problem('conflict', 'The owner must first submit a vendor profile.');
        if (data.profile.id !== qualificationRevisionId)
          throw problem(
            'precondition_failed',
            'The vendor submitted a different profile revision.',
          );
        if (data.profile.submittedByUserId === userId)
          throw problem(
            'forbidden',
            'Assign another compliance reviewer to review your vendor profile.',
          );

        const reviewedCredentials = data.credentials.filter(({ credentialId }) =>
          credentialIds.includes(credentialId),
        );
        if (reviewedCredentials.length !== credentialIds.length)
          throw problem(
            'precondition_failed',
            'The reviewed credential has a newer revision or is no longer available.',
          );
        let nextReviewOn: string | null = null;
        if (decision === 'approved') {
          if (riskDisposition === 'unacceptable')
            throw problem(
              'validation_failed',
              'Only an acceptable risk review can support approval.',
            );
          const required = RequiredVendorQualificationCredentials.map((type) =>
            reviewedCredentials.find(
              (item) => item.type === type && item.expiresOn && item.expiresOn >= data.effectiveOn,
            ),
          );
          if (required.some((item) => !item))
            throw problem(
              'validation_failed',
              'Review current, unexpired insurance and license documents before approval.',
            );
          if (
            reviewedCredentials.some((item) => item.expiresOn && item.expiresOn < data.effectiveOn)
          )
            throw problem('validation_failed', 'Review a new revision for the expired credential.');
          const tradeIds = data.profile.trades.map(({ id }) => id);
          const currentTrades = await tx
            .selectDistinct({ id: templates.tradeId })
            .from(templates)
            .where(and(eq(templates.orgId, orgId), inArray(templates.tradeId, tradeIds)));
          if (!tradeIds.length || currentTrades.length !== tradeIds.length)
            throw problem(
              'validation_failed',
              'Review the approved trade scope before qualification.',
            );
          await Promise.all(
            data.current
              .filter(({ row }) => credentialIds.includes(row.id))
              .map(({ file }) => readVendorCredential(app.storage, file)),
          );
          nextReviewOn = nextReviewDate(
            data.effectiveOn,
            reviewedCredentials.flatMap(({ expiresOn }) => (expiresOn ? [expiresOn] : [])),
          );
        }
        const [row] = await tx
          .insert(decisions)
          .values({
            orgId,
            vendorId,
            qualificationRevisionId,
            revision: revision + 1,
            decision,
            note,
            riskDisposition,
            riskReviewReference,
            reviewedCredentials,
            nextReviewOn,
            decidedByUserId: userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'vendor_onboarding',
          vendorId,
          'vendor.qualification_decided',
          last ? { decision: last.decision, revision: last.revision } : null,
          {
            decision,
            revision: row.revision,
            qualificationRevisionId,
            credentialIds,
            nextReviewOn,
          },
        );
        await syncRfqVendorProfile(tx, {
          orgId,
          userId,
          vendorId,
          decisionId: row.id,
          decision,
          note,
          clientRequestId,
          profile: data.profile,
          reviewedCredentials,
        });
        await enqueue(tx, {
          orgId,
          task: 'vendor.qualification_decided',
          aggregateType: 'vendor_onboarding',
          aggregateId: vendorId,
          payload: { decisionId: row.id },
          correlationId: request.id,
          jobKey: 'vendor.qualification_decided:' + row.id,
        });
        if (decision === 'approved') await scheduleVendorExpiryWarnings(tx, orgId, vendorId);
        return { row, created: true };
      });
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(receipt(result.row));
    },
  );
};

export const VendorQualificationEvent = z.object({ decisionId: z.uuid() });

export async function notifyVendorQualification(
  tx: Tx,
  orgId: string,
  eventId: string,
  { decisionId }: z.infer<typeof VendorQualificationEvent>,
) {
  const [person] = await tx
    .select({ id: memberships.id })
    .from(decisions)
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, decisions.decidedByUserId),
        eq(memberships.status, 'active'),
      ),
    )
    .where(and(eq(decisions.orgId, orgId), eq(decisions.id, decisionId)));
  if (!person) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: person.id,
    title: 'Vendor qualification decision recorded',
    category: 'system',
    link: '/enterprise/bids',
    dedupeKey: 'vendor.qualification_decided:' + decisionId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}

export default vendorQualification;
