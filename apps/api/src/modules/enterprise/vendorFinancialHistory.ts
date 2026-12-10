import {
  LinkVendorInvoice,
  VendorFinancialHistory,
  VendorInvoiceReference,
} from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterprisePurchaseOrders as orders } from '../../db/schema/enterprisePurchasing';
import { enterpriseRfqInvitations as invitations } from '../../db/schema/enterpriseRfqInvitations';
import { enterpriseRfqReviewSources as sources } from '../../db/schema/enterpriseRfqReviewSources';
import { vendorInvoiceReferences as references } from '../../db/schema/enterpriseVendorFinance';
import { enterpriseVendorOnboardingInvites as vendors } from '../../db/schema/enterpriseVendorOnboarding';
import { apInvoices } from '../../db/schema/jobCost';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled } from './access';
import { lockVendorOnboardingRecord, onboardingTokenHash } from './vendorOnboardingData';

const path = '/enterprise/vendors/:vendorId/financial-history';
const params = z.object({ vendorId: z.uuid() });
const tags = ['enterprise'];
const cache = 'private, no-store';

export async function checkFinancialVendor(tx: Tx, orgId: string, vendorId: string) {
  await checkEnabled(tx, orgId);
  const [row] = await tx
    .select({ id: vendors.id })
    .from(vendors)
    .where(and(eq(vendors.orgId, orgId), eq(vendors.id, vendorId)));
  if (!row) throw problem('not_found');
}
function receipt(row: typeof references.$inferSelect) {
  return VendorInvoiceReference.parse({ ...row, recordedAt: row.recordedAt.toISOString() });
}

export async function financialReferences(tx: Tx, orgId: string, vendorId: string, limit?: number) {
  const invoiceQuery = tx
    .select({
      reference: references,
      invoiceNumber: apInvoices.invoiceNumber,
      status: apInvoices.status,
      currentRevision: apInvoices.revision,
    })
    .from(references)
    .innerJoin(
      apInvoices,
      and(eq(apInvoices.orgId, references.orgId), eq(apInvoices.id, references.invoiceId)),
    )
    .where(and(eq(references.orgId, orgId), eq(references.vendorId, vendorId)))
    .orderBy(desc(references.recordedAt), desc(references.id));
  const invoices = await (limit === undefined ? invoiceQuery : invoiceQuery.limit(limit));
  const orderQuery = tx
    .select({
      id: orders.id,
      projectId: orders.projectId,
      title: orders.title,
      status: orders.status,
      revision: orders.revision,
    })
    .from(orders)
    .innerJoin(
      sources,
      and(
        eq(sources.orgId, orders.orgId),
        eq(sources.projectId, orders.projectId),
        eq(sources.packageId, orders.bidPackageId),
        eq(sources.quoteId, orders.quoteId),
      ),
    )
    .innerJoin(
      invitations,
      and(
        eq(invitations.orgId, sources.orgId),
        eq(invitations.projectId, sources.projectId),
        eq(invitations.packageId, sources.packageId),
        eq(invitations.id, sources.invitationId),
      ),
    )
    .where(and(eq(orders.orgId, orgId), eq(invitations.vendorId, vendorId)))
    .orderBy(desc(orders.createdAt), desc(orders.id));
  const purchaseOrders = await (limit === undefined ? orderQuery : orderQuery.limit(limit));
  return {
    invoices: invoices.map(({ reference, ...invoice }) => ({
      ...receipt(reference),
      ...invoice,
    })),
    purchaseOrders,
  };
}

const vendorFinancialHistory: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config: { permission: 'ap:read' },
      schema: { tags, params, response: { 200: VendorFinancialHistory } },
    },
    async (request, reply) => {
      const { orgId, permissions } = requireOrg(request);
      if (!permissions.has('org:settings_update')) throw problem('forbidden');
      const { vendorId } = request.params;
      const result = await tenantTx(request, async (tx) => {
        await checkFinancialVendor(tx, orgId, vendorId);
        return financialReferences(tx, orgId, vendorId, 100);
      });
      return reply.header('cache-control', cache).send(result);
    },
  );

  app.post(
    path + '/invoices',
    {
      config: { permission: 'ap:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags,
        params,
        body: LinkVendorInvoice,
        response: { 200: VendorInvoiceReference, 201: VendorInvoiceReference },
      },
    },
    async (request, reply) => {
      const { orgId, userId, permissions } = requireOrg(request);
      if (!permissions.has('org:settings_update')) throw problem('forbidden');
      const { vendorId } = request.params;
      const { invoiceId, reason, clientRequestId } = request.body;
      const expected = parseIfMatch(request);
      const hash = onboardingTokenHash(JSON.stringify([invoiceId, expected, reason]));
      const result = await tenantTx(request, async (tx) => {
        await checkFinancialVendor(tx, orgId, vendorId);
        await lockVendorOnboardingRecord(tx, vendorId);
        const [invoice] = await tx
          .select({ revision: apInvoices.revision })
          .from(apInvoices)
          .where(and(eq(apInvoices.orgId, orgId), eq(apInvoices.id, invoiceId)))
          .for('update');
        if (!invoice) throw problem('not_found');
        const [prior] = await tx
          .select()
          .from(references)
          .where(
            and(
              eq(references.orgId, orgId),
              eq(references.vendorId, vendorId),
              eq(references.clientRequestId, clientRequestId),
            ),
          );
        if (prior) {
          if (prior.recordedByUserId !== userId || prior.requestHash !== hash)
            throw problem(
              'conflict',
              'This request already recorded a different invoice reference.',
            );
          return { row: prior, created: false };
        }
        assertRevision(invoice.revision, expected);
        const [linked] = await tx
          .select({ id: references.id })
          .from(references)
          .where(and(eq(references.orgId, orgId), eq(references.invoiceId, invoiceId)));
        if (linked) throw problem('conflict', 'This invoice already has a vendor reference.');
        const [row] = await tx
          .insert(references)
          .values({
            orgId,
            vendorId,
            invoiceId,
            invoiceRevision: expected,
            reason,
            recordedByUserId: userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await audit(
          tx,
          orgId,
          userId,
          'vendor_invoice_reference',
          row.id,
          'vendor.invoice_reference_recorded',
          null,
          { vendorId, invoiceId, invoiceRevision: expected },
        );
        return { row, created: true };
      });
      setEtag(reply, result.row.invoiceRevision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(receipt(result.row));
    },
  );
};

export default vendorFinancialHistory;
