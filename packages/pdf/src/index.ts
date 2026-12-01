// @fieldline/pdf: @react-pdf/renderer templates (roof report, curb estimate, proposal, invoice,
// signature certificate). Every document renders deterministically from a snapshot JSON object.
export * from './snapshots';
export * from './format';
export { collectText } from './text';
export { renderRasterPlanSheet } from './render-raster-plan';
export { renderCadPlanSheet } from './render-cad-plan';
export {
  PDF_TEMPLATES_VERSION,
  canonicalJson,
  countPages,
  documentFor,
  renderToBuffer,
  sha256Hex,
  type RenderedPdf,
} from './render';
export { RoofReportDocument, structureTotals, type RoofTotals } from './templates/roof-report';
export {
  RoofInspectionDocument,
  inspectionTotals,
  type InspectionTotals,
} from './templates/inspection-report';
export { LandReportDocument } from './templates/land-report';
export { BidPackageDocument } from './templates/bid-package';
export { ProgressBillingDocument } from './templates/progress-billing';
export { BudgetLedgerDocument } from './templates/budget-ledger';
export { MapPlanSheetDocument } from './templates/map-plan-sheet';
export { ConceptSitePlanDocument } from './templates/concept-site-plan';
export { PitchDeckDocument } from './templates/pitch-deck';
export {
  CurbEstimateDocument,
  GATE_LABEL,
  InvoiceDocument,
  ProposalDocument,
  SignatureCertificateDocument,
  gatesClear,
} from './templates/business';
