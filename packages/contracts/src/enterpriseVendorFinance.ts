import { z } from 'zod';
import { ApInvoiceSchema } from './jobCost';

const id = z.uuid();
export const LinkVendorInvoice = z.strictObject({
  invoiceId: id,
  reason: z.string().trim().min(5).max(500),
  clientRequestId: id,
});
export const VendorInvoiceReference = z.object({
  id,
  vendorId: id,
  invoiceId: id,
  invoiceRevision: z.number().int().positive(),
  reason: z.string(),
  recordedAt: z.iso.datetime(),
});
export const VendorFinancialHistory = z.object({
  invoices: z.array(
    VendorInvoiceReference.extend({
      invoiceNumber: z.string().nullable(),
      status: ApInvoiceSchema.shape.status,
    }),
  ),
  purchaseOrders: z.array(
    z.object({
      id,
      projectId: id,
      title: z.string(),
      status: z.enum(['draft', 'issued']),
      revision: z.number().int().positive(),
    }),
  ),
});
