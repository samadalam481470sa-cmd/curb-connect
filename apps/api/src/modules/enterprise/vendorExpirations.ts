import { VendorExpirationsPage, VendorExpirationsQuery } from '@fieldline/contracts';
import { and, asc, desc, eq, gte, isNotNull, lt, lte, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseVendorComplianceCredentials as credentials } from '../../db/schema/enterpriseVendorCompliance';
import { vendorSuspensions as suspensions } from '../../db/schema/enterpriseVendorLifecycle';
import { enterpriseVendorOnboardingInvites as vendors } from '../../db/schema/enterpriseVendorOnboarding';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { checkEnabled } from './access';
import { companyPricing } from './salesEstimateSources';

const cursorSchema = z.tuple([z.iso.date(), z.uuid()]);
const pageSize = 50;

const vendorExpirations: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/enterprise/compliance/expirations',
    {
      config: { permission: 'vendor_compliance:review' },
      schema: {
        tags: ['enterprise'],
        querystring: VendorExpirationsQuery,
        response: { 200: VendorExpirationsPage },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { range, cursor } = request.query;
      const after = cursor ? cursorSchema.safeParse(cursor.split('.')) : undefined;
      if (after && !after.success) throw problem('validation_failed', 'Invalid expiration cursor.');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        const { effectiveOn } = await companyPricing(tx, orgId);
        const latest = tx
          .selectDistinctOn([credentials.vendorId, credentials.documentType], {
            vendorId: credentials.vendorId,
            credentialId: credentials.id,
            documentType: credentials.documentType,
            revision: credentials.revision,
            expiresOn: credentials.expiresOn,
            submittedAt: credentials.createdAt,
          })
          .from(credentials)
          .where(eq(credentials.orgId, orgId))
          .orderBy(
            asc(credentials.vendorId),
            asc(credentials.documentType),
            desc(credentials.revision),
          )
          .as('latest_vendor_credentials');
        const dateRange =
          range === 'expired'
            ? lt(latest.expiresOn, effectiveOn)
            : range === 'all'
              ? undefined
              : and(
                  gte(latest.expiresOn, effectiveOn),
                  lte(latest.expiresOn, sql`(${effectiveOn}::date + ${Number(range)}::integer)`),
                );
        const rows = await tx
          .select({
            vendorId: latest.vendorId,
            legalName: vendors.legalName,
            credentialId: latest.credentialId,
            documentType: latest.documentType,
            revision: latest.revision,
            expiresOn: latest.expiresOn,
            submittedAt: latest.submittedAt,
            suspended: sql<boolean>`${suspensions.id} is not null`,
          })
          .from(latest)
          .innerJoin(vendors, and(eq(vendors.orgId, orgId), eq(vendors.id, latest.vendorId)))
          .leftJoin(
            suspensions,
            and(eq(suspensions.orgId, orgId), eq(suspensions.vendorId, latest.vendorId)),
          )
          .where(
            and(
              isNotNull(latest.expiresOn),
              dateRange,
              after?.success
                ? sql`(${latest.expiresOn}, ${latest.credentialId}) > (${after.data[0]}::date, ${after.data[1]}::uuid)`
                : undefined,
            ),
          )
          .orderBy(asc(latest.expiresOn), asc(latest.credentialId))
          .limit(pageSize + 1);
        const anchor = rows.length > pageSize ? rows[pageSize - 1] : undefined;
        return {
          effectiveOn,
          nextCursor: anchor ? `${anchor.expiresOn}.${anchor.credentialId}` : null,
          items: rows.slice(0, pageSize).map(({ expiresOn, submittedAt, ...row }) => ({
            ...row,
            expiresOn: expiresOn!,
            submittedAt: submittedAt.toISOString(),
          })),
        };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );
};

export default vendorExpirations;
