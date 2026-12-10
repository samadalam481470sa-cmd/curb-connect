import { EstablishedVendorProfileSummary } from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseVendorOnboardingProfileRevisions as profiles } from '../../db/schema/enterpriseVendorOnboarding';
import { enterpriseVendorQualificationDecisions as decisions } from '../../db/schema/enterpriseVendorQualification';
import { organizations } from '../../db/schema/orgs';
import { platformTx, requireUser } from '../../http/context';
import { problem } from '../../http/problem';
import { companyPricing } from '../enterprise/salesEstimateSources';
import { archivedVendor } from '../enterprise/vendorArchiveData';
import { vendorQualificationStatus } from '../enterprise/vendorQualificationStatus';
import { suspendedVendor } from '../enterprise/vendorSuspensionData';
import { readEstablishedVendor } from './establishedVendorAccess';

const vendorProfileDetails: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/portal/vendor/profiles/:vendorId',
    {
      config: { auth: 'user', rateLimit: { max: 45, timeWindow: '1 minute' } },
      schema: {
        tags: ['portal'],
        params: z.object({ vendorId: z.uuid() }),
        response: { 200: EstablishedVendorProfileSummary },
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const { vendorId } = request.params;
      const detail = await platformTx(request, 'portal.vendor_profile_summary', async (tx) => {
        const { orgId } = await readEstablishedVendor(tx, vendorId, userId, false);
        const [profile] = await tx
          .select({
            id: profiles.id,
            legalName: profiles.legalName,
            revision: profiles.revision,
            trades: profiles.trades,
            regions: profiles.regions,
            submittedAt: profiles.submittedAt,
            company: organizations.displayName,
          })
          .from(profiles)
          .innerJoin(organizations, eq(organizations.id, profiles.orgId))
          .where(
            and(
              eq(profiles.orgId, orgId),
              eq(profiles.vendorId, vendorId),
              eq(profiles.submittedByUserId, userId),
            ),
          )
          .orderBy(desc(profiles.revision))
          .limit(1);
        if (!profile) throw problem('not_found');
        const [current] = await tx
          .select({
            qualificationRevisionId: decisions.qualificationRevisionId,
            decision: decisions.decision,
            nextReviewOn: decisions.nextReviewOn,
          })
          .from(decisions)
          .where(and(eq(decisions.orgId, orgId), eq(decisions.vendorId, vendorId)))
          .orderBy(desc(decisions.revision))
          .limit(1);
        const { effectiveOn } = await companyPricing(tx, orgId);
        const suspended = Boolean(await suspendedVendor(tx, orgId, vendorId));
      const archived = Boolean(await archivedVendor(tx, orgId, vendorId));
        return EstablishedVendorProfileSummary.parse({
          ...profile,
          vendorId,
          submittedAt: profile.submittedAt.toISOString(),
          status: vendorQualificationStatus({
            current,
            profileId: profile.id,
            effectiveOn,
            suspended,
            archived,
          }),
          nextReviewOn:
            current?.qualificationRevisionId === profile.id ? current.nextReviewOn : null,
        });
      });
      return reply.header('cache-control', 'private, no-store').send(detail);
    },
  );
};

export default vendorProfileDetails;
