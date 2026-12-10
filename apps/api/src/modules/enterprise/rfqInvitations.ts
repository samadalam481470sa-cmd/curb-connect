import { createHash } from 'node:crypto';
import {
  InviteReviewedRfqVendors,
  ProcurementRegion,
  RfqInvitation,
  RfqInvitationList,
  type RfqVendorEligibilityReason,
} from '@fieldline/contracts';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../../db/runtime';
import { enterpriseReviewedRfqs as drafts } from '../../db/schema/enterpriseReviewedRfq';
import {
  enterpriseRfqInvitations as invitations,
  enterpriseRfqInvitationRequests as requests,
  enterpriseRfqMarkets as markets,
  type enterpriseRfqVendorProfiles as profiles,
} from '../../db/schema/enterpriseRfqInvitations';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { enqueue } from '../../jobs/outbox';
import { audit, checkEnabled, checkProject } from './access';
import { getPackage } from './bidding';
import { effectiveRfqDeadline } from './rfqDeadlineData';
import { latestRfqVendorProfiles, lockRfqVendors, rfqVendorDto } from './rfqVendors';
import { biddingInvitationsEnabled } from './vendorBiddingPolicyData';
import { archivedRfqRecipients } from './vendorArchiveData';
import { suspendedRfqRecipients } from './vendorSuspensionData';

const path = '/enterprise/projects/:projectId/reviewed-rfqs/:packageId/invitations';
const params = z.object({ projectId: z.uuid(), packageId: z.uuid() });
const config = { permission: 'org:settings_update' } as const;
const tags = ['enterprise'];
const invitationResponse = z.object({ items: z.array(RfqInvitation) });
type Profile = typeof profiles.$inferSelect;
type Scope = { orgId: string; projectId: string; packageId: string };
type Reason = z.infer<typeof RfqVendorEligibilityReason>;

export const rfqIneligibilityMessages: Record<Reason, string> = {
  trade_mismatch: 'The vendor is unqualified for this trade.',
  region_mismatch: 'The vendor does not serve this procurement region.',
  insurance_missing: 'A reviewed insurance policy is required.',
  insurance_expires_before_due:
    'The reviewed insurance policy expires before the response deadline.',
  consent_missing: 'Invitation consent is missing or withdrawn.',
  vendor_suspended: 'Vendor compliance has suspended new invitations and bids.',
  vendor_archived: 'This vendor has been archived for future bidding.',
  invitations_disabled: 'This company has paused bidding invitations.',
  deadline_passed: 'The RFQ response deadline has passed.',
  package_closed: 'This package has a final decision.',
};

function scopeWhere(
  table: typeof drafts | typeof markets | typeof invitations | typeof requests,
  scope: Scope,
) {
  return and(
    eq(table.orgId, scope.orgId),
    eq(table.projectId, scope.projectId),
    eq(table.packageId, scope.packageId),
  );
}

async function packageDetails(tx: Tx, scope: Scope, lock = false) {
  await checkEnabled(tx, scope.orgId);
  await checkProject(tx, scope.orgId, scope.projectId, 'share');
  const pack = await getPackage(tx, scope.orgId, scope.projectId, scope.packageId, lock);
  const [draft] = await tx
    .select({ tradeId: drafts.tradeId, dueAt: drafts.dueAt })
    .from(drafts)
    .where(scopeWhere(drafts, scope));
  if (!draft) throw problem('not_found');
  const [market] = await tx
    .select({ region: markets.region })
    .from(markets)
    .where(scopeWhere(markets, scope));
  const now = Date.now();
  return {
    ...draft,
    ...(await effectiveRfqDeadline(tx, scope, { dueAt: draft.dueAt, dueOn: pack.dueOn })),
    open: pack.status === 'collecting',
    market: market?.region,
    now,
  };
}

export type RfqQualificationContext = {
  dueAt: Date;
  dueOn: string;
  open: boolean;
  now: number;
  tradeId: string;
};

