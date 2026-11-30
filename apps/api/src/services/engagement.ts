// Document engagement tracking: customer view links for invoices, proposals and estimates.
//
// A view link is a 32-byte random token shown once; only its SHA-256 is the lookup key and
// the token itself is sealed with SESSION_SECRET so email workers can rebuild the link (the
// same pattern as job-status links). Opening the link records an open; following the email
// call-to-action through the redirect endpoint records a click; signing records a typed-name
// attestation in signature_events with the document hash (the change-order pattern — no
// e-sign provider is connected, and nothing here claims one was used).
//
// Honesty rule: an open counts only when the customer actually visited the view link. Email
// open pixels are blocked by many mail clients, so this service never infers an open from
// delivery — firstOpenedAt stays null until a real visit is recorded.
import { createHash, randomBytes } from 'node:crypto';
import type { DocumentEngagementSummary, EngagementSubjectType } from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  documentEngagements,
  memberships,
  signatureEnvelopes,
  signatureEvents,
} from '../db/schema';
import type { Tx } from '../db/runtime';
import { typedSignatureMatches } from '../modules/changeorders/attestation';
import { sealSecret, unsealSecret } from '../modules/team/service';
import { notify } from './notifications';

export type EngagementRow = typeof documentEngagements.$inferSelect;

export const DOCUMENT_LINK_DEFAULT_DAYS = 90;
export const DOCUMENT_LINK_MAX_DAYS = 365;

export function newDocumentToken(): string {
  return randomBytes(32).toString('base64url');
}

export function documentTokenHash(token: string): string {
  return createHash('sha256').update(`document-view:${token}`).digest('hex');
}

/** Customer-facing page; the token rides in the fragment so it never reaches server logs. */
export function documentViewUrl(appOrigin: string, token: string): string {
  return `${appOrigin.replace(/\/$/, '')}/view#t=${token}`;
}

/** Email call-to-action target: records the click on the API, then redirects to the view page. */
export function documentClickUrl(apiOrigin: string, token: string): string {
  return `${apiOrigin.replace(/\/$/, '')}/v1/portal/document/click?t=${encodeURIComponent(token)}`;
}

export function engagementSummary(row: EngagementRow): DocumentEngagementSummary {
  return {
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    subjectVersionId: row.subjectVersionId,
    firstOpenedAt: row.firstOpenedAt?.toISOString() ?? null,
    lastOpenedAt: row.lastOpenedAt?.toISOString() ?? null,
    openCount: row.openCount,
    firstClickedAt: row.firstClickedAt?.toISOString() ?? null,
    lastClickedAt: row.lastClickedAt?.toISOString() ?? null,
    clickCount: row.clickCount,
    signedAt: row.signedAt?.toISOString() ?? null,
    signerName: row.signerName,
    linkExpiresAt: row.expiresAt.toISOString(),
    linkRevoked: row.revokedAt !== null,
  };
}

/** The newest engagement row for a subject (one active link per document is the norm). */
export async function loadEngagement(
  tx: Tx,
  orgId: string,
  subjectType: EngagementSubjectType,
  subjectId: string,
  subjectVersionId?: string | null,
): Promise<EngagementRow | null> {
  const [row] = await tx
    .select()
    .from(documentEngagements)
    .where(
      and(
        eq(documentEngagements.orgId, orgId),
        eq(documentEngagements.subjectType, subjectType),
        eq(documentEngagements.subjectId, subjectId),
        subjectVersionId
          ? eq(documentEngagements.subjectVersionId, subjectVersionId)
          : undefined,
      ),
    )
    .orderBy(desc(documentEngagements.createdAt))
    .limit(1);
  return row ?? null;
}

export async function loadEngagementSummary(
  tx: Tx,
  orgId: string,
  subjectType: EngagementSubjectType,
  subjectId: string,
  subjectVersionId?: string | null,
): Promise<DocumentEngagementSummary | null> {
  const row = await loadEngagement(tx, orgId, subjectType, subjectId, subjectVersionId);
  return row ? engagementSummary(row) : null;
}

/** Batch summaries for list screens: one query for many subjects of the same type. */
export async function loadEngagementSummaries(
  tx: Tx,
  orgId: string,
  subjectType: EngagementSubjectType,
  subjectIds: readonly string[],
): Promise<Map<string, DocumentEngagementSummary>> {
  const out = new Map<string, DocumentEngagementSummary>();
  if (subjectIds.length === 0) return out;
  const rows = await tx
    .select()
    .from(documentEngagements)
    .where(
      and(
        eq(documentEngagements.orgId, orgId),
        eq(documentEngagements.subjectType, subjectType),
      ),
    )
    .orderBy(desc(documentEngagements.createdAt));
  for (const row of rows) {
    if (!subjectIds.includes(row.subjectId)) continue;
    // Proposal links are per-version; the list shows the newest link for the proposal.
    if (!out.has(row.subjectId)) out.set(row.subjectId, engagementSummary(row));
  }
  return out;
}

