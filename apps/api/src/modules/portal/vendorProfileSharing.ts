import {
  SetVendorProfileSharing,
  SharedPartnerVendorProfiles,
  VendorProfileSharingReceipt,
  VendorProfileSharingWorkspace,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray, isNotNull, lte, sql, type SQLWrapper } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { users } from '../../db/schema/auth';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  enterpriseVendorOnboardingInvites as invites,
  enterpriseVendorOnboardingProfileRevisions as profiles,
} from '../../db/schema/enterpriseVendorOnboarding';
import { vendorProfileSharingRevisions as grants } from '../../db/schema/enterpriseVendorSharing';
import { companyConnections } from '../../db/schema/network';
import { organizations } from '../../db/schema/orgs';
import { memberships } from '../../db/schema/team';
import { platformTx, requireOrg, requireUser } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { audit, checkEnabled } from '../enterprise/access';
import { archivedVendor, noVendorArchive } from '../enterprise/vendorArchiveData';
import { onboardingTokenHash } from '../enterprise/vendorOnboardingData';
import { readEstablishedVendor } from './establishedVendorAccess';

const path = '/portal/vendor/profiles/:vendorId/sharing';
const params = z.object({ vendorId: z.uuid() });
const tags = ['portal'];
const config = { auth: 'user', rateLimit: { max: 30, timeWindow: '1 minute' } } as const;
const cache = 'private, no-store';
const source = alias(companyConnections, 'sharing_source_connection');
const mirror = alias(companyConnections, 'sharing_partner_connection');
const ownerOrg = alias(organizations, 'sharing_owner_org');
const buyerOrg = alias(organizations, 'sharing_buyer_org');
const partnerOrg = alias(organizations, 'sharing_partner_org');

function bilateralDirectory() {
  return and(
    eq(source.status, 'active'),
    eq(mirror.status, 'active'),
    sql`'directory' = any(${source.scopes})`,
    sql`'directory' = any(${mirror.scopes})`,
  );
}
function matchingMirror() {
  return and(
    eq(source.pairKey, mirror.pairKey),
    eq(source.orgId, mirror.partnerOrgId),
    eq(source.partnerOrgId, mirror.orgId),
  );
}
function ownerRole(userId: string | SQLWrapper) {
  return and(
    eq(memberships.userId, userId),
    eq(memberships.role, 'owner'),
    eq(memberships.status, 'active'),
  );
}
function connections(tx: Tx, userId: string, connectionId?: string) {
  return tx
    .select({
      connectionId: source.id,
      ownerOrgId: source.orgId,
      partnerOrgId: source.partnerOrgId,
      pairKey: source.pairKey,
      connectionRevision: source.revision,
      partnerRevision: mirror.revision,
      companyName: ownerOrg.displayName,
      partnerName: partnerOrg.displayName,
    })
    .from(source)
    .innerJoin(mirror, matchingMirror())
    .innerJoin(memberships, and(eq(memberships.orgId, source.orgId), ownerRole(userId)))
    .innerJoin(ownerOrg, and(eq(ownerOrg.id, source.orgId), eq(ownerOrg.status, 'active')))
    .innerJoin(
      partnerOrg,
      and(eq(partnerOrg.id, source.partnerOrgId), eq(partnerOrg.status, 'active')),
    )
    .where(and(bilateralDirectory(), connectionId ? eq(source.id, connectionId) : undefined));
}
function history(tx: Tx, orgId: string, vendorId: string, connectionId?: string) {
  return tx
    .selectDistinctOn([grants.connectionId])
    .from(grants)
    .where(
      and(
        eq(grants.orgId, orgId),
        eq(grants.vendorId, vendorId),
        connectionId ? eq(grants.connectionId, connectionId) : undefined,
      ),
    )
    .orderBy(asc(grants.connectionId), desc(grants.revision));
}
function receipt(
  row: Pick<typeof grants.$inferSelect, 'id' | 'revision' | 'fields' | 'reason' | 'recordedAt'>,
) {
  return VendorProfileSharingReceipt.parse({ ...row, recordedAt: row.recordedAt.toISOString() });
}

