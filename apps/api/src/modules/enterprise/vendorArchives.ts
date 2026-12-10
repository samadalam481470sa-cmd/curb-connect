import {
  ArchiveVendor,
  VendorArchive,
  VendorArchiveWorkspace,
  type VendorArchiveReviewRecord,
} from '@fieldline/contracts';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { vendorArchives as archives } from '../../db/schema/enterpriseVendorArchive';
import { vendorProjectAssignments as assignments } from '../../db/schema/enterpriseVendorAssignments';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { audit } from './access';
import { lockRfqVendors } from './rfqVendors';
import { archivedVendor } from './vendorArchiveData';
import { checkFinancialVendor, financialReferences } from './vendorFinancialHistory';
import { lockVendorOnboardingRecord, onboardingTokenHash } from './vendorOnboardingData';

const path = '/enterprise/vendors/:vendorId/archive';
const params = z.object({ vendorId: z.uuid() });
const config = { permission: 'org:settings_update' } as const;
const tags = ['enterprise'];
const cache = 'private, no-store';

function receipt(row: typeof archives.$inferSelect) {
  return VendorArchive.parse({ ...row, archivedAt: row.archivedAt.toISOString() });
}
async function reviewWork(tx: Tx, orgId: string, vendorId: string) {
  const funds = await financialReferences(tx, orgId, vendorId);
  const projectGrants = await tx
    .select({
      id: assignments.id,
      name: assignments.projectName,
      revision: assignments.approvedTradeRevision,
    })
    .from(assignments)
    .where(and(eq(assignments.orgId, orgId), eq(assignments.vendorId, vendorId)))
    .orderBy(asc(assignments.id));
  const reviewRecords: z.infer<typeof VendorArchiveReviewRecord>[] = [
    ...projectGrants.map(({ id, name, revision }) => ({
      id,
      label: name,
      revision,
      kind: 'assignment' as const,
      state: 'Existing project grant',
    })),
    ...funds.invoices
      .filter(({ status }) => status !== 'payment_recorded' && status !== 'rejected')
      .map(({ invoiceId, invoiceNumber, status, currentRevision }) => ({
        id: invoiceId,
        label: invoiceNumber ?? invoiceId,
        revision: currentRevision,
        kind: 'ap_invoice' as const,
        state: status,
      })),
    ...funds.purchaseOrders.map(({ id, title, status, revision }) => ({
      id,
      label: title,
      revision,
      kind: 'purchase_order' as const,
      state: status,
    })),
  ];
  return {
    reviewRecords,
    reviewKey: onboardingTokenHash(JSON.stringify([vendorId, reviewRecords])),
  };
}

const vendorArchives: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: VendorArchiveWorkspace } } },
    async (request, reply) => {
      const { orgId, permissions } = requireOrg(request);
      if (!permissions.has('ap:read')) throw problem('forbidden');
      const { vendorId } = request.params;
      const result = await tenantTx(request, async (tx) => {
        await checkFinancialVendor(tx, orgId, vendorId);
        const existing = await archivedVendor(tx, orgId, vendorId);
        if (existing)
          return {
            reviewRecords: existing.reviewedRecords,
            reviewKey: existing.reviewKey,
            archive: receipt(existing),
          };
        return { ...(await reviewWork(tx, orgId, vendorId)), archive: null };
      });
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.post(
    path,
    {
      config: { ...config, rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: {
        tags,
        params,
        body: ArchiveVendor,
        response: { 200: VendorArchive, 201: VendorArchive },
      },
    },
    async (request, reply) => {
      const { orgId, userId, permissions } = requireOrg(request);
      if (!permissions.has('ap:read')) throw problem('forbidden');
      const { vendorId } = request.params;
      if (request.body.vendorId !== vendorId) throw problem('not_found');
      const { reason, reviewKey, reviewedOpenWork, clientRequestId } = request.body;
      const requestHash = onboardingTokenHash(
        JSON.stringify([vendorId, reviewKey, reviewedOpenWork, reason]),
      );
      const result = await tenantTx(request, async (tx) => {
        await checkFinancialVendor(tx, orgId, vendorId);
        await lockVendorOnboardingRecord(tx, vendorId);
        await lockRfqVendors(tx, orgId);
        const [prior] = await tx
          .select()
          .from(archives)
          .where(and(eq(archives.orgId, orgId), eq(archives.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.archivedByUserId !== userId || prior.requestHash !== requestHash)
            throw problem('conflict', 'This request already recorded a different archive.');
          return { row: prior, created: false };
        }
        if (await archivedVendor(tx, orgId, vendorId))
          throw problem('conflict', 'This vendor is already archived.');
        const current = await reviewWork(tx, orgId, vendorId);
        if (current.reviewKey !== reviewKey)
          throw problem(
            'precondition_failed',
            'The vendor’s obligations changed. Review the current records first.',
          );
        if (current.reviewRecords.length && !reviewedOpenWork)
          throw problem(
            'validation_failed',
            'Review the current projects and financial obligations before archiving.',
          );
        const [row] = await tx
          .insert(archives)
          .values({
            orgId,
            vendorId,
            reason,
            reviewKey,
            reviewedRecords: current.reviewRecords,
            archivedByUserId: userId,
            clientRequestId,
            requestHash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(tx, orgId, userId, 'vendor_archive', row.id, 'vendor.archived', null, {
          vendorId,
          reviewedRecords: current.reviewRecords.length,
        });
        return { row, created: true };
      });
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(receipt(result.row));
    },
  );
};
export default vendorArchives;
