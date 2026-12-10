import { createHash, randomUUID } from 'node:crypto';
import {
  EstablishedVendorDirectory,
  RenewVendorCredential,
  RequiredVendorQualificationCredentials,
  StageVendorCredentialUpload,
  SubmitVendorCredential,
  VENDOR_COMPLIANCE_MAX_BYTES,
  VendorCredentialFileType,
  VendorCredentialList,
  VendorCredentialReceipt,
  VendorCredentialUpload,
  VendorCredentialAccess,
} from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { fileTypeFromBuffer } from 'file-type';
import { z } from 'zod';
import {
  enterpriseVendorComplianceCredentials as credentials,
  enterpriseVendorComplianceReviewTasks as reviewTasks,
  enterpriseVendorComplianceUploads as uploads,
} from '../../db/schema/enterpriseVendorCompliance';
import type { Tx } from '../../db/runtime';
import { platformTx, requireUser } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { safeFileName } from '../../storage';
import { audit } from '../enterprise/access';
import { ClamdJobsitePhotoScanner } from '../enterprise/jobsitePhotoScanner';
import { companyPricing } from '../enterprise/salesEstimateSources';
import { archivedVendor } from '../enterprise/vendorArchiveData';
import {
  credentialUploadDto,
  readVendorCredential,
  vendorCredentialDto,
  vendorCredentialKey,
  vendorCredentialRows,
} from '../enterprise/vendorCredentialData';
import {
  claimOnboardingOwner,
  onboardingTokenHash,
  readOnboardingInvitation,
  verifyOnboardingOwner,
  type OnboardingInvite,
} from '../enterprise/vendorOnboardingData';
import { NoopScanner } from '../media/processing';
import { establishedVendorDirectory, readEstablishedVendor } from './establishedVendorAccess';

const root = '/portal/vendor/onboarding/:invitationId/credentials';
const params = z.object({ invitationId: z.uuid() });
const config = { auth: 'user', rateLimit: { max: 20, timeWindow: '1 minute' } } as const;
const cache = 'private, no-store';
const tags = ['portal'];

// Both the vendor ID and the upload ID are always resolved inside the onboarding grant.
function inVendor(table: typeof credentials | typeof uploads, invite: OnboardingInvite) {
  return and(eq(table.orgId, invite.orgId), eq(table.vendorId, invite.id));
}

