// `engagement` module: customer view links for invoices, proposals and estimates.
//
// Staff side: create/re-issue a tracked view link, record a typed-name signature, revoke a
// link. Customer side (no account; the token is the credential, same pattern as the
// job-status portal): opening the link records an open and returns the document summary,
// the email call-to-action goes through a redirect that records the click, and the customer
// can sign with a typed-name attestation. An open counts only when the link was actually
// visited — nothing here infers an open from email delivery. Unknown, revoked and expired
// links are the same 404 so a link cannot be probed for existence.
import {
  DocumentEngagementSummarySchema,
  DocumentViewLinkSchema,
  PublicDocumentSchema,
  TypedSignatureInputSchema,
  UuidSchema,
  type PublicDocument,
} from '@fieldline/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  contacts,
  customers,
  documentEngagements,
  estimateRevisions,
  estimates,
  invoiceLines,
  invoices,
  memberships,
  organizations,
  proposalOptions,
  proposals,
  proposalVersions,
} from '../../db/schema';
import type { Tx } from '../../db/runtime';
import { assertCan, platformTx, requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { auditRequest } from '../../services/audit';
import {
  documentViewUrl,
  engagementSummary,
  ensureEngagement,
  estimateTermsHash,
  invoiceTermsHash,
  loadEngagement,
  proposalTermsHash,
  recordDocumentClick,
  recordDocumentOpen,
  resolveDocumentToken,
  signDocument,
  type EngagementRow,
} from '../../services/engagement';
import { notify } from '../../services/notifications';

const TokenBody = z.object({ token: z.string().min(20).max(200) });
const IdParams = z.object({ id: UuidSchema });

async function loadInvoiceLines(tx: Tx, invoiceId: string) {
  return tx
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(invoiceLines.sortOrder);
}

/** Builds the customer-facing document summary for a resolved engagement link. */
async function buildPublicDocument(
  tx: Tx,
  row: EngagementRow,
): Promise<{ document: PublicDocument; number: string; staffLink: string } | null> {
  const [org] = await tx
    .select({ name: organizations.displayName })
    .from(organizations)
    .where(eq(organizations.id, row.orgId))
    .limit(1);
  if (!org) return null;
  const base = {
    company: { name: org.name },
    recipientName: row.recipientName,
    signedAt: row.signedAt?.toISOString() ?? null,
    signerName: row.signerName,
    expiresAt: row.expiresAt.toISOString(),
  };

  if (row.subjectType === 'invoice') {
    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.orgId, row.orgId), eq(invoices.id, row.subjectId)))
      .limit(1);
    if (!invoice || invoice.status === 'void') return null;
    const lines = await loadInvoiceLines(tx, invoice.id);
    return {
      number: invoice.number,
      staffLink: '/billing',
      document: {
        ...base,
        subjectType: 'invoice',
        number: invoice.number,
        title: `Invoice ${invoice.number}`,
        status: invoice.status,
        currency: invoice.currency,
        totalMinor: invoice.totalMinor,
        amountPaidMinor: invoice.amountPaidMinor,
        issuedOn: invoice.issuedOn,
        dueOn: invoice.dueOn,
        expiresOn: null,
        lines: lines.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPriceMinor: l.unitPriceMinor,
          amountMinor: l.amountMinor,
        })),
        options: [],
        memo: invoice.memo,
        signable:
          !row.signedAt && ['issued', 'partially_paid'].includes(invoice.status),
      },
    };
  }

  if (row.subjectType === 'proposal') {
    const [proposal] = await tx
      .select()
      .from(proposals)
      .where(and(eq(proposals.orgId, row.orgId), eq(proposals.id, row.subjectId)))
      .limit(1);
    if (!proposal || proposal.status === 'voided') return null;
    const versionId = row.subjectVersionId ?? proposal.currentVersionId;
    if (!versionId) return null;
    const [version] = await tx
      .select()
      .from(proposalVersions)
      .where(
        and(
          eq(proposalVersions.orgId, row.orgId),
          eq(proposalVersions.id, versionId),
          eq(proposalVersions.proposalId, proposal.id),
        ),
      )
      .limit(1);
    if (!version) return null;
    const options = await tx
      .select()
      .from(proposalOptions)
      .where(eq(proposalOptions.proposalVersionId, version.id))
      .orderBy(proposalOptions.sortOrder);
    const content = (version.content as { scope?: unknown } | null) ?? {};
    return {
      number: proposal.number,
      staffLink: '/proposals',
      document: {
        ...base,
        subjectType: 'proposal',
        number: proposal.number,
        title: proposal.title,
        status: proposal.status,
        currency: proposal.currency,
        totalMinor: version.totalMinor,
        amountPaidMinor: null,
        issuedOn: null,
        dueOn: null,
        expiresOn: proposal.expiresOn,
        lines: [],
        options: options.map((o) => ({
          id: o.id,
          kind: o.kind,
          label: o.label,
          description: o.description,
          amountMinor: o.amountMinor,
          isDefault: o.isDefault,
        })),
        memo: typeof content.scope === 'string' ? content.scope : null,
        signable: !row.signedAt && version.status === 'sent',
      },
    };
  }

  // estimate
  const [estimate] = await tx
    .select()
    .from(estimates)
    .where(and(eq(estimates.orgId, row.orgId), eq(estimates.id, row.subjectId)))
    .limit(1);
  if (!estimate || !estimate.currentRevisionId) return null;
  const [revision] = await tx
    .select()
    .from(estimateRevisions)
    .where(
      and(
        eq(estimateRevisions.orgId, row.orgId),
        eq(estimateRevisions.id, estimate.currentRevisionId),
      ),
    )
    .limit(1);
  if (!revision) return null;
  return {
    number: estimate.number,
    staffLink: '/estimates',
    document: {
      ...base,
      subjectType: 'estimate',
      number: estimate.number,
      title: `Estimate ${estimate.number}`,
      status: estimate.status,
      currency: revision.currency,
      totalMinor: revision.totalMinor,
      amountPaidMinor: null,
      issuedOn: null,
      dueOn: null,
      expiresOn: null,
      lines: estimatePublicLines(revision.lines),
      options: [],
      memo: null,
      signable: !row.signedAt && estimate.status !== 'rejected',
    },
  };
}