const vendorProfileSharing: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    { config, schema: { tags, params, response: { 200: VendorProfileSharingWorkspace } } },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const { vendorId } = request.params;
      const items = await platformTx(request, 'portal.vendor_profile_sharing_read', async (tx) => {
        const { orgId } = await readEstablishedVendor(tx, vendorId, userId, false);
        const archived = Boolean(await archivedVendor(tx, orgId, vendorId));
        const supported = await connections(tx, userId)
          .orderBy(asc(partnerOrg.displayName), asc(source.id))
          .limit(100);
        if (!supported.length) return [];
        const ranked = tx
          .select({
            id: grants.id,
            revision: grants.revision,
            fields: grants.fields,
            reason: grants.reason,
            recordedAt: grants.recordedAt,
            connectionId: grants.connectionId,
            connectionRevision: grants.connectionRevision,
            partnerRevision: grants.partnerRevision,
            rank: sql<number>`row_number() over (partition by ${grants.connectionId} order by ${grants.revision} desc)::int`.as(
              'sharing_rank',
            ),
          })
          .from(grants)
          .where(
            and(
              eq(grants.orgId, orgId),
              eq(grants.vendorId, vendorId),
              inArray(
                grants.connectionId,
                supported.map(({ connectionId }) => connectionId),
              ),
            ),
          )
          .as('ranked_sharing_history');
        const recent = await tx
          .select()
          .from(ranked)
          .where(lte(ranked.rank, 15))
          .orderBy(asc(ranked.connectionId), desc(ranked.revision));
        const historyByConnection = new Map<string, typeof recent>();
        for (const row of recent) {
          const records = historyByConnection.get(row.connectionId);
          if (records) records.push(row);
          else historyByConnection.set(row.connectionId, [row]);
        }
        return supported.map(
          ({ connectionId, companyName, partnerName, connectionRevision, partnerRevision }) => {
            const records = historyByConnection.get(connectionId) ?? [];
            const [row] = records;
            const effective =
              row?.connectionRevision === connectionRevision &&
              row.partnerRevision === partnerRevision;
            return {
              connectionId,
              companyName,
              partnerName,
              effectiveFields: effective && !archived ? row.fields : [],
              receipt: row ? receipt(row) : null,
              history: records.map(receipt),
            };
          },
        );
      });
      return reply.header('cache-control', cache).send({ items });
    },
  );

  app.put(
    path + '/:connectionId',
    {
      config,
      schema: {
        tags,
        params: params.extend({ connectionId: z.uuid() }),
        body: SetVendorProfileSharing,
        response: { 200: VendorProfileSharingReceipt, 201: VendorProfileSharingReceipt },
      },
    },
    async (request, reply) => {
      const { userId } = requireUser(request);
      const { vendorId, connectionId } = request.params;
      const expected = parseIfMatch(request);
      const { reason, clientRequestId } = request.body;
      const fields = request.body.fields.toSorted();
      const hash = onboardingTokenHash(JSON.stringify([connectionId, expected, fields, reason]));
      const result = await platformTx(
        request,
        'portal.vendor_profile_sharing_write',
        async (tx) => {
          const { orgId } = await readEstablishedVendor(tx, vendorId, userId, true);
          const [prior] = await tx
            .select()
            .from(grants)
            .where(
              and(
                eq(grants.orgId, orgId),
                eq(grants.vendorId, vendorId),
                eq(grants.clientRequestId, clientRequestId),
              ),
            );
          if (prior) {
            if (prior.recordedByUserId !== userId || prior.requestHash !== hash)
              throw problem('conflict', 'This request already saved a different sharing decision.');
            return { row: prior, created: false };
          }
          const [current] = await history(tx, orgId, vendorId, connectionId).limit(1);
          assertRevision(current?.revision ?? 0, expected);
          if (fields.length && (await archivedVendor(tx, orgId, vendorId)))
            throw problem('conflict', 'This vendor profile has been archived.');
          const [active] = await connections(tx, userId, connectionId);
          if (!active && (fields.length || !current?.fields.length)) throw problem('not_found');
          // Allow the owner of the vendor profile to revoke an older receipt after a connection ends.
          const connection = active ?? current!;
          const [profile] = await tx
            .select({ id: profiles.id })
            .from(profiles)
            .where(
              and(
                eq(profiles.orgId, orgId),
                eq(profiles.vendorId, vendorId),
                eq(profiles.submittedByUserId, userId),
              ),
            )
            .orderBy(desc(profiles.revision))
            .limit(1);
          if (!profile) throw problem('not_found');
          if (
            (!current && !fields.length) ||
            (current?.profileId === profile.id &&
              current.connectionRevision === connection.connectionRevision &&
              current.partnerRevision === connection.partnerRevision &&
              JSON.stringify(current.fields) === JSON.stringify(fields))
          )
            throw problem('validation_failed', 'Choose a different set of fields.');
          const [row] = await tx
            .insert(grants)
            .values({
              orgId,
              vendorId,
              connectionId,
              profileId: profile.id,
              ownerOrgId: connection.ownerOrgId,
              partnerOrgId: connection.partnerOrgId,
              pairKey: connection.pairKey,
              connectionRevision: connection.connectionRevision,
              partnerRevision: connection.partnerRevision,
              revision: expected + 1,
              fields,
              reason,
              clientRequestId,
              requestHash: hash,
              recordedByUserId: userId,
            })
            .returning();
          if (!row) throw problem('internal');
          await audit(
            tx,
            orgId,
            userId,
            'vendor_profile_sharing',
            row.id,
            'vendor.profile_sharing_set',
            current ? { fields: current.fields } : null,
            { partnerOrgId: row.partnerOrgId, profileId: row.profileId, fields },
          );
          return { row, created: true };
        },
      );
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', cache)
        .code(result.created ? 201 : 200)
        .send(receipt(result.row));
    },
  );

  app.get(
    '/enterprise/vendors/partner-profiles',
    {
      config: { permission: 'vendor_compliance:review' },
      schema: { tags: ['enterprise'], response: { 200: SharedPartnerVendorProfiles } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const items = await platformTx(
        request,
        'enterprise.vendor_partner_profiles_read',
        async (tx) => {
          await checkEnabled(tx, orgId);
          const current = tx
            .selectDistinctOn([grants.orgId, grants.vendorId, grants.connectionId])
            .from(grants)
            .where(eq(grants.partnerOrgId, orgId))
            .orderBy(
              asc(grants.orgId),
              asc(grants.vendorId),
              asc(grants.connectionId),
              desc(grants.revision),
            )
            .as('current_sharing');
          const visible = await tx
            .select({
              id: current.id,
              fields: current.fields,
              legalName: profiles.legalName,
              trades: profiles.trades,
              regions: profiles.regions,
              recordedAt: current.recordedAt,
            })
            .from(current)
            .innerJoin(
              source,
              and(
                eq(source.id, current.connectionId),
                eq(source.orgId, current.ownerOrgId),
                eq(source.partnerOrgId, orgId),
                eq(source.pairKey, current.pairKey),
                eq(source.revision, current.connectionRevision),
              ),
            )
            .innerJoin(mirror, and(matchingMirror(), eq(mirror.revision, current.partnerRevision)))
            .innerJoin(ownerOrg, and(eq(ownerOrg.id, source.orgId), eq(ownerOrg.status, 'active')))
            .innerJoin(
              memberships,
              and(eq(memberships.orgId, source.orgId), ownerRole(current.recordedByUserId)),
            )
            .innerJoin(
              invites,
              and(
                eq(invites.id, current.vendorId),
                eq(invites.orgId, current.orgId),
                eq(invites.claimedByUserId, current.recordedByUserId),
              ),
            )
            .innerJoin(buyerOrg, and(eq(buyerOrg.id, current.orgId), eq(buyerOrg.status, 'active')))
            .innerJoin(
              enterpriseSettings,
              and(
                eq(enterpriseSettings.orgId, current.orgId),
                eq(enterpriseSettings.enabled, true),
              ),
            )
            .innerJoin(
              users,
              and(
                eq(users.id, current.recordedByUserId),
                eq(users.status, 'active'),
                isNotNull(users.emailVerifiedAt),
                sql`lower(${users.email}) = ${invites.contactEmail}`,
              ),
            )
            .innerJoin(
              profiles,
              and(
                eq(profiles.id, current.profileId),
                eq(profiles.orgId, current.orgId),
                eq(profiles.vendorId, current.vendorId),
                eq(profiles.submittedByUserId, current.recordedByUserId),
              ),
            )
            .where(
              and(
                bilateralDirectory(),
                sql`cardinality(${current.fields}) > 0`,
                noVendorArchive(tx, current.orgId, current.vendorId),
              ),
            )
            .orderBy(desc(current.recordedAt), desc(current.id))
            .limit(100);
          return visible.map(({ id, fields, legalName, trades, regions, recordedAt }) => ({
            id,
            sharedAt: recordedAt.toISOString(),
            ...(fields.includes('legal_name') && { legalName }),
            ...(fields.includes('trades') && { trades: trades.map(({ name }) => name) }),
            ...(fields.includes('service_regions') && {
              serviceRegions: regions.map(({ name }) => name),
            }),
          }));
        },
        { orgId, userId: null },
      );
      return reply.header('cache-control', cache).send({ items });
    },
  );
};

export default vendorProfileSharing;
