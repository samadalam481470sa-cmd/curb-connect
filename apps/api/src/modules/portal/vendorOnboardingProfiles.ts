import {
  SubmitVendorOnboardingProfile,
  VendorOnboardingAccess,
  VendorOnboardingProfile,
  VendorOnboardingProfileWorkspace,
} from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseVendorOnboardingProfileRevisions as profiles } from '../../db/schema/enterpriseVendorOnboarding';
import { platformTx, requireUser } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit } from '../enterprise/access';
import { archivedVendor } from '../enterprise/vendorArchiveData';
import {
  claimOnboardingOwner,
  verifyOnboardingOwner,
  onboardingTokenHash,
  readOnboardingInvitation,
  type OnboardingInvite,
} from '../enterprise/vendorOnboardingData';
import { vendorServiceRegions } from '../enterprise/vendorServiceRegions';

const root = '/portal/vendor/onboarding/:invitationId/profile';
const params = z.object({ invitationId: z.uuid() });
const config = { auth: 'user', rateLimit: { max: 20, timeWindow: '1 minute' } } as const;
const tags = ['portal'];
const operation = 'portal.vendor_onboarding_profile';
const cache = 'private, no-store';

function dto(row: typeof profiles.$inferSelect) {
  return VendorOnboardingProfile.parse({
    id: row.id,
    vendorId: row.vendorId,
    revision: row.revision,
    legalName: row.legalName,
    dba: row.dba,
    contacts: row.contacts,
    trades: row.trades,
    regions: row.regions,
    submittedAt: row.submittedAt.toISOString(),
    status: 'submitted',
  });
}

async function currentOwnerProfile(tx: Tx, row: OnboardingInvite, userId: string) {
  await verifyOnboardingOwner(tx, row, userId);
  const [profile] = await tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.orgId, row.orgId), eq(profiles.vendorId, row.id)))
    .orderBy(desc(profiles.revision))
    .limit(1);
  if (profile && profile.submittedByUserId !== userId) throw problem('not_found');
  return profile;
}

export function registerVendorOnboardingProfile(app: Parameters<FastifyPluginAsyncZod>[0]) {
  app.post(
    root + '/open',
    {
      config,
      schema: {
        tags,
        params,
        body: VendorOnboardingAccess,
        response: { 200: VendorOnboardingProfileWorkspace },
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const result = await platformTx(request, operation, async (tx) => {
        const { row } = await readOnboardingInvitation(
          tx,
          app.config.session.secret,
          request.params.invitationId,
          request.body.token,
        );
        const profile = await currentOwnerProfile(tx, row, userId);
        return {
          vendorId: row.id,
          legalName: row.legalName,
          verifiedEmail: row.contactEmail,
          trades: row.trades,
          regions: vendorServiceRegions,
          profile: profile ? dto(profile) : null,
        };
      });
      setEtag(reply, result.profile?.revision ?? 0);
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.post(
    root,
    {
      config,
      schema: {
        tags,
        params,
        body: SubmitVendorOnboardingProfile,
        response: { 200: VendorOnboardingProfile, 201: VendorOnboardingProfile },
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const { vendorId, token, clientRequestId, legalName, dba } = request.body;
      if (vendorId !== request.params.invitationId) throw problem('not_found');
      const expected = parseIfMatch(request);
      const contacts = request.body.contacts.map((contact) => ({
        ...contact,
        email: contact.email.toLowerCase(),
      }));
      const tradeIds = [...request.body.tradeIds].sort();
      const regionIds = [...request.body.regionIds].sort();
      const hash = onboardingTokenHash(
        JSON.stringify([expected, legalName, dba, contacts, tradeIds, regionIds]),
      );
      const result = await platformTx(
        request,
        operation,
        async (tx) => {
          const { row } = await readOnboardingInvitation(
            tx,
            app.config.session.secret,
            vendorId,
            token,
            true,
          );
          const current = await currentOwnerProfile(tx, row, userId);
          const scope = and(eq(profiles.orgId, row.orgId), eq(profiles.vendorId, row.id));
          const [prior] = await tx
            .select()
            .from(profiles)
            .where(and(scope, eq(profiles.clientRequestId, clientRequestId)));
          if (prior) {
            if (prior.submittedByUserId !== userId || prior.requestHash !== hash)
              throw problem(
                'conflict',
                'This request already submitted different profile details.',
              );
            return { profile: prior, created: false };
          }
          if (await archivedVendor(tx, row.orgId, row.id))
            throw problem('forbidden', 'This vendor profile has been archived.');
          assertRevision(current?.revision ?? 0, expected);
          if (contacts.find(({ primary }) => primary)?.email !== row.contactEmail)
            throw problem(
              'validation_failed',
              'Use the invited verified address for the primary contact.',
            );
          const trades = row.trades.filter(({ id }) => tradeIds.includes(id));
          const regions = vendorServiceRegions.filter(({ id }) => regionIds.includes(id));
          if (trades.length !== tradeIds.length || regions.length !== regionIds.length)
            throw problem(
              'validation_failed',
              'Choose invited trades and available service regions.',
            );
          await tx.execute(sql`select set_config('app.org_id', ${row.orgId}, true)`);
          await claimOnboardingOwner(tx, row, userId);
          const [profile] = await tx
            .insert(profiles)
            .values({
              orgId: row.orgId,
              vendorId,
              revision: expected + 1,
              legalName,
              dba,
              contacts,
              trades,
              regions,
              submittedByUserId: userId,
              clientRequestId,
              requestHash: hash,
            })
            .returning();
          if (!profile) throw problem('internal');
          await audit(
            tx,
            row.orgId,
            userId,
            'vendor_onboarding',
            vendorId,
            'vendor.onboarding_profile_submitted',
            current ? { revision: current.revision } : null,
            { revision: profile.revision, tradeIds, regionIds },
          );
          await enqueue(tx, {
            orgId: row.orgId,
            task: 'vendor.onboarding_profile_submitted',
            aggregateType: 'vendor_onboarding',
            aggregateId: vendorId,
            payload: { profileId: profile.id },
            correlationId: request.id,
            jobKey: 'vendor.onboarding_profile_submitted:' + profile.id,
          });
          return { profile, created: true };
        },
        { orgId: null, userId },
      );
      setEtag(reply, result.profile.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(dto(result.profile));
    },
  );
}