/** Defensive mapping of stored estimate revision lines (studio + engine shapes) for display. */
export function estimatePublicLines(
  lines: unknown,
): { description: string; quantity: string; unitPriceMinor: number; amountMinor: number }[] {
  if (!Array.isArray(lines)) return [];
  const out: { description: string; quantity: string; unitPriceMinor: number; amountMinor: number }[] = [];
  for (const raw of lines) {
    if (!raw || typeof raw !== 'object') continue;
    const l = raw as Record<string, unknown>;
    const description =
      (typeof l.label === 'string' && l.label) ||
      (typeof l.description === 'string' && l.description) ||
      (typeof l.systemId === 'string' && l.systemId) ||
      (typeof l.code === 'string' && l.code) ||
      '';
    if (!description) continue;
    let amountMinor: number | null = null;
    if (typeof l.amountMinor === 'number') amountMinor = l.amountMinor;
    else if (l.extended && typeof l.extended === 'object') {
      const base = (l.extended as Record<string, unknown>).base;
      const parsed = typeof base === 'string' ? Number(base) : typeof base === 'number' ? base : NaN;
      if (Number.isFinite(parsed)) amountMinor = Math.round(parsed * 100);
    }
    if (amountMinor === null) continue;
    out.push({
      description,
      quantity: typeof l.quantity === 'string' ? l.quantity : '1',
      unitPriceMinor: amountMinor,
      amountMinor,
    });
  }
  return out;
}

