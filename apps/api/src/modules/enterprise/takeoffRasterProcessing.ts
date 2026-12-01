import { renderCadPlanSheet, renderRasterPlanSheet, sha256Hex } from '@fieldline/pdf';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseProjects, enterpriseSettings } from '../../db/schema/enterprise';
import {
  enterpriseDocumentSets as documentSets,
  enterpriseDocumentVersions as documents,
} from '../../db/schema/enterpriseDocuments';
import { enterpriseTakeoffRasterSources as sources } from '../../db/schema/enterpriseTakeoffRaster';
import type { StorageAdapter } from '../../storage';
import { readTakeoffCad, TakeoffCadError, takeoffCadPage } from '../../services/takeoff-cad';
import type { MalwareScanner } from '../media/processing';
import { readVerifiedEnterpriseDocument } from './documentStorage';
import { audit } from './access';

export const TakeoffRasterEvent = z.object({
  projectId: z.uuid(),
  sourceId: z.uuid(),
  queuedRevision: z.number().int().positive(),
});
type Event = z.infer<typeof TakeoffRasterEvent>;
type Source = typeof sources.$inferSelect;
type ErrorCode = NonNullable<Source['errorCode']>;
type WithScope = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
type Adapters = { storage: StorageAdapter; scanner: MalwareScanner | null; lastAttempt: boolean };

