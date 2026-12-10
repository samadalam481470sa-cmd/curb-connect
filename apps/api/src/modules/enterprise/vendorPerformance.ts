import { VendorPerformance, VendorPerformanceQuery } from '@fieldline/contracts';
import { and, asc, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseProjects as projects } from '../../db/schema/enterprise';
import { enterpriseBidPackages as packages } from '../../db/schema/enterpriseBidding';
import { enterpriseReviewedRfqIssues as issues } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { enterpriseRfqResponses as responses } from '../../db/schema/enterpriseRfqResponses';
import { organizations } from '../../db/schema/orgs';
import {
  vendorProjectAssignmentPolicies as policies,
  vendorProjectAssignments as assignments,
} from '../../db/schema/enterpriseVendorAssignments';
import { enterpriseVendorOnboardingInvites as vendors } from '../../db/schema/enterpriseVendorOnboarding';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { checkEnabled } from './access';

const pageSize = 25;
const vendorPerformance: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/enterprise/vendors/:vendorId/performance',
    {
      config: { permission: 'vendor_performance:read' },
      schema: {
        tags: ['enterprise'],
        params: z.object({ vendorId: z.uuid() }),
        querystring: VendorPerformanceQuery,
        response: { 200: VendorPerformance },
      },
    },
    async (request, reply) => {
      const actor = requireOrg(request);
      const { orgId } = actor;
      const { vendorId } = request.params;
      const { start, end, projectIds, cursor } = request.query;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const [vendor] = await tx
          .select({ id: vendors.id })
          .from(vendors)
          .where(and(eq(vendors.orgId, orgId), eq(vendors.id, vendorId)));
        if (!vendor) throw problem('not_found');
        const scope = tx
          .selectDistinctOn([policies.projectId], {
            projectId: policies.projectId,
            managerMembershipId: policies.managerMembershipId,
          })
          .from(policies)
          .where(eq(policies.orgId, orgId))
          .orderBy(asc(policies.projectId), desc(policies.revision))
          .as('performance_project_grants');
        const ownProjects = actor.permissions.has('org:settings_update')
          ? undefined
          : eq(scope.managerMembershipId, actor.membershipId);
        if (ownProjects) {
          const assigned = tx
            .select({ projectId: assignments.projectId })
            .from(assignments)
            .where(and(eq(assignments.orgId, orgId), eq(assignments.vendorId, vendorId)));
          const invited = tx
            .select({ projectId: invitations.projectId })
            .from(invitations)
            .where(and(eq(invitations.orgId, orgId), eq(invitations.vendorId, vendorId)));
          const [accessible] = await tx
            .select({ id: scope.projectId })
            .from(scope)
            .where(
              and(
                ownProjects,
                sql`(${scope.projectId} in (${assigned}) or ${scope.projectId} in (${invited}))`,
              ),
            )
            .limit(1);
          if (!accessible) throw problem('not_found');
        }
        const chosenProjects = projectIds?.length ? inArray(projects.id, projectIds) : undefined;
        if (projectIds?.length) {
          const allowed = await tx
            .select({ id: projects.id })
            .from(projects)
            .leftJoin(scope, eq(scope.projectId, projects.id))
            .where(and(eq(projects.orgId, orgId), ownProjects, chosenProjects));
          if (allowed.length !== new Set(projectIds).size) throw problem('not_found');
        }
        const [calendar] = await tx
          .select({
            timeZone: sql<string>`case when exists (
          select 1 from pg_catalog.pg_timezone_names where name = ${organizations.timezone}
        ) then ${organizations.timezone} else 'UTC' end`,
            snapshot: sql<string>`now()::text`,
          })
          .from(organizations)
          .where(eq(organizations.id, orgId));
        if (!calendar) throw problem('not_found');
        const facts = tx
          .select({
            deliveryId: deliveries.id,
            projectId: packages.projectId,
            projectName: projects.name,
            packageId: sql<string>`${packages.id}`.as('package_id'),
            title: packages.title,
            issuedRevision: issues.packageRevision,
            sentAt: deliveries.updatedAt,
            respondedAt: responses.receivedAt,
            responseId: sql<string | null>`${responses.id}`.as('response_id'),
            invited: sql<number>`count(*) over ()::int`.as('invited'),
            responded: sql<number>`count(${responses.id}) over ()::int`.as('responded'),
            meanResponseMinutes: sql<
              number | null
            >`round(avg(greatest(0, extract(epoch from ${responses.receivedAt} - ${deliveries.updatedAt}) / 60)) filter (where ${responses.id} is not null) over ())::int`.as(
              'mean_minutes',
            ),
          })
          .from(deliveries)
          .innerJoin(
            invitations,
            and(
              eq(invitations.orgId, orgId),
              eq(invitations.id, deliveries.invitationId),
              eq(invitations.vendorId, vendorId),
            ),
          )
          .innerJoin(
            packages,
            and(
              eq(packages.orgId, orgId),
              eq(packages.id, deliveries.packageId),
              eq(packages.projectId, deliveries.projectId),
            ),
          )
          .innerJoin(projects, and(eq(projects.orgId, orgId), eq(projects.id, packages.projectId)))
          .innerJoin(issues, and(eq(issues.orgId, orgId), eq(issues.id, deliveries.issueId)))
          .leftJoin(
            responses,
            and(
              eq(responses.orgId, orgId),
              eq(responses.deliveryId, deliveries.id),
              eq(responses.revision, 1),
            ),
          )
          .leftJoin(scope, eq(scope.projectId, projects.id))
          .where(
            and(
              eq(deliveries.orgId, orgId),
              eq(deliveries.delivery, 'confirmed'),
              ne(packages.status, 'collecting'),
              ownProjects,
              chosenProjects,
              sql`(${deliveries.updatedAt} at time zone ${calendar.timeZone})::date between ${start}::date and ${end}::date`,
            ),
          )
          .as('vendor_response_facts');
        const rows = await tx
          .select()
          .from(facts)
          .where(cursor ? gt(facts.deliveryId, cursor) : undefined)
          .orderBy(asc(facts.deliveryId))
          .limit(pageSize + 1);
        const [totals] = rows.length || !cursor ? rows : await tx.select().from(facts).limit(1);
        const invited = totals?.invited ?? 0;
        const responded = totals?.responded ?? 0;
        return {
          start,
          end,
          asOf: new Date(calendar.snapshot).toISOString(),
          nextCursor: rows.length > pageSize ? rows[pageSize - 1]!.deliveryId : null,
          response: {
            invited,
            responded,
            responseRate: invited ? Math.round((responded / invited) * 10_000) / 100 : null,
            meanResponseMinutes: totals?.meanResponseMinutes ?? null,
            facts: rows
              .slice(0, pageSize)
              .map(
                ({
                  invited: _,
                  responded: __,
                  meanResponseMinutes: ___,
                  sentAt,
                  respondedAt,
                  ...row
                }) => ({
                  ...row,
                  sentAt: sentAt.toISOString(),
                  respondedAt: respondedAt?.toISOString() ?? null,
                }),
              ),
          },
        };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );
};

export default vendorPerformance;