/** Hash of the exact terms for the subject behind an engagement row (for signing). */
async function subjectTermsHash(tx: Tx, row: EngagementRow): Promise<string | null> {
  if (row.subjectType === 'invoice') {
    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.orgId, row.orgId), eq(invoices.id, row.subjectId)))
      .limit(1);
    if (!invoice) return null;
    return invoiceTermsHash(invoice, await loadInvoiceLines(tx, invoice.id));
  }
  if (row.subjectType === 'proposal') {
    const [proposal] = await tx
      .select()
      .from(proposals)
      .where(and(eq(proposals.orgId, row.orgId), eq(proposals.id, row.subjectId)))
      .limit(1);
    const versionId = row.subjectVersionId ?? proposal?.currentVersionId;
    if (!proposal || !versionId) return null;
    const [version] = await tx
      .select()
      .from(proposalVersions)
      .where(
        and(
          eq(proposalVersions.orgId, row.orgId),
          eq(proposalVersions.id, versionId),
          eq(proposalVersions.proposalId, proposal.id),
        ),
      )
      .limit(1);
    if (!version) return null;
    const options = await tx
      .select()
      .from(proposalOptions)
      .where(eq(proposalOptions.proposalVersionId, version.id))
      .orderBy(proposalOptions.sortOrder);
    return proposalTermsHash(proposal, version, options);
  }
  const [estimate] = await tx
    .select()
    .from(estimates)
    .where(and(eq(estimates.orgId, row.orgId), eq(estimates.id, row.subjectId)))
    .limit(1);
  if (!estimate?.currentRevisionId) return null;
  const [revision] = await tx
    .select()
    .from(estimateRevisions)
    .where(
      and(
        eq(estimateRevisions.orgId, row.orgId),
        eq(estimateRevisions.id, estimate.currentRevisionId),
      ),
    )
    .limit(1);
  return revision ? estimateTermsHash(estimate, revision) : null;
}

/** Notifies the member who sent the document that the customer signed it. */
async function notifySigned(tx: Tx, row: EngagementRow, number: string, link: string) {
  if (!row.notifyUserId) return;
  const [member] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, row.orgId),
        eq(memberships.userId, row.notifyUserId),
        eq(memberships.status, 'active'),
      ),
    )
    .limit(1);
  if (!member) return;
  await notify(tx, {
    orgId: row.orgId,
    recipientMembershipId: member.id,
    category: 'signature_received',
    title: `Your customer signed ${number}`,
    body: `${number} was signed by ${row.signerName ?? 'the customer'} (typed-name attestation).`,
    link,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    dedupeKey: `document-signed:${row.id}`,
    channels: ['in_app'],
  });
}

