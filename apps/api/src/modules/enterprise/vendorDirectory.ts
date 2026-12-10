import {
  VendorDirectoryPage,
  VendorDirectoryQuery,
  type VendorQualificationWorkspace,
} from '@fieldline/contracts';
import { and, asc, desc, eq, gt, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import {
  enterpriseVendorOnboardingInvites as invites,
  enterpriseVendorOnboardingProfileRevisions as profiles,
} from '../../db/schema/enterpriseVendorOnboarding';
import { enterpriseVendorQualificationDecisions as decisions } from '../../db/schema/enterpriseVendorQualification';
import { vendorArchives as archives } from '../../db/schema/enterpriseVendorArchive';
import { vendorSuspensions as suspensions } from '../../db/schema/enterpriseVendorLifecycle';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { checkEnabled } from './access';
import { companyPricing } from './salesEstimateSources';

type Status = z.infer<typeof VendorQualificationWorkspace>['status'];

const vendorDirectory: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/enterprise/vendors/directory',
    {
      config: { permission: 'vendor_compliance:review' },
      schema: {
        tags: ['enterprise'],
        querystring: VendorDirectoryQuery,
        response: { 200: VendorDirectoryPage },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { search, status, cursor, limit } = request.query;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const { effectiveOn } = await companyPricing(tx, orgId);
        const [anchor] = cursor
          ? await tx
              .select({ id: invites.id, name: invites.legalName })
              .from(invites)
              .where(and(eq(invites.orgId, orgId), eq(invites.id, cursor)))
          : [];
        if (cursor && !anchor) throw problem('not_found');
        const currentProfile = tx
          .selectDistinctOn([profiles.vendorId])
          .from(profiles)
          .where(eq(profiles.orgId, orgId))
          .orderBy(profiles.vendorId, desc(profiles.revision))
          .as('directory_current_profile');
        const currentDecision = tx
          .selectDistinctOn([decisions.vendorId])
          .from(decisions)
          .where(eq(decisions.orgId, orgId))
          .orderBy(decisions.vendorId, desc(decisions.revision))
          .as('directory_current_decision');
        const vendorName = sql<string>`coalesce(${currentProfile.legalName}, ${invites.legalName})`;
        const qualificationStatus = sql<Status>`case when ${archives.id} is not null then 'archived' when ${suspensions.id} is not null then 'suspended' when ${currentDecision.qualificationRevisionId} is distinct from ${currentProfile.id} or ${currentDecision.id} is null then 'pending'
        when ${currentDecision.decision} = 'approved' and ${currentDecision.nextReviewOn} < ${effectiveOn}::date then 'review_due'
        else ${currentDecision.decision} end`;
        const list = await tx
          .select({
            id: invites.id,
            legalName: vendorName,
            status: qualificationStatus,
            profileRevision: currentProfile.revision,
            trades: currentProfile.trades,
            regions: currentProfile.regions,
            nextReviewOn: currentDecision.nextReviewOn,
          })
          .from(invites)
          .leftJoin(
            currentProfile,
            and(eq(invites.orgId, currentProfile.orgId), eq(invites.id, currentProfile.vendorId)),
          )
          .leftJoin(
            currentDecision,
            and(eq(invites.orgId, currentDecision.orgId), eq(invites.id, currentDecision.vendorId)),
          )
          .leftJoin(
            suspensions,
            and(eq(suspensions.orgId, orgId), eq(suspensions.vendorId, invites.id)),
          )
          .leftJoin(archives, and(eq(archives.orgId, orgId), eq(archives.vendorId, invites.id)))
          .where(
            and(
              eq(invites.orgId, orgId),
              search ? sql`position(lower(${search}) in lower(${vendorName})) > 0` : undefined,
              status ? sql`${qualificationStatus} = ${status}` : undefined,
              anchor
                ? or(
                    gt(invites.legalName, anchor.name),
                    and(eq(invites.legalName, anchor.name), gt(invites.id, anchor.id)),
                  )
                : undefined,
            ),
          )
          .orderBy(asc(invites.legalName), asc(invites.id))
          .limit(limit + 1);
        const visible = list.slice(0, limit);
        return {
          items: visible.map(({ trades, regions, nextReviewOn, ...row }) => ({
            ...row,
            tradeNames: trades?.map(({ name }) => name) ?? [],
            regionCodes: regions?.map(({ code }) => code) ?? [],
            nextReviewOn: ['approved', 'review_due'].includes(row.status) ? nextReviewOn : null,
          })),
          nextCursor: list.length > limit ? (visible.at(-1)?.id ?? null) : null,
        };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );
};

export default vendorDirectory;
