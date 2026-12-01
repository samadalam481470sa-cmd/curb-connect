import { ExtendRfqDeadline, RfqDeadline, RfqDeadlineExtension } from '@fieldline/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  enterpriseReviewedRfqs as drafts,
  enterpriseReviewedRfqIssues as issues,
} from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqDeadlineExtensions as extensions } from '../../db/schema/enterpriseRfqDeadlines';
import { organizations } from '../../db/schema/orgs';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { rfqDeadlineExtensions, type RfqDeadlineScope } from './rfqDeadlineData';
import { scopeWhere } from './rfqDeliveryData';
import { activeRfqReminderPolicy, queueReviewedRfqReminders } from './rfqReminders';

const path = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId/deadline';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const config = { permission: 'org:settings_update' } as const;
const write = { ...config, rateLimit: { max: 12, timeWindow: '1 minute' } } as const;
const tags = ['enterprise'];
const cache = 'private, no-store';

function dto(row: typeof extensions.$inferSelect) {
  return RfqDeadlineExtension.parse({
    ...row,
    previousDueAt: row.previousDueAt.toISOString(),
    dueAt: row.dueAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
  });
}

async function issuedPackage(tx: Tx, scope: RfqDeadlineScope, lock: boolean) {
  const { orgId, projectId, packageId } = scope;
  await checkEnabled(tx, orgId);
  await checkProject(tx, orgId, projectId, 'share');
  const pack = await getPackage(tx, orgId, projectId, packageId, lock);
  const [issued] = await tx
    .select({ issueId: issues.id, dueAt: drafts.dueAt, autoRemind: drafts.autoRemind })
    .from(drafts)
    .innerJoin(issues, scopeWhere(issues, scope))
    .where(scopeWhere(drafts, scope));
  if (!issued) throw problem('not_found');
  return { ...issued, collecting: pack.status === 'collecting' };
}

const rfqDeadlines: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: RfqDeadline } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        const issued = await issuedPackage(tx, scope, false);
        const history = await rfqDeadlineExtensions(tx, scope).limit(100);
        return {
          originalDueAt: issued.dueAt.toISOString(),
          dueAt: (history[0]?.dueAt ?? issued.dueAt).toISOString(),
          revision: history[0]?.revision ?? 0,
          collecting: issued.collecting,
          extensions: history.map(dto),
        };
      });
      setEtag(reply, result.revision);
      return reply.header('cache-control', cache).send(result);
    },
  );
  app.post(
    path,
    {
      config: write,
      schema: {
        tags,
        params,
        body: ExtendRfqDeadline,
        response: { 200: RfqDeadlineExtension, 201: RfqDeadlineExtension },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { reason, expectedRevision, clientRequestId } = request.body;
      const dueAt = new Date(request.body.dueAt);
      const result = await tenantTx(request, async (tx) => {
        const issued = await issuedPackage(tx, scope, true);
        const [prior] = await tx
          .select()
          .from(extensions)
          .where(
            and(
              eq(extensions.orgId, orgId),
              eq(extensions.projectId, scope.projectId),
              eq(extensions.packageId, scope.packageId),
              eq(extensions.clientRequestId, clientRequestId),
            ),
          );
        if (prior) {
          if (
            prior.recordedByUserId !== userId ||
            prior.reason !== reason ||
            prior.dueAt.getTime() !== dueAt.getTime() ||
            prior.revision !== expectedRevision + 1
          )
            throw problem('conflict', 'This request recorded a different deadline extension.');
          return { created: false, receipt: dto(prior) };
        }
        if (!issued.collecting) throw problem('conflict', 'The bid package has a final decision.');
        const [latest] = await rfqDeadlineExtensions(tx, scope).limit(1);
        assertRevision(latest?.revision ?? 0, expectedRevision);
        const previousDueAt = latest?.dueAt ?? issued.dueAt;
        if (dueAt.getTime() <= Math.max(previousDueAt.getTime(), Date.now()))
          throw problem(
            'validation_failed',
            'Choose a future deadline later than the current deadline.',
          );
        const [company] = await tx
          .select({
            dueOn: sql<string>`(${dueAt.toISOString()}::timestamptz at time zone case when exists (
              select 1 from pg_catalog.pg_timezone_names where name = ${organizations.timezone}
            ) then ${organizations.timezone} else 'UTC' end)::date::text`,
          })
          .from(organizations)
          .where(eq(organizations.id, orgId));
        if (!company) throw problem('not_found');
        const [saved] = await tx
          .insert(extensions)
          .values({
            ...scope,
            issueId: issued.issueId,
            revision: expectedRevision + 1,
            previousDueAt,
            dueAt,
            dueOn: company.dueOn,
            reason,
            recordedByUserId: userId,
            clientRequestId,
          })
          .returning();
        if (!saved) throw problem('internal');
        const receipt = dto(saved);
        await audit(
          tx,
          orgId,
          userId,
          'bid_rfq_deadline_extension',
          saved.id,
          'bid.rfq_deadline_extended',
          { dueAt: receipt.previousDueAt },
          { ...scope, dueAt: receipt.dueAt, revision: receipt.revision, reason },
        );
        await enqueue(tx, {
          orgId,
          task: 'bid.rfq_deadline_extended',
          aggregateType: 'bid_rfq_deadline_extension',
          aggregateId: saved.id,
          payload: {
            projectId: scope.projectId,
            packageId: scope.packageId,
            issueId: issued.issueId,
            extensionId: saved.id,
          },
          correlationId: request.id,
          jobKey: 'bid.rfq_deadline_extended:' + saved.id,
        });
        if (await activeRfqReminderPolicy(tx, scope, issued.autoRemind)) {
          const recipients = await tx.select({ invitationId: deliveries.invitationId }).from(deliveries)
            .where(scopeWhere(deliveries, scope));
          await queueReviewedRfqReminders(tx, scope, dueAt,
            recipients.map(({ invitationId }) => invitationId), request.id);
        }
        return { created: true, receipt };
      });
      setEtag(reply, result.receipt.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(result.receipt);
    },
  );
};
export default rfqDeadlines;
