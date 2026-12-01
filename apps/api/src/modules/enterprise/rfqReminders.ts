import {
  ChangeRfqReminderPolicy,
  RfqReminderList,
  RfqReminderPolicy,
  RfqReminderPolicyRevision,
} from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseReviewedRfqs as drafts, enterpriseReviewedRfqIssues as issues } from '../../db/schema/enterpriseReviewedRfq';
import { enterpriseRfqDeliveries as deliveries } from '../../db/schema/enterpriseRfqDelivery';
import { enterpriseRfqReminderPolicies as policies, enterpriseRfqReminders as reminders } from '../../db/schema/enterpriseRfqReminders';
import { memberships } from '../../db/schema/team';
import { organizations } from '../../db/schema/orgs';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { notify } from '../../services/notifications';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { effectiveRfqDeadline } from './rfqDeadlineData';
import { scopeWhere, type DeliveryScope } from './rfqDeliveryData';

const root = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const access = { permission: 'org:settings_update' } as const;

function policyRevisions(tx: Tx, scope: DeliveryScope) {
  return tx.select().from(policies).where(scopeWhere(policies, scope))
    .orderBy(desc(policies.revision));
}

export async function activeRfqReminderPolicy(tx: Tx, scope: DeliveryScope, original: boolean) {
  const [latest] = await policyRevisions(tx, scope).limit(1);
  return latest?.enabled ?? original;
}

function policyDto(row: typeof policies.$inferSelect) {
  return RfqReminderPolicyRevision.parse({ ...row, recordedAt: row.recordedAt.toISOString() });
}

async function issuedReminderContext(tx: Tx, scope: DeliveryScope, lock: boolean) {
  const { orgId, projectId, packageId } = scope;
  await checkEnabled(tx, orgId);
  await checkProject(tx, orgId, projectId, 'share');
  const pack = await getPackage(tx, orgId, projectId, packageId, lock);
  const [record] = await tx.select({ dueAt: drafts.dueAt, autoRemind: drafts.autoRemind })
    .from(drafts).innerJoin(issues, scopeWhere(issues, scope))
    .where(scopeWhere(drafts, scope));
  if (!record) throw problem('not_found');
  return { ...record, dueOn: pack.dueOn, collecting: pack.status === 'collecting' };
}

export async function queueReviewedRfqReminders(
  tx: Tx,
  scope: DeliveryScope,
  dueAt: Date,
  invitationIds: string[],
  correlationId: string,
) {
  if (!invitationIds.length) return;
  const timezone = sql<string>`case when exists (
    select 1 from pg_catalog.pg_timezone_names where name = ${organizations.timezone}
  ) then ${organizations.timezone} else 'UTC' end`;
  const [company] = await tx
    .select({
      timezone,
      epochMillis: sql<string>`(extract(epoch from (
        ((${dueAt.toISOString()}::timestamptz at time zone (${timezone})) - interval '1 day')
        at time zone (${timezone})
      )) * 1000)::bigint::text`,
    })
    .from(organizations)
    .where(eq(organizations.id, scope.orgId));
  if (!company) return;
  const scheduledAt = new Date(Number(company.epochMillis));
  if (scheduledAt.getTime() <= Date.now()) return;
  const saved = await tx.insert(reminders).values(invitationIds.map((invitationId) => ({
    ...scope, invitationId, dueAt, scheduledAt, timezone: company.timezone,
  }))).onConflictDoNothing().returning({ id: reminders.id });
  for (const { id } of saved) {
    await enqueue(tx, {
      orgId: scope.orgId,
      task: 'bid.rfq_reminder_due',
      aggregateType: 'bid_package',
      aggregateId: scope.packageId,
      payload: { projectId: scope.projectId, packageId: scope.packageId, reminderId: id },
      runAt: scheduledAt,
      correlationId,
      jobKey: 'bid.rfq_reminder_due:' + id,
    });
  }
}