export function rfqVendorEligibilityReasons(
  profile: Profile,
  pack: RfqQualificationContext,
  region: string,
  suspended = false,
  invitationsEnabled = true,
  archived = false,
) {
  const reasons: Reason[] = [];
  if (archived) reasons.push('vendor_archived');
  else if (suspended) reasons.push('vendor_suspended');
  if (!invitationsEnabled) reasons.push('invitations_disabled');
  if (!pack.open) reasons.push('package_closed');
  if (pack.dueAt.getTime() <= pack.now) reasons.push('deadline_passed');
  if (!profile.tradeIds.includes(pack.tradeId)) reasons.push('trade_mismatch');
  if (!profile.regions.includes(region)) reasons.push('region_mismatch');
  if (!profile.insuranceValidThrough || !profile.insuranceReviewReference)
    reasons.push('insurance_missing');
  else if (profile.insuranceValidThrough < pack.dueOn) reasons.push('insurance_expires_before_due');
  if (!profile.invitationConsent || !profile.consentReference) reasons.push('consent_missing');
  return reasons;
}

function dto({
  id,
  vendorId,
  vendorName,
  profileRevision,
  recipientEmail,
  region,
  createdAt,
}: typeof invitations.$inferSelect) {
  return RfqInvitation.parse({
    id,
    vendorId,
    name: vendorName,
    profileRevision,
    recipientEmail,
    region,
    createdAt: createdAt.toISOString(),
  });
}

function savedInvitations(tx: Tx, scope: Scope) {
  return tx
    .select()
    .from(invitations)
    .where(scopeWhere(invitations, scope))
    .orderBy(asc(invitations.vendorName), asc(invitations.id));
}

