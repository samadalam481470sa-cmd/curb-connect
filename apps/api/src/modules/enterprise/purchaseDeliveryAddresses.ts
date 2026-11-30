import { createHash } from 'node:crypto';
import {
  EnterprisePurchaseDeliveryAddress,
  EnterprisePurchaseDeliveryAddresses,
  SavePurchaseDeliveryAddress,
} from '@fieldline/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterprisePurchaseDeliveryAddresses as addresses } from '../../db/schema/enterprisePurchasing';
import type { Tx } from '../../db/runtime';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import { checkEnabled, checkProject } from './access';

type Scope = { orgId: string; projectId: string };

const path = '/enterprise/projects/:projectId/purchase-delivery-addresses';
const params = z.object({ projectId: z.uuid() });
const config = {
  permission: 'org:settings_update',
  rateLimit: { max: 25, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];

function addressScope(scope: Scope) {
  return and(eq(addresses.orgId, scope.orgId), eq(addresses.projectId, scope.projectId));
}

function dto(
  row: typeof addresses.$inferSelect,
): z.infer<typeof EnterprisePurchaseDeliveryAddress> {
  return {
    id: row.id,
    label: row.label,
    address: row.address,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function resolvePurchaseDeliveryAddress(
  tx: Tx,
  scope: Scope,
  input: { deliveryAddress?: string; deliveryAddressId?: string },
  previous?: { deliveryAddress: string; deliveryAddressId: string | null },
) {
  if (!input.deliveryAddressId) {
    if (!input.deliveryAddress) throw problem('validation_failed', 'Enter a delivery address.');
    return {
      deliveryAddress: input.deliveryAddress,
      deliveryAddressId:
        previous?.deliveryAddress === input.deliveryAddress ? previous.deliveryAddressId : null,
    };
  }
  const [row] = await tx
    .select()
    .from(addresses)
    .where(and(addressScope(scope), eq(addresses.id, input.deliveryAddressId)));
  if (!row) throw problem('not_found', 'Choose a saved delivery address from this project.');
  return { deliveryAddress: row.address, deliveryAddressId: row.id };
}

const purchaseDeliveryAddresses: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: { tags, params, response: { 200: EnterprisePurchaseDeliveryAddresses } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        const rows = await tx
          .select()
          .from(addresses)
          .where(addressScope(scope))
          .orderBy(asc(addresses.label), desc(addresses.createdAt));
        return { items: rows.map(dto) };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );

  app.post(
    path,
    {
      config,
      schema: {
        tags,
        params,
        body: SavePurchaseDeliveryAddress,
        response: {
          200: EnterprisePurchaseDeliveryAddress,
          201: EnterprisePurchaseDeliveryAddress,
        },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { label, address, clientRequestId } = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([label, address]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const [prior] = await tx
          .select()
          .from(addresses)
          .where(and(addressScope(scope), eq(addresses.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.requestHash !== hash || prior.createdByUserId !== userId)
            throw problem('conflict', 'This request already saved a different delivery address.');
          return { row: dto(prior), created: false };
        }
        const [saved] = await tx
          .insert(addresses)
          .values({
            ...scope,
            label,
            address,
            clientRequestId,
            requestHash: hash,
            createdByUserId: userId,
          })
          .returning();
        if (!saved) throw problem('internal');
        const row = dto(saved);
        await auditRequest(request, tx, {
          orgId,
          resourceType: 'purchase_delivery_address',
          resourceId: saved.id,
          action: 'purchasing.delivery_address_saved',
          after: { label, projectId: scope.projectId },
        });
        return { row, created: true };
      });
      return reply
        .header('cache-control', 'private, no-store')
        .code(result.created ? 201 : 200)
        .send(result.row);
    },
  );
};

export default purchaseDeliveryAddresses;