const rfqReminders: FastifyPluginAsyncZod = async (app) => {
  app.get(
    root + '/reminders',
    { config: access, schema: { tags: ['enterprise'], params, response: { 200: RfqReminderList } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const items = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        await getPackage(tx, orgId, scope.projectId, scope.packageId);
        const rows = await tx.select().from(reminders)
          .where(scopeWhere(reminders, scope))
          .orderBy(desc(reminders.scheduledAt), desc(reminders.id))
          .limit(100);
        return rows.map((row) => ({
          ...row,
          dueAt: row.dueAt.toISOString(),
          scheduledAt: row.scheduledAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }));
      });
      return reply.header('cache-control', 'private, no-store').send({ items });
    },
  );

  app.get(
    root + '/reminder-policy',
    { config: access, schema: { tags: ['enterprise'], params, response: { 200: RfqReminderPolicy } } },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const policy = await tenantTx(request, async (tx) => {
        const record = await issuedReminderContext(tx, scope, false);
        const history = await policyRevisions(tx, scope).limit(100);
        return {
          revision: history[0]?.revision ?? 0,
          enabled: history[0]?.enabled ?? record.autoRemind,
          collecting: record.collecting,
          history: history.map(policyDto),
        };
      });
      return reply.header('cache-control', 'private, no-store').send(policy);
    },
  );

  app.put(
    root + '/reminder-policy',
    {
      config: { ...access, rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: { tags: ['enterprise'], params, body: ChangeRfqReminderPolicy,
        response: { 200: RfqReminderPolicyRevision, 201: RfqReminderPolicyRevision } },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { enabled, reason, expectedRevision, clientRequestId } = request.body;
      const result = await tenantTx(request, async (tx) => {
        const context = await issuedReminderContext(tx, scope, true);
        const [prior] = await tx.select().from(policies)
          .where(and(scopeWhere(policies, scope), eq(policies.clientRequestId, clientRequestId)));
        if (prior) {
          if (
            prior.recordedByUserId !== userId || prior.revision !== expectedRevision + 1 ||
            prior.enabled !== enabled || prior.reason !== reason
          ) throw problem('conflict', 'This request already saved a different reminder policy.');
          return { row: prior, created: false };
        }
        const [current] = await policyRevisions(tx, scope).limit(1);
        assertRevision(current?.revision ?? 0, expectedRevision);
        if (!context.collecting) throw problem('conflict', 'The RFQ has a final decision.');
        const wasEnabled = current?.enabled ?? context.autoRemind;
        if (wasEnabled === enabled) throw problem('validation_failed', 'Choose a different reminder policy.');
        const [row] = await tx.insert(policies).values({
          ...scope, enabled, reason, clientRequestId, revision: expectedRevision + 1, recordedByUserId: userId,
        }).returning();
        if (!row) throw problem('internal');
        await audit(tx, orgId, userId, 'bid_package', scope.packageId, 'bid.rfq_reminder_policy_changed',
          { enabled: wasEnabled }, policyDto(row));
        await enqueue(tx, {
          orgId,
          task: 'bid.rfq_reminder_policy_changed',
          aggregateType: 'bid_package',
          aggregateId: scope.packageId,
          payload: { projectId: scope.projectId, packageId: scope.packageId, policyId: row.id },
          correlationId: request.id,
          jobKey: 'bid.rfq_reminder_policy_changed:' + row.id,
        });
        if (enabled) {
          const deadline = await effectiveRfqDeadline(tx, scope, context);
          const recipients = await tx.select({ invitationId: deliveries.invitationId }).from(deliveries)
            .where(scopeWhere(deliveries, scope));
          await queueReviewedRfqReminders(tx, scope, deadline.dueAt,
            recipients.map(({ invitationId }) => invitationId), request.id);
        }
        return { row, created: true };
      });
      return reply.header('cache-control', 'private, no-store')
        .code(result.created ? 201 : 200).send(policyDto(result.row));
    },
  );

};

export default rfqReminders;

export const RfqReminderPolicyEvent = params.extend({ policyId: z.uuid() });

export async function notifyRfqReminderPolicy(
  tx: Tx,
  orgId: string,
  eventId: string,
  { policyId, ...scope }: z.infer<typeof RfqReminderPolicyEvent>,
) {
  const [recipient] = await tx.select({ id: memberships.id }).from(policies)
    .innerJoin(memberships, and(
      eq(memberships.orgId, orgId), eq(memberships.userId, policies.recordedByUserId),
      eq(memberships.status, 'active'),
    ))
    .where(and(scopeWhere(policies, { ...scope, orgId }), eq(policies.id, policyId)));
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: 'RFQ reminder policy recorded',
    category: 'system',
    link: '/enterprise/bids',
    dedupeKey: 'bid.rfq_reminder_policy_changed:' + policyId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}