const engagementModule: FastifyPluginAsyncZod = async (app) => {
  // ---------------------------------------------------------- staff: view links
  app.post(
    '/invoices/:id/view-link',
    {
      config: { permission: 'invoice:issue', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['engagement'],
        summary: 'Create or re-issue the tracked customer view link for an invoice',
        params: IdParams,
        response: { 200: DocumentViewLinkSchema },
      },
    },
    async (request, reply) => {
      const org = requireOrg(request);
      const result = await tenantTx(request, async (tx) => {
        const [invoice] = await tx
          .select()
          .from(invoices)
          .where(and(eq(invoices.orgId, org.orgId), eq(invoices.id, request.params.id)))
          .limit(1);
        if (!invoice) throw problem('not_found');
        if (invoice.status === 'draft' || invoice.status === 'void') {
          throw problem(
            'invalid_transition',
            invoice.status === 'draft'
              ? 'Send the invoice first; its view link is created when it is issued.'
              : 'A void invoice has no customer view link.',
          );
        }
        const { row, token } = await ensureEngagement(tx, {
          orgId: org.orgId,
          subjectType: 'invoice',
          subjectId: invoice.id,
          recipientName: invoice.recipientName,
          recipientEmail: invoice.recipientEmail,
          createdByUserId: org.userId,
          notifyUserId: invoice.emailSenderUserId ?? org.userId,
          sessionSecret: app.config.session.secret,
        });
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'invoice.view_link_created',
          resourceType: 'invoice',
          resourceId: invoice.id,
          after: { engagementId: row.id },
        });
        return { row, token };
      });
      reply.header('cache-control', 'private, no-store');
      return {
        engagement: engagementSummary(result.row),
        url: documentViewUrl(app.config.appOrigin, result.token),
      };
    },
  );

  app.post(
    '/proposals/:id/view-link',
    {
      config: { permission: 'proposal:send', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['engagement'],
        summary: 'Create or re-issue the tracked customer view link for a sent proposal version',
        params: IdParams,
        body: z.object({ versionId: UuidSchema.optional() }),
        response: { 200: DocumentViewLinkSchema },
      },
    },
    async (request, reply) => {
      const org = requireOrg(request);
      const result = await tenantTx(request, async (tx) => {
        const [proposal] = await tx
          .select()
          .from(proposals)
          .where(and(eq(proposals.orgId, org.orgId), eq(proposals.id, request.params.id)))
          .limit(1);
        if (!proposal) throw problem('not_found');
        const versionId = request.body.versionId ?? proposal.currentVersionId;
        if (!versionId) throw problem('not_found');
        const [version] = await tx
          .select()
          .from(proposalVersions)
          .where(
            and(
              eq(proposalVersions.orgId, org.orgId),
              eq(proposalVersions.id, versionId),
              eq(proposalVersions.proposalId, proposal.id),
            ),
          )
          .limit(1);
        if (!version) throw problem('not_found');
        if (version.status === 'draft') {
          throw problem('invalid_transition', 'Send the proposal first; its view link is created when it is sent.');
        }
        let recipientName: string | null = null;
        let recipientEmail: string | null = null;
        if (proposal.contactId) {
          const [contact] = await tx
            .select()
            .from(contacts)
            .where(and(eq(contacts.orgId, org.orgId), eq(contacts.id, proposal.contactId)))
            .limit(1);
          recipientName = contact?.displayName ?? null;
          recipientEmail = contact?.email ?? null;
        }
        if (!recipientName) {
          const [customer] = await tx
            .select({ displayName: customers.displayName })
            .from(customers)
            .where(and(eq(customers.orgId, org.orgId), eq(customers.id, proposal.customerId)))
            .limit(1);
          recipientName = customer?.displayName ?? null;
        }
        const { row, token } = await ensureEngagement(tx, {
          orgId: org.orgId,
          subjectType: 'proposal',
          subjectId: proposal.id,
          subjectVersionId: version.id,
          recipientName,
          recipientEmail,
          createdByUserId: org.userId,
          notifyUserId: version.sentByUserId ?? org.userId,
          sessionSecret: app.config.session.secret,
        });
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'proposal.view_link_created',
          resourceType: 'proposal',
          resourceId: proposal.id,
          after: { engagementId: row.id, versionId: version.id },
        });
        return { row, token };
      });
      reply.header('cache-control', 'private, no-store');
      return {
        engagement: engagementSummary(result.row),
        url: documentViewUrl(app.config.appOrigin, result.token),
      };
    },
  );

  app.post(
    '/estimates/:id/view-link',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['engagement'],
        summary: 'Create or re-issue the tracked customer view link for an estimate',
        params: IdParams,
        response: { 200: DocumentViewLinkSchema },
      },
    },
    async (request, reply) => {
      const org = requireOrg(request);
      const result = await tenantTx(request, async (tx) => {
        const [estimate] = await tx
          .select()
          .from(estimates)
          .where(and(eq(estimates.orgId, org.orgId), eq(estimates.id, request.params.id)))
          .limit(1);
        if (!estimate) throw problem('not_found');
        const { row, token } = await ensureEngagement(tx, {
          orgId: org.orgId,
          subjectType: 'estimate',
          subjectId: estimate.id,
          createdByUserId: org.userId,
          notifyUserId: org.userId,
          sessionSecret: app.config.session.secret,
        });
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'estimate.view_link_created',
          resourceType: 'estimate',
          resourceId: estimate.id,
          after: { engagementId: row.id },
        });
        return { row, token };
      });
      reply.header('cache-control', 'private, no-store');
      return {
        engagement: engagementSummary(result.row),
        url: documentViewUrl(app.config.appOrigin, result.token),
      };
    },
  );

  app.post(
    '/document-links/:id/revoke',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['engagement'],
        summary: 'Turn off a document view link immediately',
        params: IdParams,
        response: { 200: z.object({ engagement: DocumentEngagementSummarySchema }) },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      const row = await tenantTx(request, async (tx) => {
        const [existing] = await tx
          .select()
          .from(documentEngagements)
          .where(
            and(eq(documentEngagements.orgId, org.orgId), eq(documentEngagements.id, request.params.id)),
          )
          .limit(1);
        if (!existing) throw problem('not_found');
        // The permission follows the document the link points at.
        assertCan(
          request,
          existing.subjectType === 'invoice'
            ? 'invoice:issue'
            : existing.subjectType === 'proposal'
              ? 'proposal:send'
              : 'estimate:write',
        );
        if (existing.revokedAt) return existing;
        const [updated] = await tx
          .update(documentEngagements)
          .set({ revokedAt: new Date(), revision: existing.revision + 1, updatedAt: new Date() })
          .where(eq(documentEngagements.id, existing.id))
          .returning();
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'document.view_link_revoked',
          resourceType: existing.subjectType,
          resourceId: existing.subjectId,
          after: { engagementId: existing.id },
        });
        return updated ?? existing;
      });
      return { engagement: engagementSummary(row) };
    },
  );

  // ---------------------------------------------------------- staff: signing
  app.post(
    '/invoices/:id/sign',
    {
      config: { permission: 'invoice:issue', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['engagement'],
        summary: 'Record the customer’s typed-name signature on an issued invoice',
        params: IdParams,
        body: TypedSignatureInputSchema,
        response: { 200: z.object({ engagement: DocumentEngagementSummarySchema }) },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      const summary = await tenantTx(request, async (tx) => {
        const [invoice] = await tx
          .select()
          .from(invoices)
          .where(and(eq(invoices.orgId, org.orgId), eq(invoices.id, request.params.id)))
          .for('update');
        if (!invoice) throw problem('not_found');
        if (!['issued', 'partially_paid'].includes(invoice.status)) {
          throw problem('invalid_transition', 'Only an issued invoice can be signed.');
        }
        const { row: engagement } = await ensureEngagement(tx, {
          orgId: org.orgId,
          subjectType: 'invoice',
          subjectId: invoice.id,
          recipientName: invoice.recipientName,
          recipientEmail: invoice.recipientEmail,
          createdByUserId: org.userId,
          notifyUserId: invoice.emailSenderUserId ?? org.userId,
          sessionSecret: app.config.session.secret,
        });
        if (engagement.signedAt) throw problem('conflict', 'This invoice is already signed.');
        const hash = invoiceTermsHash(invoice, await loadInvoiceLines(tx, invoice.id));
        try {
          await signDocument(tx, {
            orgId: org.orgId,
            subjectType: 'invoice',
            subjectId: invoice.id,
            signerName: request.body.signerName,
            typedSignature: request.body.typedSignature,
            documentSha256: hash,
            engagement,
          });
        } catch (error) {
          throw problem('validation_failed', (error as Error).message);
        }
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'invoice.signed',
          resourceType: 'invoice',
          resourceId: invoice.id,
          after: { signer: request.body.signerName, method: 'typed_name_attestation' },
        });
        const next = await loadEngagement(tx, org.orgId, 'invoice', invoice.id);
        return engagementSummary(next ?? engagement);
      });
      return { engagement: summary };
    },
  );

  app.post(
    '/estimates/:id/sign',
    {
      config: { permission: 'estimate:write', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['engagement'],
        summary: 'Record the customer’s typed-name signature on an estimate',
        params: IdParams,
        body: TypedSignatureInputSchema,
        response: { 200: z.object({ engagement: DocumentEngagementSummarySchema }) },
      },
    },
    async (request) => {
      const org = requireOrg(request);
      const summary = await tenantTx(request, async (tx) => {
        const [estimate] = await tx
          .select()
          .from(estimates)
          .where(and(eq(estimates.orgId, org.orgId), eq(estimates.id, request.params.id)))
          .for('update');
        if (!estimate) throw problem('not_found');
        if (estimate.status === 'rejected') {
          throw problem('invalid_transition', 'A rejected estimate cannot be signed.');
        }
        if (!estimate.currentRevisionId) throw problem('not_found');
        const [revision] = await tx
          .select()
          .from(estimateRevisions)
          .where(
            and(
              eq(estimateRevisions.orgId, org.orgId),
              eq(estimateRevisions.id, estimate.currentRevisionId),
            ),
          )
          .limit(1);
        if (!revision) throw problem('not_found');
        const { row: engagement } = await ensureEngagement(tx, {
          orgId: org.orgId,
          subjectType: 'estimate',
          subjectId: estimate.id,
          createdByUserId: org.userId,
          notifyUserId: org.userId,
          sessionSecret: app.config.session.secret,
        });
        if (engagement.signedAt) throw problem('conflict', 'This estimate is already signed.');
        try {
          await signDocument(tx, {
            orgId: org.orgId,
            subjectType: 'estimate',
            subjectId: estimate.id,
            signerName: request.body.signerName,
            typedSignature: request.body.typedSignature,
            documentSha256: estimateTermsHash(estimate, revision),
            engagement,
          });
        } catch (error) {
          throw problem('validation_failed', (error as Error).message);
        }
        await auditRequest(request, tx, {
          orgId: org.orgId,
          action: 'estimate.signed',
          resourceType: 'estimate',
          resourceId: estimate.id,
          after: { signer: request.body.signerName, method: 'typed_name_attestation' },
        });
        const next = await loadEngagement(tx, org.orgId, 'estimate', estimate.id);
        return engagementSummary(next ?? engagement);
      });
      return { engagement: summary };
    },
  );

  // ---------------------------------------------------------- customer (public, token)
  app.post(
    '/portal/document',
    {
      config: { auth: 'none', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['portal'],
        summary: 'Customer document view opened from a shared link (no account; records the open)',
        body: TokenBody,
        response: { 200: PublicDocumentSchema },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store');
      reply.header('x-robots-tag', 'noindex, nofollow');
      const result = await platformTx(request, 'portal.document', async (tx) => {
        const row = await resolveDocumentToken(tx, request.body.token);
        if (!row) return null;
        const built = await buildPublicDocument(tx, row);
        if (!built) return null;
        const { row: next } = await recordDocumentOpen(tx, row, {
          number: built.number,
          link: built.staffLink,
          correlationId: request.id,
        });
        // A proposal that was only 'sent' becomes 'viewed' on its first recorded open.
        if (next.subjectType === 'proposal') {
          await tx
            .update(proposals)
            .set({ status: 'viewed', updatedAt: new Date() })
            .where(
              and(
                eq(proposals.orgId, next.orgId),
                eq(proposals.id, next.subjectId),
                eq(proposals.status, 'sent'),
              ),
            );
        }
        const refreshed = await buildPublicDocument(tx, next);
        return refreshed?.document ?? built.document;
      });
      if (!result) throw problem('not_found', 'This document link is not valid or has expired.');
      return result;
    },
  );

  app.get(
    '/portal/document/click',
    {
      config: { auth: 'none', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['portal'],
        summary: 'Email call-to-action redirect: records the click, then opens the document page',
        querystring: z.object({ t: z.string().min(20).max(200) }),
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store');
      reply.header('x-robots-tag', 'noindex, nofollow');
      const token = request.query.t;
      const valid = await platformTx(request, 'portal.document_click', async (tx) => {
        const row = await resolveDocumentToken(tx, token);
        if (!row) return false;
        await recordDocumentClick(tx, row);
        return true;
      });
      // Invalid links land on the same page without a token, which shows "link isn't
      // working" — the redirect never reveals whether a token exists.
      return reply.redirect(
        valid ? documentViewUrl(app.config.appOrigin, token) : `${app.config.appOrigin}/view`,
        302,
      );
    },
  );

  app.post(
    '/portal/document/sign',
    {
      config: { auth: 'none', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['portal'],
        summary: 'Customer signs the document from its view link (typed-name attestation)',
        body: TokenBody.extend(TypedSignatureInputSchema.shape),
        response: { 200: PublicDocumentSchema },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store');
      reply.header('x-robots-tag', 'noindex, nofollow');
      const result = await platformTx(request, 'portal.document_sign', async (tx) => {
        const row = await resolveDocumentToken(tx, request.body.token);
        if (!row) return null;
        if (row.signedAt) throw problem('conflict', 'This document is already signed.');
        const built = await buildPublicDocument(tx, row);
        if (!built) return null;
        if (!built.document.signable) {
          throw problem('conflict', 'This document cannot be signed right now.');
        }
        const hash = await subjectTermsHash(tx, row);
        if (!hash) return null;
        try {
          await signDocument(tx, {
            orgId: row.orgId,
            subjectType: row.subjectType,
            subjectId: row.subjectId,
            subjectVersionId: row.subjectVersionId,
            signerName: request.body.signerName,
            typedSignature: request.body.typedSignature,
            documentSha256: hash,
            engagement: row,
          });
        } catch (error) {
          throw problem('validation_failed', (error as Error).message);
        }
        const next = await loadEngagement(tx, row.orgId, row.subjectType, row.subjectId, row.subjectVersionId);
        if (next) await notifySigned(tx, next, built.number, built.staffLink);
        const refreshed = next ? await buildPublicDocument(tx, next) : null;
        return refreshed?.document ?? built.document;
      });
      if (!result) throw problem('not_found', 'This document link is not valid or has expired.');
      return result;
    },
  );
};

export default engagementModule;
