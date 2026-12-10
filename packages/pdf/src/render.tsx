import { renderToBuffer as reactPdfRenderToBuffer, type DocumentProps } from '@react-pdf/renderer';
import { createHash } from 'node:crypto';
import type { ReactElement } from 'react';
import { registerFonts } from './layout';
import type { AnySnapshot } from './snapshots';
import {
  CurbEstimateDocument,
  InvoiceDocument,
  ProposalDocument,
  SignatureCertificateDocument,
} from './templates/business';
import { RoofInspectionDocument } from './templates/inspection-report';
import { LandReportDocument } from './templates/land-report';
import { BidPackageDocument } from './templates/bid-package';
import { ProgressBillingDocument } from './templates/progress-billing';
import { TakeoffMarkupDocument } from './templates/takeoff-markup';
import { RoofReportDocument } from './templates/roof-report';
import { MapPlanSheetDocument } from './templates/map-plan-sheet';
import { ConceptSitePlanDocument } from './templates/concept-site-plan';
import { PitchDeckDocument } from './templates/pitch-deck';
import { JobsiteMediaPackageDocument } from './templates/jobsite-media-package';
import { SalesContractDraftDocument } from './templates/sales-contract-draft';
import { BudgetLedgerDocument } from './templates/budget-ledger';
import { DispatchWorkOrderDocument } from './templates/dispatch-work-order';

/** Recorded with every generated document so a PDF can be traced to the template that made it. */
export const PDF_TEMPLATES_VERSION = '0.1.0';

/** Builds the react-pdf element tree for a snapshot. */
export function documentFor(snapshot: AnySnapshot): ReactElement<DocumentProps> {
  return buildDocument(snapshot) as ReactElement<DocumentProps>;
}

function buildDocument(snapshot: AnySnapshot): ReactElement {
  registerFonts();
  switch (snapshot.kind) {
    case 'roof_report':
      return <RoofReportDocument snapshot={snapshot} />;
    case 'curb_estimate':
      return <CurbEstimateDocument snapshot={snapshot} />;
    case 'proposal':
      return <ProposalDocument snapshot={snapshot} />;
    case 'sales_contract_draft':
      return <SalesContractDraftDocument snapshot={snapshot} />;
    case 'invoice':
      return <InvoiceDocument snapshot={snapshot} />;
    case 'signature_certificate':
      return <SignatureCertificateDocument snapshot={snapshot} />;
    case 'roof_inspection':
      return <RoofInspectionDocument snapshot={snapshot} />;
    case 'land_report':
      return <LandReportDocument snapshot={snapshot} />;
    case 'bid_package':
      return <BidPackageDocument snapshot={snapshot} />;
    case 'progress_billing':
      return <ProgressBillingDocument snapshot={snapshot} />;
    case 'takeoff_markup':
      return <TakeoffMarkupDocument snapshot={snapshot} />;
    case 'map_plan_sheet':
      return <MapPlanSheetDocument snapshot={snapshot} />;
    case 'concept_site_plan':
      return <ConceptSitePlanDocument snapshot={snapshot} />;
    case 'pitch_deck':
      return <PitchDeckDocument snapshot={snapshot} />;
    case 'jobsite_media_package':
      return <JobsiteMediaPackageDocument snapshot={snapshot} />;
    case 'budget_ledger':
      return <BudgetLedgerDocument snapshot={snapshot} />;
    case 'dispatch_work_order':
      return <DispatchWorkOrderDocument snapshot={snapshot} />;
  }
}

/** JSON with object keys sorted recursively, so equal snapshots always hash the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : v,
  );
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export interface RenderedPdf {
  buffer: Buffer;
  /** SHA-256 of the exact PDF bytes (store it: RF-036-R). */
  sha256: string;
  /** SHA-256 of the canonical snapshot + template version: identifies the content rendered. */
  contentChecksum: string;
  templateVersion: string;
  pageCount: number;
}

/** Counts page objects in an uncompressed-xref PDF as written by react-pdf (pdfkit). */
export function countPages(buffer: Buffer): number {
  return (buffer.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
}

/**
 * Renders a snapshot to PDF bytes. Output is deterministic for the same snapshot: fonts are
 * embedded from bundled files, ordering is stable, and the PDF creation/modification dates come
 * from `meta.issuedAt` rather than the clock.
 */
export async function renderToBuffer(snapshot: AnySnapshot): Promise<RenderedPdf> {
  const buffer = await reactPdfRenderToBuffer(documentFor(snapshot));
  return {
    buffer,
    sha256: sha256Hex(buffer),
    contentChecksum: sha256Hex(`${PDF_TEMPLATES_VERSION}\n${canonicalJson(snapshot)}`),
    templateVersion: PDF_TEMPLATES_VERSION,
    pageCount: countPages(buffer),
  };
}
