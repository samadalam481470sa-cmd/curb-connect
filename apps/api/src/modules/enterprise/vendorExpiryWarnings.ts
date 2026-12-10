import {
  SetVendorExpiryWarningPolicy,
  VendorExpiryWarningPolicy,
  VendorExpiryWarningPolicyRevision,
} from '@fieldline/contracts';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  vendorCredentialExpiryWarnings as warnings,
  vendorExpiryWarningPolicies as policies,
} from '../../db/schema/enterpriseVendorExpiry';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled } from './access';
import { expiryPolicyHistory, scheduleVendorExpiryWarnings } from './vendorExpiryWarningData';
import { onboardingTokenHash } from './vendorOnboardingData';

const path = '/enterprise/vendors/expiry-warning-policy';
const config = { permission: 'org:settings_update' } as const;
const cache = 'private, no-store';
const tags = ['enterprise'];

function policyDto(row: typeof policies.$inferSelect) {
  return VendorExpiryWarningPolicyRevision.parse({
    ...row,
    recordedAt: row.recordedAt.toISOString(),
  });
}

const vendorExpiryWarnings: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: { tags, response: { 200: VendorExpiryWarningPolicy } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const revisions = await expiryPolicyHistory(tx, orgId).limit(100);
        const [latest] = revisions;
        const rows = await tx
          .select()
          .from(warnings)
          .where(eq(warnings.orgId, orgId))
          .orderBy(desc(warnings.scheduledAt), desc(warnings.id))
          .limit(120);
        const [scheduled] = await tx
          .select({ total: count() })
          .from(warnings)
          .where(and(eq(warnings.orgId, orgId), eq(warnings.status, 'queued')));
        return {
          enabled: latest?.enabled ?? true,
          revision: latest?.revision ?? 0,
          inherited: !latest,
          scheduledCount: scheduled?.total ?? 0,
          revisions: revisions.map(policyDto),
          warnings: rows.map((row) => ({
            ...row,
            scheduledAt: row.scheduledAt.toISOString(),
            settledAt: row.settledAt?.toISOString() ?? null,
          })),
        };
      });
      setEtag(reply, result.revision);
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.put(
    path,
    {
      config: { ...config, rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: {
        tags,
        body: SetVendorExpiryWarningPolicy,
        response: {
          200: VendorExpiryWarningPolicyRevision,
          201: VendorExpiryWarningPolicyRevision,
        },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const expected = parseIfMatch(request);
      const { enabled, reason, clientRequestId } = request.body;
      const hash = onboardingTokenHash(JSON.stringify([expected, enabled, reason]));
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${'vendor-expiry-policy:' + orgId}, 0))`,
        );
        const [prior] = await tx
          .select()
          .from(policies)
          .where(and(eq(policies.orgId, orgId), eq(policies.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.recordedByUserId !== userId || prior.requestHash !== hash)
            throw problem('conflict', 'This request already recorded a different expiry policy.');
          return { row: prior, created: false };
        }
        const [latest] = await expiryPolicyHistory(tx, orgId).limit(1);
        assertRevision(latest?.revision ?? 0, expected);
        if ((latest?.enabled ?? true) === enabled)
          throw problem('validation_failed', 'Choose a different expiry warning policy.');
        const [row] = await tx
          .insert(policies)
          .values({
            orgId,
            enabled,
            reason,
            revision: expected + 1,
            clientRequestId,
            requestHash: hash,
            recordedByUserId: userId,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'vendor_expiry_policy',
          row.id,
          'vendor.expiry_policy_set',
          { enabled: latest?.enabled ?? true },
          policyDto(row),
        );
        if (enabled) await scheduleVendorExpiryWarnings(tx, orgId);
        return { row, created: true };
      });
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(policyDto(result.row));
    },
  );
};

export default vendorExpiryWarnings;
