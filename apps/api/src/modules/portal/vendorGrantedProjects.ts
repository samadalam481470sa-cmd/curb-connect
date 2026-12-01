import { VendorGrantedProjectList } from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { vendorProjectAssignments } from '../../db/schema/enterpriseVendorAssignments';
import { platformTx, requireUser } from '../../http/context';
import { grantedProjectDto } from '../enterprise/vendorAssignmentData';
import { readEstablishedVendor } from './establishedVendorAccess';

const vendorGrantedProjects: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/portal/vendor/profiles/:vendorId/projects',
    {
      config: { auth: 'user', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['portal'],
        params: z.object({ vendorId: z.uuid() }),
        response: { 200: VendorGrantedProjectList },
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const { vendorId } = request.params;
      const items = await platformTx(request, 'portal.vendor_granted_project_list', async (tx) => {
        const owner = await readEstablishedVendor(tx, vendorId, userId, false);
        const grants = await tx
          .select()
          .from(vendorProjectAssignments)
          .where(
            and(
              eq(vendorProjectAssignments.orgId, owner.orgId),
              eq(vendorProjectAssignments.vendorId, owner.id),
            ),
          )
          .orderBy(desc(vendorProjectAssignments.assignedAt), desc(vendorProjectAssignments.id))
          .limit(200);
        return grants.map(grantedProjectDto);
      });
      return reply.header('cache-control', 'private, no-store').send({ items });
    },
  );
};

export default vendorGrantedProjects;