export interface EnsureEngagementInput {
  orgId: string;
  subjectType: EngagementSubjectType;
  subjectId: string;
  subjectVersionId?: string | null;
  recipientName?: string | null;
  recipientEmail?: string | null;
  createdByUserId?: string | null;
  /** Member to notify on first open (usually the member who sent the document). */
  notifyUserId?: string | null;
  expiresInDays?: number;
  sessionSecret: string;
}

/**
 * Returns the active engagement for the subject, creating one (with a fresh token) when none
 * exists or the existing link is revoked/expired. The plain token is returned only when a new
 * link was just created; for an existing link it can be recovered from the sealed copy.
 */
export async function ensureEngagement(
  tx: Tx,
  input: EnsureEngagementInput,
): Promise<{ row: EngagementRow; token: string; created: boolean }> {
  const existing = await loadEngagement(
    tx,
    input.orgId,
    input.subjectType,
    input.subjectId,
    input.subjectVersionId ?? null,
  );
  const now = new Date();
  if (existing && !existing.revokedAt && existing.expiresAt > now) {
    const token = existing.sealedToken
      ? unsealSecret(input.sessionSecret, existing.sealedToken)
      : '';
    return { row: existing, token, created: false };
  }
  const token = newDocumentToken();
  const days = Math.min(
    Math.max(input.expiresInDays ?? DOCUMENT_LINK_DEFAULT_DAYS, 1),
    DOCUMENT_LINK_MAX_DAYS,
  );
  const [row] = await tx
    .insert(documentEngagements)
    .values({
      orgId: input.orgId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      subjectVersionId: input.subjectVersionId ?? null,
      tokenHash: documentTokenHash(token),
      sealedToken: sealSecret(input.sessionSecret, token),
      recipientName: input.recipientName ?? null,
      recipientEmail: input.recipientEmail ?? null,
      expiresAt: new Date(now.getTime() + days * 86_400_000),
      createdByUserId: input.createdByUserId ?? null,
      notifyUserId: input.notifyUserId ?? null,
    })
    .returning();
  if (!row) throw new Error('engagement insert failed');
  return { row, token, created: true };
}

/** Resolves a view-link token to its engagement row; null when unknown, revoked or expired. */
export async function resolveDocumentToken(tx: Tx, token: string): Promise<EngagementRow | null> {
  const [row] = await tx
    .select()
    .from(documentEngagements)
    .where(eq(documentEngagements.tokenHash, documentTokenHash(token)))
    .limit(1);
  if (!row || row.revokedAt || row.expiresAt <= new Date()) return null;
  return row;
}

const FIRST_OPEN_COPY: Record<
  EngagementSubjectType,
  { category: 'proposal_viewed' | 'invoice_viewed' | 'system'; noun: string }
> = {
  proposal: { category: 'proposal_viewed', noun: 'proposal' },
  invoice: { category: 'invoice_viewed', noun: 'invoice' },
  estimate: { category: 'system', noun: 'estimate' },
};

/**
 * Records a customer open. The first open also notifies the member who sent the document
 * (in-app; the notification service applies their channel preferences). Returns the updated
 * row plus whether this was the first recorded open.
 */
export async function recordDocumentOpen(
  tx: Tx,
  row: EngagementRow,
  doc: { number: string; link: string; correlationId?: string | null },
): Promise<{ row: EngagementRow; firstOpen: boolean }> {
  const now = new Date();
  const firstOpen = row.firstOpenedAt === null;
  const [updated] = await tx
    .update(documentEngagements)
    .set({
      firstOpenedAt: row.firstOpenedAt ?? now,
      lastOpenedAt: now,
      openCount: sql`${documentEngagements.openCount} + 1`,
      revision: row.revision + 1,
      updatedAt: now,
    })
    .where(eq(documentEngagements.id, row.id))
    .returning();
  const next = updated ?? row;
  if (firstOpen && !next.notifiedFirstOpenAt && next.notifyUserId) {
    const [member] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, next.orgId),
          eq(memberships.userId, next.notifyUserId),
          eq(memberships.status, 'active'),
        ),
      )
      .limit(1);
    if (member) {
      const copy = FIRST_OPEN_COPY[next.subjectType];
      await notify(tx, {
        orgId: next.orgId,
        recipientMembershipId: member.id,
        category: copy.category,
        title: `Your customer opened ${copy.noun} ${doc.number}`,
        body: `${doc.number} was opened from its view link. This is the first recorded open.`,
        link: doc.link,
        subjectType: next.subjectType,
        subjectId: next.subjectId,
        dedupeKey: `document-first-open:${next.id}`,
        channels: ['in_app'],
        correlationId: doc.correlationId ?? null,
      });
      await tx
        .update(documentEngagements)
        .set({ notifiedFirstOpenAt: now })
        .where(eq(documentEngagements.id, next.id));
    }
  }
  return { row: next, firstOpen };
}

/** Records an email call-to-action click (the redirect endpoint). */
export async function recordDocumentClick(tx: Tx, row: EngagementRow): Promise<EngagementRow> {
  const now = new Date();
  const [updated] = await tx
    .update(documentEngagements)
    .set({
      firstClickedAt: row.firstClickedAt ?? now,
      lastClickedAt: now,
      clickCount: sql`${documentEngagements.clickCount} + 1`,
      revision: row.revision + 1,
      updatedAt: now,
    })
    .where(eq(documentEngagements.id, row.id))
    .returning();
  return updated ?? row;
}

