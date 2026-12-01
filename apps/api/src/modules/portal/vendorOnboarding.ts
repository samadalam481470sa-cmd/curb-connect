import { VendorOnboardingAccess, VendorOnboardingPacket } from '@fieldline/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { platformTx } from '../../http/context';
import { readOnboardingInvitation } from '../enterprise/vendorOnboardingData';
import { registerVendorOnboardingProfile } from './vendorOnboardingProfiles';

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
      const packet = await platformTx(request, 'portal.vendor_onboarding', async (tx) => {
        const { row, invitedBy } = await readOnboardingInvitation(
          tx,
          app.config.session.secret,
          request.params.invitationId,
          request.body.token,
        );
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
  registerVendorOnboardingProfile(app);
};

export default vendorOnboarding;
