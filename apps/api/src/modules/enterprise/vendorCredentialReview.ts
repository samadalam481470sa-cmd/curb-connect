import { VendorCredentialList } from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseVendorComplianceReviewTasks as reviewTasks } from '../../db/schema/enterpriseVendorCompliance';
import { enterpriseVendorOnboardingInvites as invites } from '../../db/schema/enterpriseVendorOnboarding';
import { memberships } from '../../db/schema/team';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { notify } from '../../services/notifications';
import { safeFileName } from '../../storage';
import { checkEnabled } from './access';
import { authorizedRfqSender } from './rfqDeliveryWorker';
import {
  readVendorCredential,
  vendorCredentialDto,
  vendorCredentialRows,
} from './vendorCredentialData';

const root = '/enterprise/vendors/onboarding/:vendorId/credentials';
const config = { permission: 'vendor_compliance:review' } as const;
const params = z.object({ vendorId: z.uuid() });
const tags = ['enterprise'];
const cache = 'private, no-store';

async function checkVendor(tx: Tx, orgId: string, vendorId: string) {
  await checkEnabled(tx, orgId);
  const [vendor] = await tx
    .select({ id: invites.id })
    .from(invites)
    .where(and(eq(invites.orgId, orgId), eq(invites.id, vendorId)));
  if (!vendor) throw problem('not_found');
}

const vendorCredentialReview: FastifyPluginAsyncZod = async (app) => {
  app.get(
    root,
    {
      config,
      schema: { tags, params, response: { 200: VendorCredentialList } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { vendorId } = request.params;
      const items = await tenantTx(request, async (tx) => {
        await checkVendor(tx, orgId, vendorId);
        return (await vendorCredentialRows(tx, orgId, vendorId).limit(200)).map(({ row, file }) =>
          vendorCredentialDto(row, file),
        );
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.get(
    root + '/:credentialId/download',
    {
      config,
      schema: { tags, params: params.extend({ credentialId: z.uuid() }) },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const { vendorId, credentialId } = request.params;
      const file = await tenantTx(request, async (tx) => {
        await checkVendor(tx, orgId, vendorId);
        const [entry] = await vendorCredentialRows(tx, orgId, vendorId, credentialId);
        if (!entry) throw problem('not_found');
        return entry.file;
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

export const VendorCredentialEvent = z.object({ credentialId: z.uuid() });

export async function notifyCredentialReview(
  tx: Tx,
  orgId: string,
  eventId: string,
  { credentialId }: z.infer<typeof VendorCredentialEvent>,
) {
  const [recipient] = await tx
    .select({ id: memberships.id, userId: memberships.userId })
    .from(reviewTasks)
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, reviewTasks.assignedToUserId),
        eq(memberships.status, 'active'),
      ),
    )
    .where(and(eq(reviewTasks.orgId, orgId), eq(reviewTasks.credentialId, credentialId)));
  if (!recipient || !(await authorizedRfqSender(tx, orgId, recipient.userId))) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.id,
    title: 'Vendor credential ready for review',
    category: 'system',
    link: '/enterprise/bids',
    dedupeKey: 'vendor.credential_submitted:' + credentialId,
    channels: ['in_app'],
    correlationId: eventId,
  });
}

export default vendorCredentialReview;
