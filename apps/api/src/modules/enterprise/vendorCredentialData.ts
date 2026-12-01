import { createHash } from 'node:crypto';
import { VendorCredentialReceipt, VendorCredentialUpload } from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import {
  enterpriseVendorComplianceCredentials as credentials,
  enterpriseVendorComplianceUploads as uploads,
} from '../../db/schema/enterpriseVendorCompliance';
import { problem } from '../../http/problem';
import type { StorageAdapter } from '../../storage';

export type VendorUpload = typeof uploads.$inferSelect;
export type VendorCredential = typeof credentials.$inferSelect;

export function credentialUploadDto(file: VendorUpload) {
  return VendorCredentialUpload.parse({
    id: file.id,
    filename: file.filename,
    contentType: file.contentType,
    bytes: file.bytes,
    sha256: file.sha256Hex,
    scannedAt: file.scannedAt.toISOString(),
  });
}

export function vendorCredentialDto(row: VendorCredential, file: VendorUpload) {
  return VendorCredentialReceipt.parse({
    id: row.id,
    vendorId: row.vendorId,
    documentType: row.documentType,
    revision: row.revision,
    expiresOn: row.expiresOn,
    renewal: row.isRenewal,
    renewalOfId: row.renewalOfId,
    file: credentialUploadDto(file),
    createdAt: row.createdAt.toISOString(),
    status: 'awaiting_review',
  });
}

export function vendorCredentialRows(
  tx: Tx,
  orgId: string,
  vendorId: string,
  credentialId?: string,
) {
  return tx
    .select({ row: credentials, file: uploads })
    .from(credentials)
    .innerJoin(
      uploads,
      and(
        eq(uploads.orgId, credentials.orgId),
        eq(uploads.vendorId, credentials.vendorId),
        eq(uploads.id, credentials.uploadId),
      ),
    )
    .where(
      and(
        eq(credentials.orgId, orgId),
        eq(credentials.vendorId, vendorId),
        credentialId ? eq(credentials.id, credentialId) : undefined,
      ),
    )
    .orderBy(desc(credentials.createdAt), desc(credentials.id));
}

export function vendorCredentialKey({
  orgId,
  vendorId,
  id,
}: Pick<VendorUpload, 'orgId' | 'vendorId' | 'id'>) {
  return 'orgs/' + orgId + '/vendor-credentials/' + vendorId + '/' + id;
}

export async function readVendorCredential(storage: StorageAdapter, file: VendorUpload) {
  const bytes = await storage.get(vendorCredentialKey(file)).catch(() => null);
  if (
    !bytes ||
    bytes.length !== file.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== file.sha256Hex
  )
    throw problem('dependency_unavailable', 'The verified credential file is unavailable.');
  return bytes;
}

export function currentVendorCredentials(tx: Tx, orgId: string, vendorId: string) {
  return tx
    .selectDistinctOn([credentials.documentType], { row: credentials, file: uploads })
    .from(credentials)
    .innerJoin(
      uploads,
      and(
        eq(uploads.orgId, credentials.orgId),
        eq(uploads.vendorId, credentials.vendorId),
        eq(uploads.id, credentials.uploadId),
      ),
    )
    .where(and(eq(credentials.orgId, orgId), eq(credentials.vendorId, vendorId)))
    .orderBy(credentials.documentType, desc(credentials.revision));
}
