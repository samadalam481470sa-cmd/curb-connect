import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  estimateAssemblyRevisions as assemblies,
  projectEstimateAssemblyApplications as applications,
} from '../../db/schema/enterpriseEstimateAssemblies';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { Tx } from '../../db/runtime';
import { notify } from '../../services/notifications';

export const ProjectAssemblyEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('published'),
    assemblyRevisionId: z.uuid(),
  }),
  z.object({
    kind: z.literal('applied'),
    applicationId: z.uuid(),
    projectId: z.uuid(),
    estimateRevisionId: z.uuid(),
  }),
]);

export async function notifyAssemblyEvent(
  tx: Tx,
  orgId: string,
  eventId: string,
  event: z.infer<typeof ProjectAssemblyEvent>,
) {
  const resource =
    event.kind === 'published'
      ? tx
          .select({ userId: assemblies.publishedByUserId, id: assemblies.id })
          .from(assemblies)
          .where(and(eq(assemblies.orgId, orgId), eq(assemblies.id, event.assemblyRevisionId)))
          .as('assembly_event_actor')
      : tx
          .select({ userId: applications.createdByUserId, id: applications.id })
          .from(applications)
          .where(
            and(
              eq(applications.orgId, orgId),
              eq(applications.id, event.applicationId),
              eq(applications.projectId, event.projectId),
              eq(applications.estimateRevisionId, event.estimateRevisionId),
            ),
          )
          .as('assembly_event_actor');

  const capability = event.kind === 'published' ? 'estimate:approve' : 'estimate:read';
  const denied = tx
    .select({ id: permissionOverrides.id })
    .from(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.effect, 'deny'),
        eq(permissionOverrides.action, capability),
        or(isNull(permissionOverrides.expiresAt), gt(permissionOverrides.expiresAt, new Date())),
      ),
    );
  const [recipient] = await tx
    .select({ id: memberships.id, resourceId: resource.id })
    .from(resource)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, resource.userId),
        eq(memberships.status, 'active'),
        notExists(denied),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title:
      event.kind === 'published' ? 'Estimate assembly published' : 'Estimate assembly lines added',
    category: 'system',
    link:
      event.kind === 'published'
        ? '/enterprise/estimating/assemblies'
        : '/enterprise/projects/' + event.projectId + '/estimate',
    dedupeKey: 'estimating.assembly_' + event.kind + ':' + recipient.resourceId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