/** Stable SHA-256 of the document terms being signed (canonical JSON, change-order pattern). */
export function documentTermsHash(terms: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(terms)).digest('hex');
}

/** Canonical terms hashed for an invoice signature (the change-order attestation pattern). */
export function invoiceTermsHash(
  invoice: {
    number: string;
    recipientName: string | null;
    currency: string;
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
    dueOn: string | null;
  },
  lines: readonly {
    description: string;
    quantity: string;
    unitPriceMinor: number;
    amountMinor: number;
  }[],
) {
  return documentTermsHash({
    kind: 'invoice',
    number: invoice.number,
    recipientName: invoice.recipientName,
    currency: invoice.currency,
    subtotalMinor: invoice.subtotalMinor,
    taxMinor: invoice.taxMinor,
    totalMinor: invoice.totalMinor,
    dueOn: invoice.dueOn,
    lines: lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      amountMinor: l.amountMinor,
    })),
  });
}

export function proposalTermsHash(
  proposal: { number: string; title: string },
  version: {
    versionNumber: number;
    content: unknown;
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
    depositMinor: number | null;
  },
  options: readonly {
    key: string;
    kind: string;
    label: string;
    amountMinor: number;
    isDefault: boolean;
  }[],
) {
  return documentTermsHash({
    kind: 'proposal',
    number: proposal.number,
    title: proposal.title,
    versionNumber: version.versionNumber,
    content: version.content,
    subtotalMinor: version.subtotalMinor,
    taxMinor: version.taxMinor,
    totalMinor: version.totalMinor,
    depositMinor: version.depositMinor,
    options: options.map((o) => ({
      key: o.key,
      kind: o.kind,
      label: o.label,
      amountMinor: o.amountMinor,
      isDefault: o.isDefault,
    })),
  });
}

export function estimateTermsHash(
  estimate: { number: string },
  revision: {
    revisionNumber: number;
    currency: string;
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
    lines: unknown;
    scenarios: unknown;
  },
) {
  return documentTermsHash({
    kind: 'estimate',
    number: estimate.number,
    revisionNumber: revision.revisionNumber,
    currency: revision.currency,
    subtotalMinor: revision.subtotalMinor,
    taxMinor: revision.taxMinor,
    totalMinor: revision.totalMinor,
    lines: revision.lines,
    scenarios: revision.scenarios,
  });
}

export interface SignDocumentInput {
  orgId: string;
  subjectType: EngagementSubjectType;
  subjectId: string;
  subjectVersionId?: string | null;
  signerName: string;
  typedSignature: string;
  /** SHA-256 of the exact terms being signed (documentTermsHash of the subject snapshot). */
  documentSha256: string;
  /** The engagement row to stamp, when signing through a view link or after a link exists. */
  engagement?: EngagementRow | null;
  ipHash?: string | null;
  userAgent?: string | null;
}

/**
 * Records a typed-name signature attestation: a signature envelope + 'signed'/'completed'
 * events (the change-order pattern), and stamps signedAt on the engagement row when one is
 * given. Throws a plain Error with a customer-safe message when the typed name does not
 * match the signer name; callers translate it to their error shape.
 */
export async function signDocument(
  tx: Tx,
  input: SignDocumentInput,
): Promise<{ envelopeId: string; signedAt: Date }> {
  if (!typedSignatureMatches(input.signerName, input.typedSignature)) {
    throw new Error('The typed signature must match the signer name exactly.');
  }
  const signedAt = new Date();
  const [envelope] = await tx
    .insert(signatureEnvelopes)
    .values({
      orgId: input.orgId,
      proposalVersionId: input.subjectType === 'proposal' ? (input.subjectVersionId ?? null) : null,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      provider: 'internal',
      status: 'completed',
      documentSha256: input.documentSha256,
      signers: [
        { name: input.signerName, role: 'customer', order: 1, signedAt: signedAt.toISOString() },
      ],
      completedAt: signedAt,
    })
    .returning();
  if (!envelope) throw new Error('signature envelope insert failed');
  await tx.insert(signatureEvents).values({
    orgId: input.orgId,
    envelopeId: envelope.id,
    eventType: 'signed',
    signerRef: input.signerName,
    ipHash: input.ipHash ?? null,
    userAgent: input.userAgent ?? null,
    documentSha256: input.documentSha256,
    data: { method: 'typed_name_attestation', consent: true },
  });
  await tx.insert(signatureEvents).values({
    orgId: input.orgId,
    envelopeId: envelope.id,
    eventType: 'completed',
    documentSha256: input.documentSha256,
  });
  if (input.engagement) {
    await tx
      .update(documentEngagements)
      .set({
        signedAt,
        signerName: input.signerName,
        documentSha256: input.documentSha256,
        envelopeId: envelope.id,
        revision: input.engagement.revision + 1,
        updatedAt: signedAt,
      })
      .where(eq(documentEngagements.id, input.engagement.id));
  }
  return { envelopeId: envelope.id, signedAt };
}