const rfqInvitations: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path,
    {
      config,
      schema: {
        tags,
        params,
        querystring: z.object({ region: ProcurementRegion.optional() }),
        response: { 200: RfqInvitationList },
      },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        const pack = await packageDetails(tx, scope);
        const region = pack.market ?? request.query.region ?? null;
        if (!region) return { region, candidates: [], invitations: [] };
        const current = latestRfqVendorProfiles(tx, orgId).as('invitation_candidates');
        const [vendors, saved] = await Promise.all([
          tx.select().from(current).orderBy(asc(current.name), asc(current.vendorId)).limit(300),
          savedInvitations(tx, scope),
        ]);
        const suspended = await suspendedRfqRecipients(tx, orgId);
        const archived = await archivedRfqRecipients(tx, orgId);
        const invitationsEnabled = await biddingInvitationsEnabled(tx, orgId);
        const invited = new Map(saved.map((row) => [row.vendorId, row.id]));
        return {
          region,
          invitations: saved.map(dto),
          candidates: vendors.map((row) => ({
            ...rfqVendorDto(row),
            eligibilityReasons: rfqVendorEligibilityReasons(
              row,
              pack,
              region,
              suspended.has(row.recipientEmail.toLowerCase()),
              invitationsEnabled,
              archived.has(row.recipientEmail.toLowerCase()),
            ),
            invitationId: invited.get(row.vendorId) ?? null,
          })),
        };
      });
      return reply.header('cache-control', 'private, no-store').send(result);
    },
  );

  app.post(
    path,
    {
      config: { ...config, rateLimit: { max: 25, timeWindow: '1 minute' } },
      schema: {
        tags,
        params,
        body: InviteReviewedRfqVendors,
        response: { 200: invitationResponse, 201: invitationResponse },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const { region, clientRequestId } = request.body;
      const ids = [...new Set(request.body.vendorIds)].sort();
      const requestHash = createHash('sha256')
        .update(JSON.stringify([region, ids]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        const pack = await packageDetails(tx, scope, true);
        const [prior] = await tx
          .select()
          .from(requests)
          .where(and(scopeWhere(requests, scope), eq(requests.clientRequestId, clientRequestId)));
        const known = await savedInvitations(tx, scope);
        if (prior) {
          if (prior.createdByUserId !== userId || prior.requestHash !== requestHash)
            throw problem('conflict', 'This request already saved a different set of invitations.');
          const returned = known
            .filter((row) => prior.invitationIds.includes(row.id))
            .sort((a, b) => a.vendorId.localeCompare(b.vendorId));
          return { created: false, items: returned.map(dto) };
        }
        if (pack.market && pack.market !== region)
          throw problem('conflict', 'This RFQ already has a recorded procurement region.');
        await lockRfqVendors(tx, orgId);
        const vendors = await latestRfqVendorProfiles(tx, orgId, ids);
        const wanted = new Map(vendors.map((row) => [row.vendorId, row]));
        const existing = new Map(known.map((row) => [row.vendorId, row]));
        const usedEmails = new Set(known.map((row) => row.recipientEmail));
        const suspended = await suspendedRfqRecipients(tx, orgId);
        const archived = await archivedRfqRecipients(tx, orgId);
        const invitationsEnabled = await biddingInvitationsEnabled(tx, orgId);
        const additions: Profile[] = [];
        const errors = [];
        for (const [index, vendorId] of ids.entries()) {
          const field = 'vendorIds.' + index;
          const vendor = wanted.get(vendorId);
          if (!vendor) {
            errors.push({
              path: field,
              message: 'Choose a vendor from this company.',
              code: 'vendor_unavailable',
            });
            continue;
          }
          const reasons = rfqVendorEligibilityReasons(
            vendor,
            pack,
            region,
            suspended.has(vendor.recipientEmail.toLowerCase()),
            invitationsEnabled,
            archived.has(vendor.recipientEmail.toLowerCase()),
          );
          if (reasons.length) {
            errors.push(
              ...reasons.map((reason) => ({
                path: field,
                message: vendor.name + ': ' + rfqIneligibilityMessages[reason],
                code: reason,
              })),
            );
            continue;
          }
          const invitation = existing.get(vendorId);
          if (invitation) {
            if (invitation.recipientEmail !== vendor.recipientEmail)
              errors.push({
                path: field,
                message:
                  vendor.name + ': the approved contact differs from the existing invitation.',
                code: 'contact_changed',
              });
            continue;
          }
          if (usedEmails.has(vendor.recipientEmail)) {
            errors.push({
              path: field,
              message: 'This recipient already has an invitation on this RFQ.',
              code: 'recipient_already_invited',
            });
            continue;
          }
          usedEmails.add(vendor.recipientEmail);
          additions.push(vendor);
        }
        if (errors.length)
          throw problem(
            'validation_failed',
            'Review the ineligible vendors before saving invitations.',
            { errors },
          );
        if (!pack.market)
          await tx.insert(markets).values({ ...scope, region, recordedByUserId: userId });
        const inserted = additions.length
          ? await tx
              .insert(invitations)
              .values(
                additions.map((vendor) => ({
                  ...scope,
                  region,
                  vendorId: vendor.vendorId,
                  profileId: vendor.id,
                  profileRevision: vendor.revision,
                  vendorName: vendor.name,
                  recipientEmail: vendor.recipientEmail,
                  createdByUserId: userId,
                })),
              )
              .returning()
          : [];
        const selected = [...known.filter((row) => ids.includes(row.vendorId)), ...inserted].sort(
          (a, b) => a.vendorId.localeCompare(b.vendorId),
        );
        const invitationIds = selected.map((row) => row.id);
        await tx.insert(requests).values({
          ...scope,
          clientRequestId,
          requestHash,
          createdByUserId: userId,
          invitationIds,
        });
        if (inserted.length) {
          await audit(
            tx,
            orgId,
            userId,
            'bid_package',
            scope.packageId,
            'bid.vendor_invitations_prepared',
            null,
            {
              ids: inserted.map((row) => row.id),
              region,
            },
          );
          await enqueue(tx, {
            orgId,
            task: 'bid.vendor_invitations_prepared',
            aggregateType: 'bid_package',
            aggregateId: scope.packageId,
            payload: { projectId: scope.projectId, packageId: scope.packageId, clientRequestId },
            jobKey: 'bid.vendor_invitations_prepared:' + scope.packageId + ':' + clientRequestId,
          });
        }
        return { items: selected.map(dto), created: inserted.length > 0 };
      });
      return reply
        .header('cache-control', 'private, no-store')
        .code(result.created ? 201 : 200)
        .send({ items: result.items });
    },
  );
};

export default rfqInvitations;