const vendorOnboardingCredentials: FastifyPluginAsyncZod = async (app) => {
  const endpoint = app.config.jobsitePhotoScanner;
  const scanner =
    endpoint && app.scanner instanceof NoopScanner
      ? new ClamdJobsitePhotoScanner(endpoint)
      : app.scanner;
  async function owner(
    tx: Tx,
    invitationId: string,
    token: string | null,
    userId: string,
    lock = false,
  ) {
    if (token === null) return readEstablishedVendor(tx, invitationId, userId, lock);
    const { row } = await readOnboardingInvitation(
      tx,
      app.config.session.secret,
      invitationId,
      token,
      lock,
    );
    await verifyOnboardingOwner(tx, row, userId);
    return row;
  }
  const operation = 'portal.vendor_onboarding_credentials';

  app.get(
    '/portal/vendor/profiles',
    {
      config,
      schema: { tags, response: { 200: EstablishedVendorDirectory } },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const items = await platformTx(request, operation, (tx) =>
        establishedVendorDirectory(tx, userId),
      );
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    root + '/uploads',
    {
      config,
      bodyLimit: 4 * Math.ceil(VENDOR_COMPLIANCE_MAX_BYTES / 3) + 4096,
      schema: {
        tags,
        params,
        body: StageVendorCredentialUpload,
        response: { 200: VendorCredentialUpload, 201: VendorCredentialUpload },
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const { invitationId } = request.params;
      const { token, contentBase64, clientRequestId } = request.body;
      const bytes = Buffer.from(contentBase64, 'base64');
      if (!bytes.length || bytes.length > VENDOR_COMPLIANCE_MAX_BYTES)
        throw problem('payload_too_large', 'Choose a credential document up to 4 MiB.');
      if (bytes.toString('base64') !== contentBase64)
        throw problem('validation_failed', 'Upload a valid credential file.');
      const filename = safeFileName(request.body.filename);
      const sha256Hex = createHash('sha256').update(bytes).digest('hex');
      async function existing(tx: Tx, invite: OnboardingInvite) {
        const [file] = await tx
          .select()
          .from(uploads)
          .where(and(inVendor(uploads, invite), eq(uploads.clientRequestId, clientRequestId)));
        if (
          file &&
          (file.ownerUserId !== userId ||
            file.sha256Hex !== sha256Hex ||
            file.filename !== filename)
        )
          throw problem('conflict', 'This request already staged a different file.');
        return file;
      }
      const prior = await platformTx(request, operation, async (tx) =>
        existing(tx, await owner(tx, invitationId, token, userId)),
      );
      if (prior) return reply.header('cache-control', cache).send(credentialUploadDto(prior));

      const detected = VendorCredentialFileType.safeParse(
        (await fileTypeFromBuffer(bytes).catch(() => undefined))?.mime,
      );
      if (!detected.success)
        throw problem('unsupported_media_type', 'Choose a PDF, JPEG or PNG credential file.');
      const scanned = await scanner.scan(bytes).catch(() => 'failed' as const);
      if (scanned === 'infected')
        throw problem('media_rejected', 'The credential file was rejected by the scanner.', {
          title: 'Credential file rejected',
        });
      if (scanned !== 'clean')
        throw problem('dependency_unavailable', 'Credential scanning is unavailable. Try again.');

      const saved = await platformTx(
        request,
        operation,
        async (tx) => {
          const invite = await owner(tx, invitationId, token, userId, true);
          const replay = await existing(tx, invite);
          if (replay) return { file: replay, created: false };
          if (await archivedVendor(tx, invite.orgId, invite.id))
            throw problem('forbidden', 'This vendor profile has been archived.');
          await claimOnboardingOwner(tx, invite, userId);
          const identity = { id: randomUUID(), orgId: invite.orgId, vendorId: invite.id };
          const [file] = await tx
            .insert(uploads)
            .values({
              ...identity,
              ownerUserId: userId,
              filename,
              contentType: detected.data,
              bytes: bytes.length,
              sha256Hex,
              scannedAt: new Date(),
              clientRequestId,
            })
            .returning();
          if (!file) throw problem('internal');
          await app.storage.put(vendorCredentialKey(identity), bytes, detected.data);
          return { file, created: true };
        },
        { orgId: null, userId },
      );
      return reply
        .header('cache-control', cache)
        .code(saved.created ? 201 : 200)
        .send(credentialUploadDto(saved.file));
    },
  );

  function registerSubmission(path: string, renewal: boolean) {
    app.post(
      path,
      {
        config,
        schema: {
          tags,
          params,
          body: renewal ? RenewVendorCredential : SubmitVendorCredential,
          response: { 200: VendorCredentialReceipt, 201: VendorCredentialReceipt },
        },
      },
      async (request, reply) => {
        const { userId } = requireUser(request);
        const { token, vendorId, uploadId, documentType, expiresOn, clientRequestId } =
          request.body;
        if (vendorId !== request.params.invitationId) throw problem('not_found');
        const revision = parseIfMatch(request);
        const credentialId = 'credentialId' in request.body ? request.body.credentialId : null;
        const fields = [revision, vendorId, uploadId, documentType, expiresOn];
        if (renewal) fields.push('renewal', credentialId);
        const hash = onboardingTokenHash(JSON.stringify(fields));
        const saved = await platformTx(
          request,
          operation,
          async (tx) => {
            const invite = await owner(tx, vendorId, token, userId, true);
            const scope = inVendor(credentials, invite);
            const [prior] = await tx
              .select()
              .from(credentials)
              .where(and(scope, eq(credentials.clientRequestId, clientRequestId)));
            if (prior && (prior.createdByUserId !== userId || prior.requestHash !== hash))
              throw problem('conflict', 'This request already submitted a different credential.');
            const [file] = await tx
              .select()
              .from(uploads)
              .where(
                and(
                  inVendor(uploads, invite),
                  eq(uploads.id, uploadId),
                  eq(uploads.ownerUserId, userId),
                ),
              );
            if (!file) throw problem('not_found');
            if (prior) return { row: prior, file, created: false };
            if (await archivedVendor(tx, invite.orgId, invite.id))
              throw problem('forbidden', 'This vendor profile has been archived.');
            const [alreadyUsed] = await tx
              .select({ id: credentials.id })
              .from(credentials)
              .where(and(scope, eq(credentials.uploadId, uploadId)));
            if (alreadyUsed)
              throw problem('conflict', 'This scanned upload already has a credential receipt.');
            const [latest] = await tx
              .select({ id: credentials.id, revision: credentials.revision })
              .from(credentials)
              .where(and(scope, eq(credentials.documentType, documentType)))
              .orderBy(desc(credentials.revision))
              .limit(1);
            assertRevision(latest?.revision ?? 0, revision);
            if (renewal) {
              if (latest && credentialId !== latest.id)
                throw problem(
                  'precondition_failed',
                  'Select the current credential revision to renew.',
                );
              if (
                !latest &&
                (credentialId ||
                  !RequiredVendorQualificationCredentials.some((type) => type === documentType))
              )
                throw problem(
                  'validation_failed',
                  'Renew an existing or required credential type.',
                );
            }

            if (documentType !== 'w9' && !expiresOn)
              throw problem(
                'validation_failed',
                'Enter the expiration date for this credential type.',
              );
            const { effectiveOn } = await companyPricing(tx, invite.orgId);
            if (expiresOn && expiresOn < effectiveOn)
              throw problem(
                'validation_failed',
                'Upload a credential with a current expiration date.',
              );
            await readVendorCredential(app.storage, file);
            await tx.execute(sql`select set_config('app.org_id', ${invite.orgId}, true)`);
            const [row] = await tx
              .insert(credentials)
              .values({
                orgId: invite.orgId,
                vendorId,
                uploadId,
                documentType,
                revision: revision + 1,
                expiresOn,
                isRenewal: renewal,
                renewalOfId: credentialId,
                createdByUserId: userId,
                clientRequestId,
                requestHash: hash,
              })
              .returning();
            if (!row) throw problem('internal');
            await tx.insert(reviewTasks).values({
              credentialId: row.id,
              orgId: invite.orgId,
              vendorId,
              assignedToUserId: invite.invitedByUserId,
            });
            await audit(
              tx,
              invite.orgId,
              userId,
              'vendor_onboarding',
              vendorId,
              renewal ? 'vendor.credential_renewed' : 'vendor.credential_submitted',
              null,
              {
                credentialId: row.id,
                documentType,
                revision: row.revision,
                expiresOn,
                renewalOfId: credentialId,
              },
            );
            await enqueue(tx, {
              orgId: invite.orgId,
              task: 'vendor.credential_submitted',
              aggregateType: 'vendor_onboarding',
              aggregateId: vendorId,
              payload: { credentialId: row.id },
              correlationId: request.id,
              jobKey: 'vendor.credential_submitted:' + row.id,
            });
            return { row, file, created: true };
          },
          { orgId: null, userId },
        );
        setEtag(reply, saved.row.revision);
        return reply
          .header('cache-control', cache)
          .code(saved.created ? 201 : 200)
          .send(vendorCredentialDto(saved.row, saved.file));
      },
    );
  }
  registerSubmission(root, false);
  registerSubmission(root + '/renewals', true);

  app.post(
    root + '/history',
    {
      config,
      schema: {
        tags,
        params,
        body: VendorCredentialAccess,
        response: { 200: VendorCredentialList },
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const items = await platformTx(request, operation, async (tx) => {
        const invite = await owner(tx, request.params.invitationId, request.body.token, userId);
        return (await vendorCredentialRows(tx, invite.orgId, invite.id).limit(200)).map(
          ({ row, file }) => vendorCredentialDto(row, file),
        );
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.post(
    root + '/:credentialId/download',
    {
      config,
      schema: {
        tags,
        params: params.extend({ credentialId: z.uuid() }),
        body: VendorCredentialAccess,
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const file = await platformTx(request, operation, async (tx) => {
        const invite = await owner(tx, request.params.invitationId, request.body.token, userId);
        const [saved] = await vendorCredentialRows(
          tx,
          invite.orgId,
          invite.id,
          request.params.credentialId,
        );
        if (!saved) throw problem('not_found');
        return saved.file;
      });
      return reply
        .header('cache-control', cache)
        .header('content-disposition', 'attachment; filename="' + safeFileName(file.filename) + '"')
        .header('x-content-type-options', 'nosniff')
        .type(file.contentType)
        .send(await readVendorCredential(app.storage, file));
    },
  );
};

export default vendorOnboardingCredentials;
