import { randomUUID } from 'node:crypto';
import {
  InviteEnterpriseVendor,
  VendorOnboardingInvitation,
  VendorOnboardingInvitationList,
} from '@fieldline/contracts';
import { and, desc, eq, exists, gt, inArray, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { enterpriseBidScopeTemplates as templates } from '../../db/schema/enterpriseReviewedRfq';
import {
  enterpriseVendorOnboardingInvites as invites,
  enterpriseVendorOnboardingProfileRevisions as profiles,
} from '../../db/schema/enterpriseVendorOnboarding';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled } from './access';
import {
  onboardingToken,
  onboardingTokenHash,
  type OnboardingInvite,
} from './vendorOnboardingData';

const path = '/enterprise/vendors/onboarding/invitations';
const config = { permission: 'org:settings_update' } as const;
const cache = 'private, no-store';
const tags = ['enterprise'];

function dto(row: OnboardingInvite, now = new Date(), profileRevision: number | null = null) {
  return VendorOnboardingInvitation.parse({
    id: row.id,
    legalName: row.legalName,
    contactEmail: row.contactEmail,
    verificationReference: row.verificationReference,
    trades: row.trades,
    invitedAt: row.invitedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    status: row.expiresAt > now ? 'invited' : 'expired',
    profileRevision,
    delivery: row.delivery,
    updatedAt: row.updatedAt.toISOString(),
  });
}

const vendorOnboarding: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: { tags, response: { 200: VendorOnboardingInvitationList } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const now = new Date();
        const current = tx
          .selectDistinctOn([profiles.vendorId], {
            vendorId: profiles.vendorId,
            revision: profiles.revision,
          })
          .from(profiles)
          .where(eq(profiles.orgId, orgId))
          .orderBy(profiles.vendorId, desc(profiles.revision))
          .as('current_vendor_profile');
        const rows = await tx
          .select({ invite: invites, profileRevision: current.revision })
          .from(invites)
          .leftJoin(current, eq(current.vendorId, invites.id))
          .where(eq(invites.orgId, orgId))
          .orderBy(desc(invites.invitedAt), desc(invites.id))
          .limit(300);
        return rows.map(({ invite, profileRevision }) => dto(invite, now, profileRevision));
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    path,
    {
      config: { ...config, rateLimit: { max: 25, timeWindow: '1 minute' } },
      schema: {
        tags,
        body: InviteEnterpriseVendor,
        response: { 200: VendorOnboardingInvitation, 201: VendorOnboardingInvitation },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { clientRequestId, verificationReference } = request.body;
      const legalName = request.body.legalName.normalize('NFKC').replace(/\s+/g, ' ').trim();
      const normalizedName = legalName.toLowerCase();
      const contactEmail = request.body.contactEmail.toLowerCase();
      const tradeIds = [...request.body.tradeIds].sort();
      if (legalName.length < 2 || legalName.length > 180)
        throw problem('validation_failed', 'Enter a company name between 2 and 180 characters.');
      const requestHash = onboardingTokenHash(
        JSON.stringify([legalName, contactEmail, verificationReference, tradeIds]),
      );
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${'enterprise-vendor-onboarding:' + orgId}, 0))`,
        );
        const [prior] = await tx
          .select()
          .from(invites)
          .where(and(eq(invites.orgId, orgId), eq(invites.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.invitedByUserId !== userId || prior.requestHash !== requestHash)
            throw problem(
              'conflict',
              'This request already saved a different onboarding invitation.',
            );
          return { row: prior, created: false };
        }
        const now = new Date();
        const [duplicate] = await tx
          .select({ id: invites.id })
          .from(invites)
          .where(
            and(
              eq(invites.orgId, orgId),
              or(
                gt(invites.expiresAt, now),
                exists(
                  tx
                    .select({ id: profiles.id })
                    .from(profiles)
                    .where(and(eq(profiles.orgId, orgId), eq(profiles.vendorId, invites.id))),
                ),
              ),
              or(
                eq(invites.normalizedName, normalizedName),
                eq(invites.contactEmail, contactEmail),
              ),
            ),
          )
          .limit(1);
        if (duplicate)
          throw problem(
            'conflict',
            'This company or business contact already has an active invitation or submitted profile.',
          );

        const trades = await tx
          .selectDistinctOn([templates.tradeId], { id: templates.tradeId, name: templates.trade })
          .from(templates)
          .where(and(eq(templates.orgId, orgId), inArray(templates.tradeId, tradeIds)))
          .orderBy(templates.tradeId, desc(templates.revision));
        if (trades.length !== tradeIds.length)
          throw problem('validation_failed', 'Choose approved trades from this company.');
        const id = randomUUID();
        const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        const [row] = await tx
          .insert(invites)
          .values({
            id,
            orgId,
            legalName,
            normalizedName,
            contactEmail,
            verificationReference,
            trades,
            clientRequestId,
            requestHash,
            invitedByUserId: userId,
            invitedAt: now,
            expiresAt,
            tokenHash: onboardingTokenHash(
              onboardingToken(app.config.session.secret, { orgId, id }),
            ),
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(tx, orgId, userId, 'vendor_onboarding', id, 'vendor.onboarding_invited', null, {
          tradeIds,
          expiresAt: expiresAt.toISOString(),
        });
        await enqueue(tx, {
          orgId,
          task: 'vendor.onboarding_invitation_queued',
          aggregateType: 'vendor_onboarding',
          aggregateId: id,
          payload: { invitationId: id },
          correlationId: request.id,
          jobKey: 'vendor.onboarding_invitation_queued:' + id,
        });
        return { row, created: true };
      });
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(dto(result.row));
    },
  );
};

export default vendorOnboarding;
