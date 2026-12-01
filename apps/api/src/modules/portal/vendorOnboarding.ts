import { VendorOnboardingAccess, VendorOnboardingPacket } from '@fieldline/contracts';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseVendorOnboardingInvites as invites } from '../../db/schema/enterpriseVendorOnboarding';
import { platformTx } from '../../http/context';
import { problem } from '../../http/problem';
import {
  activeOnboardingOrganization,
  onboardingToken,
  onboardingTokenHash,
} from '../enterprise/vendorOnboardingData';

const vendorOnboarding: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/portal/vendor/onboarding/:invitationId',
    {
      config: { auth: 'none', rateLimit: { max: 25, timeWindow: '1 minute' } },
      schema: {
        tags: ['portal'],
        params: z.object({ invitationId: z.uuid() }),
        body: VendorOnboardingAccess,
        response: { 200: VendorOnboardingPacket },
      },
    },
    async (request, reply) => {
      const hash = onboardingTokenHash(request.body.token);
      const packet = await platformTx(request, 'portal.vendor_onboarding', async (tx) => {
        const [row] = await tx
          .select()
          .from(invites)
          .where(
            and(
              eq(invites.id, request.params.invitationId),
              eq(invites.tokenHash, hash),
              gt(invites.expiresAt, new Date()),
            ),
          );
        if (!row || onboardingTokenHash(onboardingToken(app.config.session.secret, row)) !== hash)
          throw problem('not_found');
        const invitedBy = await activeOnboardingOrganization(tx, row.orgId);
        if (!invitedBy) throw problem('not_found');
        return {
          legalName: row.legalName,
          invitedBy,
          trades: row.trades,
          expiresAt: row.expiresAt.toISOString(),
        };
      });
      return reply.header('cache-control', 'private, no-store').send(packet);
    },
  );
};

export default vendorOnboarding;