export async function processTakeoffImageSource(
  inScope: WithScope,
  orgId: string,
  event: Event,
  adapters: Adapters,
) {
  const target = and(
    eq(sources.orgId, orgId),
    eq(sources.projectId, event.projectId),
    eq(sources.id, event.sourceId),
  );
  const claimedVersion = event.queuedRevision + 1;
  const row = await inScope(async (tx) => {
    const [current] = await tx.select().from(sources).where(target).for('update');
    if (!current) return null;
    if (current.state === 'processing' && current.revision === claimedVersion) return current;
    if (current.state !== 'queued' || current.revision !== event.queuedRevision) return null;
    const [processing] = await tx
      .update(sources)
      .set({ state: 'processing', revision: claimedVersion })
      .where(target)
      .returning();
    return processing ?? null;
  });
  if (!row) return;
  const isCad = row.mediaType === 'application/dxf' || row.mediaType === 'image/vnd.dwg';
  const resource = isCad ? 'takeoff_cad_source' : 'takeoff_image_source';
  const action = isCad ? 'takeoff.cad_source_' : 'takeoff.image_source_';
  const processing = and(
    target,
    eq(sources.state, 'processing'),
    eq(sources.revision, claimedVersion),
  );
  async function fail(state: 'rejected' | 'failed', errorCode: ErrorCode) {
    await inScope(async (tx) => {
      const [saved] = await tx
        .update(sources)
        .set({ state, errorCode, revision: claimedVersion + 1 })
        .where(processing)
        .returning({ id: sources.id });
      if (saved)
        await audit(tx, orgId, row!.createdByUserId, resource, row!.id, action + state, null, {
          errorCode,
          revision: claimedVersion + 1,
        });
    });
  }
  const available = async (tx: Tx) => {
    const [allowed] = await tx
      .select({ id: enterpriseProjects.id })
      .from(enterpriseProjects)
      .innerJoin(
        enterpriseSettings,
        and(
          eq(enterpriseSettings.orgId, enterpriseProjects.orgId),
          eq(enterpriseSettings.enabled, true),
        ),
      )
      .where(and(eq(enterpriseProjects.orgId, orgId), eq(enterpriseProjects.id, event.projectId)));
    return Boolean(allowed);
  };
  if (!(await inScope(available))) return fail('failed', 'project_unavailable');
  if (!adapters.scanner) return fail('failed', 'scanner_unavailable');
  let bytes: Buffer;
  try {
    bytes = await readVerifiedEnterpriseDocument(adapters.storage, orgId, row);
  } catch (error) {
    if (!adapters.lastAttempt) throw error;
    return fail('failed', 'storage_unavailable');
  }
  const scan = await adapters.scanner.scan(bytes).catch(() => 'failed' as const);
  if (scan === 'infected') return fail('rejected', 'infected');
  if (scan !== 'clean') return fail('failed', 'scanner_unavailable');
  let derivative: { bytes: Buffer; width: number; height: number; units: string | null };
  try {
    if (row.mediaType === 'application/dxf' || row.mediaType === 'image/vnd.dwg') {
      const plan = await readTakeoffCad(bytes, row.mediaType);
      const page = takeoffCadPage(plan.strokes);
      const pdf = await renderCadPlanSheet({ ...page, title: row.title, createdAt: row.createdAt });
      derivative = { bytes: pdf, width: page.width, height: page.height, units: plan.units };
    } else {
      const image = await sharp(bytes, { failOn: 'warning', limitInputPixels: 36_000_000 })
        .autoOrient()
        .flatten({ background: '#ffffff' })
        .png()
        .toBuffer({ resolveWithObject: true });
      const { width, height } = image.info;
      if (Math.max(width, height) > 12_000) return fail('rejected', 'invalid_image');
      const result = await renderRasterPlanSheet({
        image: image.data,
        width,
        height,
        title: row.title,
        createdAt: row.createdAt,
      });
      derivative = { bytes: result, width, height, units: null };
    }
    if (derivative.bytes.length > 32 * 1024 * 1024)
      return fail('rejected', isCad ? 'cad_too_complex' : 'invalid_image');
  } catch (error) {
    return fail(
      'rejected',
      error instanceof TakeoffCadError ? error.code : isCad ? 'invalid_cad' : 'invalid_image',
    );
  }
  const dimensions = isCad
    ? {
        cadWidthPoints: derivative.width,
        cadHeightPoints: derivative.height,
        cadUnits: derivative.units,
      }
    : { widthPixels: derivative.width, heightPixels: derivative.height };
  const storageKey = `orgs/${orgId}/enterprise/documents/${row.id}`;
  try {
    await adapters.storage.put(storageKey, derivative.bytes, 'application/pdf');
  } catch (error) {
    if (!adapters.lastAttempt) throw error;
    return fail('failed', 'storage_unavailable');
  }
  await inScope(async (tx) => {
    const ready = await available(tx);
    const [current] = await tx.select().from(sources).where(processing).for('update');
    if (!current) return;
    if (!ready) {
      await tx
        .update(sources)
        .set({ state: 'failed', errorCode: 'project_unavailable', revision: claimedVersion + 1 })
        .where(processing);
      await audit(tx, orgId, row.createdByUserId, resource, row.id, action + 'failed', null, {
        errorCode: 'project_unavailable',
      });
      return;
    }
    const first = { orgId, projectId: row.projectId, id: row.id };
    await tx.insert(documentSets).values({
      ...first,
      title: row.title,
      category: 'plans',
      createdByUserId: row.createdByUserId,
    });
    const checksum = sha256Hex(derivative.bytes);
    await tx.insert(documents).values({
      ...first,
      documentSetId: row.id,
      storageKey,
      byteSize: derivative.bytes.length,
      sha256Hex: checksum,
      filename: row.filename.replace(/\.[A-Za-z]+$/, '') + '.pdf',
      scanStatus: 'clean',
      version: 1,
      revisionNote: isCad
        ? 'Converted from the scanned CAD plan.'
        : 'Converted from the scanned plan image.',
      uploadedByUserId: row.createdByUserId,
    });
    await tx
      .update(sources)
      .set({
        state: 'ready',
        revision: claimedVersion + 1,
        documentVersionId: row.id,
        ...dimensions,
      })
      .where(processing);
    await audit(tx, orgId, row.createdByUserId, resource, row.id, action + 'ready', null, {
      documentVersionId: row.id,
      sourceSha256: row.sha256Hex,
      documentSha256: checksum,
      ...dimensions,
    });
  });
}
