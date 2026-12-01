// Every API path the web shell calls, in one file, typed against @fieldline/contracts. The API's
// auth/orgs/team/me modules are written in parallel from the same contracts; where a contract does
// not exist yet (auth providers, invitation preview, settings envelope) the schema is defined here
// and listed in the web README so the API and contracts owners can adopt or correct it.
import {
  AcceptInvitationRequestSchema,
  AssistantAskRequestSchema,
  AssistantAskResponseSchema,
  HouseModelChatRequestSchema,
  HouseModelChatResponseSchema,
  HouseBriefStatusResponseSchema,
  AssistantHelpResponseSchema,
  AssistantStatusResponseSchema,
  type AssistantAskRequest,
  type HouseModelChatRequest,
  BillListSchema,
  BillSchema,
  CalibratePlanRequestSchema,
  ConnectMailboxResponseSchema,
  CompanyDirectoryResponseSchema,
  ComputeEstimateRequestSchema,
  CreatePlumbingProjectRequestSchema,
  CreateRevisionRequestSchema,
  ConnectionListSchema,
  ConnectionSchema,
  CreateConnectionRequestSchema,
  CreateNetworkInvoiceRequestSchema,
  CreateNetworkProjectRequestSchema,
  CreatePaymentLinkRequestSchema,
  DisputeBillRequestSchema,
  EmailInvoiceRequestSchema,
  DocumentViewLinkSchema,
  IssuedInvoiceListSchema,
  ImportInvoicesRequestSchema,
  ImportInvoicesResponseSchema,
  InvoiceClientListSchema,
  IssuedInvoiceSchema,
  LedgerResponseSchema,
  MailboxListSchema,
  type MailboxProvider,
  type MailboxRef,
  PasswordSignInResponseSchema,
  PasswordStatusSchema,
  type PasswordSignInRequest,
  type PasswordSignUpRequest,
  type SetPasswordRequest,
  NetworkProjectListSchema,
  NetworkProjectSchema,
  PaymentLinkSchema,
  RecordSettlementRequestSchema,
  SendInvoiceRequestSchema,
  CreateInvitationRequestSchema,
  CreateOrganizationRequestSchema,
  CreateUploadRequestSchema,
  CreateUploadResponseSchema,
  DashboardResponseSchema,
  DeleteAccountRequestSchema,
  DeleteAccountResponseSchema,
  InvitationListSchema,
  InvitationSchema,
  MemberListSchema,
  MemberRoleSchema,
  MemberSchema,
  MeResponseSchema,
  MembershipSummarySchema,
  NotificationPreferenceSchema,
  OrganizationSchema,
  OrgSettingsSchema,
  PlanVersionSchema,
  PlumbingEstimateRecordSchema,
  PlumbingProjectDetailSchema,
  PlumbingProjectListSchema,
  PlumbingProjectSchema,
  PlumbingRevisionSchema,
  CreateRoofEstimateRequestSchema,
  CreateRoofMeasurementRequestSchema,
  ReviseRoofMeasurementRequestSchema,
  RoofEstimateListSchema,
  RoofEstimateRecordSchema,
  RoofMeasurementDetailSchema,
  RoofMeasurementListSchema,
  SearchResponseSchema,
  LandImportRequestSchema,
  LandImportResponseSchema,
  LandParseRequestSchema,
  LandParseResponseSchema,
  LandPipelineExportRequestSchema,
  LandPipelineExportResponseSchema,
  LandReportSchema,
  LandScoutStatusSchema,
  LandSearchRequestSchema,
  LandSearchResponseSchema,
  PlanToBidBidPackageRequestSchema,
  PlanToBidBidPackageResponseSchema,
  PlanToBidReadRequestSchema,
  PlanToBidReadResponseSchema,
  PlanAuditResponseSchema,
  PlanToBidStatusResponseSchema,
  LaborRateCreateSchema,
  LaborRateDeleteResponseSchema,
  LaborRateSchema,
  LaborRateUpdateSchema,
  LaborRatesListResponseSchema,
  PlanTakeoffApplyAssemblySchema,
  PlanTakeoffAssembliesListSchema,
  PlanTakeoffAssemblyCreateSchema,
  PlanTakeoffAssemblySchema,
  PlanTakeoffAssemblyUpdateSchema,
  PlanTakeoffCalibrationInputSchema,
  PlanTakeoffExportRequestSchema,
  PlanTakeoffExportResponseSchema,
  PlanTakeoffMeasurementCreateSchema,
  PlanTakeoffMeasurementSchema,
  PlanTakeoffMeasurementUpdateSchema,
  PlanTakeoffOkSchema,
  PlanTakeoffProjectCreateSchema,
  PlanTakeoffProjectDetailSchema,
  PlanTakeoffProjectsListSchema,
  PlanTakeoffProposalsResponseSchema,
  PlanTakeoffSheetSchema,
  PlanImportHouseCreateSchema,
  PlanImportHouseResponseSchema,
  PlanImportSyncRequestSchema,
  PlanImportSyncResponseSchema,
  GovDraftRequestSchema,
  GovDraftResponseSchema,
  ActivateAdCampaignDraftSchema,
  AdCampaignDraftListSchema,
  AdCampaignDraftResultSchema,
  AdCampaignDraftSchema,
  AdLeadIntakeResultSchema,
  AdLeadIntakeSchema,
  AdsExplainRequestSchema,
  AdsExplainResponseSchema,
  AdsLeadsSummarySchema,
  AdsPerformanceSchema,
  AdsRecordStepRequestSchema,
  AdsSetAccountRequestSchema,
  AdsAdAccountsResponseSchema,
  AdsConnectorStatusSchema,
  AdsCreateAccountRequestSchema,
  AdsCreateAccountResultSchema,
  AdsOAuthStartResponseSchema,
  AdsSelectAccountRequestSchema,
  AdsStatusSchema,
  AdsSuggestionsResponseSchema,
  CreateSteelForecastSchema,
  CreateSteelFrameSchema,
  CreateSteelMachineSchema,
  CreateSteelManifestSchema,
  CreateSteelProductionLogSchema,
  SignSteelManifestSchema,
  SteelDashboardSchema,
  SteelForecastListSchema,
  SteelForecastSchema,
  SteelFrameListSchema,
  SteelFrameSchema,
  SteelHouseOverlaySchema,
  SteelJobOptionListSchema,
  SteelMachineListSchema,
  SteelMachineSchema,
  SteelMachineStatusSchema,
  SteelManifestFramesSchema,
  SteelManifestListSchema,
  SteelManifestSchema,
  SteelProductionLogListSchema,
  SteelProductionLogSchema,
  SteelRescheduleApplyResultSchema,
  SteelRescheduleApplySchema,
  SteelReschedulePreviewSchema,
  SteelRescheduleRequestSchema,
  SteelTelemetryResultSchema,
  UpdateSteelFrameSchema,
  UpdateSteelMachineSchema,
  UpdateSteelManifestSchema,
  UpdateSteelProductionLogSchema,
  AddVendorBatchItemsRequestSchema,
  CreateVendorBatchRequestSchema,
  PaymentsRailStatusSchema,
  RemoveVendorBatchItemRequestSchema,
  VendorBatchPayoutResultSchema,
  VendorIntakeConfirmSchema,
  VendorIntakeDetailSchema,
  VendorIntakePreviewSchema,
  VendorIntakeRequestSchema,
  VendorIntakeRunListSchema,
  VendorPaymentBatchDetailSchema,
  VendorPaymentBatchListSchema,
  VendorPaymentDetailSchema,
  VendorPaymentSummaryListSchema,
  CreateDrywallDeliveryRequestSchema,
  CreateDrywallEstimateRequestSchema,
  CreateDrywallReceiptRequestSchema,
  DrywallCompleteResultSchema,
  DrywallDeliveryListSchema,
  DrywallDeliverySchema,
  DrywallEstimateListSchema,
  DrywallEstimateSchema,
  DrywallInventorySchema,
  DrywallReceiptSchema,
  DrywallScheduleTaskOptionListSchema,
  UpdateDrywallDeliveryRequestSchema,
  UpdateDrywallEstimateRequestSchema,
  CreateSopRuleRequestSchema,
  ScheduleQualityJobOptionListSchema,
  ScheduleQualityReportSchema,
  ScheduleSopRuleSchema,
  SopRuleListSchema,
  UpdateSopRuleRequestSchema,
  ApplyChangeOrderResultSchema,
  ApproveBudgetVersionRequestSchema,
  BudgetApprovalResultSchema,
  BudgetExportSchema,
  BudgetLedgerDetailSchema,
  BudgetLedgerListSchema,
  BudgetLedgerSchema,
  BudgetLineSchema,
  CreateBudgetLedgerRequestSchema,
  CreateBudgetLineRequestSchema,
  CreateLedgerChangeOrderRequestSchema,
  CreateLineFromMeasurementRequestSchema,
  LedgerChangeOrderListSchema,
  LedgerChangeOrderSchema,
  LedgerEstimateOptionListSchema,
  LedgerMeasurementOptionListSchema,
  LedgerTrailSchema,
  LedgerViewSchema,
  PlanChangesResultSchema,
  RecomputeBudgetRequestSchema,
  RecomputeBudgetResultSchema,
  UpdateBudgetLineRequestSchema,
  CreateAdCampaignDraftSchema,
  GovOpportunitiesResponseSchema,
  GovRefreshResponseSchema,
  GovStatusResponseSchema,
  type GovDraftRequest,
  type LaborRateCreate,
  type LaborRateUpdate,
  type PlanTakeoffApplyAssembly,
  type PlanTakeoffAssemblyCreate,
  type PlanTakeoffAssemblyUpdate,
  type PlanTakeoffCalibrationInput,
  type PlanTakeoffExportRequest,
  type PlanTakeoffMeasurementCreate,
  type PlanTakeoffMeasurementUpdate,
  type PlanTakeoffProjectCreate,
  type PlanImportHouseCreate,
  type PlanImportSyncRequest,
  type PlanToBidBidPackageRequest,
  type PlanToBidReadRequest,
  SaveBuyBoxRequestSchema,
  SavedBuyBoxSchema,
  type BuyBox,
  type LandCounty,
  type LandImportRequest,
  type LandParseRequest,
  type LandSearchRequest,
  type SaveBuyBoxRequest,
  UpdateMemberRequestSchema,
  UpdateNotificationPreferencesRequestSchema,
  UpdateOrganizationRequestSchema,
} from '@fieldline/contracts';
import { z } from 'zod';
import type { ApiClient } from './api';

/** Settings sections the API versions independently (PUT /v1/orgs/current/settings/:section). */
export type OrgSettingsSection =
  'general' | 'estimating' | 'billing' | 'notifications' | 'onboarding';

export const API_PATHS = {
  authProviders: '/v1/auth/providers',
  authLogin: (provider: string) => `/v1/auth/login/${encodeURIComponent(provider)}`,
  authLogout: '/v1/auth/logout',
  passwordSignIn: '/v1/auth/password/sign-in',
  passwordSignUp: '/v1/auth/password/sign-up',
  password: '/v1/auth/password',
  accountDelete: '/v1/auth/account/delete',
  me: '/v1/me',
  meWorkspace: '/v1/session/active-org',
  meNotificationPreferences: '/v1/notifications/preferences',
  orgs: '/v1/orgs',
  // The API scopes company reads/writes to the session's active workspace (never an id in the path),
  // so `orgId` only guards that the caller switched first; it is not sent.
  org: (_orgId: string) => '/v1/orgs/current',
  orgSettings: (_orgId: string) => '/v1/orgs/current/settings',
  orgSettingsSection: (section: OrgSettingsSection) =>
    `/v1/orgs/current/settings/${encodeURIComponent(section)}`,
  members: '/v1/team/members',
  member: (membershipId: string) => `/v1/team/members/${encodeURIComponent(membershipId)}`,
  invitations: '/v1/team/invitations',
  invitationRevoke: (id: string) => `/v1/team/invitations/${encodeURIComponent(id)}/revoke`,
  transferOwnership: '/v1/team/transfer-ownership',
  /** POST with the token in the body, so the secret never appears in URLs or access logs. */
  invitationPreview: '/v1/invitations/preview',
  invitationAccept: '/v1/invitations/accept',
  dashboard: '/v1/dashboard',
  search: '/v1/search',
  assistantAsk: '/v1/assistant/ask',
  assistantHouseModel: '/v1/assistant/house-model',
  assistantStatus: '/v1/assistant/status',
  assistantHelp: '/v1/assistant/help',
  landScoutStatus: '/v1/land-scout/status',
  landScoutParse: '/v1/land-scout/parse',
  landScoutSearch: '/v1/land-scout/search',
  landScoutPipelineExport: '/v1/land-scout/pipeline-export',
  landScoutBuyBoxes: '/v1/land-scout/buy-boxes',
  landScoutBuyBox: (id: string) => `/v1/land-scout/buy-boxes/${encodeURIComponent(id)}`,
  landScoutImport: '/v1/land-scout/import',
  landScoutReport: '/v1/land-scout/report',
  planToBidStatus: '/v1/plan-to-bid/status',
  homeBriefStatus: '/v1/home/brief/status',
  planToBidRead: '/v1/plan-to-bid/read',
  planToBidAudit: '/v1/plan-to-bid/audit',
  planToBidBidPackage: '/v1/plan-to-bid/bid-package',
  planToBidLaborRates: '/v1/plan-to-bid/labor-rates',
  planToBidLaborRate: (id: string) => `/v1/plan-to-bid/labor-rates/${encodeURIComponent(id)}`,
  planTakeoffProjects: '/v1/plan-to-bid/takeoff/projects',
  planTakeoffProject: (projectId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}`,
  planTakeoffSheetContent: (projectId: string, sheetId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/sheets/${encodeURIComponent(sheetId)}/content`,
  planTakeoffCalibration: (projectId: string, sheetId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/sheets/${encodeURIComponent(sheetId)}/calibration`,
  planTakeoffProposals: (projectId: string, sheetId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/sheets/${encodeURIComponent(sheetId)}/proposals`,
  planTakeoffMeasurements: (projectId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/measurements`,
  planTakeoffMeasurement: (projectId: string, measurementId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/measurements/${encodeURIComponent(measurementId)}`,
  planTakeoffMeasurementAccept: (projectId: string, measurementId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/measurements/${encodeURIComponent(measurementId)}/accept`,
  planTakeoffMeasurementAssembly: (projectId: string, measurementId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/measurements/${encodeURIComponent(measurementId)}/assembly`,
  planTakeoffExport: (projectId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/export`,
  planTakeoffAssemblies: '/v1/plan-to-bid/takeoff/assemblies',
  planTakeoffAssembly: (id: string) => `/v1/plan-to-bid/takeoff/assemblies/${encodeURIComponent(id)}`,
  planImportHouse: (projectId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/import-house`,
  planRoomProposals: (projectId: string, sheetId: string) =>
    `/v1/plan-to-bid/takeoff/projects/${encodeURIComponent(projectId)}/sheets/${encodeURIComponent(sheetId)}/room-proposals`,
  planImportSyncRooms: (houseId: string) =>
    `/v1/studio-houses/${encodeURIComponent(houseId)}/plan-rooms/sync`,
  govOpportunities: '/v1/gov-opportunities',
  govOpportunitiesStatus: '/v1/gov-opportunities/status',
  govOpportunitiesRefresh: '/v1/gov-opportunities/refresh',
  govOpportunitiesDraft: '/v1/gov-opportunities/draft',
  adsStatus: '/v1/ads/status',
  adsConnectionStep: '/v1/ads/connection/step',
  adsConnectionAccount: '/v1/ads/connection/account',
  adsConnectorStatus: '/v1/ads/connector/status',
  adsConnectorStart: '/v1/ads/connector/start',
  adsConnectorDisconnect: '/v1/ads/connector/disconnect',
  adsConnectorAccounts: '/v1/ads/connector/accounts',
  adsConnectorSelectAccount: '/v1/ads/connector/accounts/select',
  adsConnectorCreateAccount: '/v1/ads/connector/accounts/create',
  adsPerformance: '/v1/ads/performance',
  adsSuggestions: '/v1/ads/suggestions',
  adsExplain: '/v1/ads/suggestions/explain',
  adsDrafts: '/v1/ads/drafts',
  adsDraftCreateInMeta: (id: string) => `/v1/ads/drafts/${encodeURIComponent(id)}/create-in-meta`,
  adsDraftActivate: (id: string) => `/v1/ads/drafts/${encodeURIComponent(id)}/activate`,
  adsLeadIntake: '/v1/ads/leads/intake',
  adsLeads: '/v1/ads/leads',
  steelJobs: '/v1/steel-framing/jobs',
  steelFrames: '/v1/steel-framing/frames',
  steelFrame: (id: string) => `/v1/steel-framing/frames/${encodeURIComponent(id)}`,
  steelHouseOverlay: (studioHouseId: string) =>
    `/v1/steel-framing/houses/${encodeURIComponent(studioHouseId)}/overlay`,
  steelDashboard: '/v1/steel-framing/dashboard',
  steelProductionLogs: '/v1/steel-framing/production-logs',
  steelProductionLog: (id: string) => `/v1/steel-framing/production-logs/${encodeURIComponent(id)}`,
  steelReschedulePreview: '/v1/steel-framing/reschedule/preview',
  steelRescheduleApply: '/v1/steel-framing/reschedule/apply',
  steelForecasts: '/v1/steel-framing/forecasts',
  steelForecast: (id: string) => `/v1/steel-framing/forecasts/${encodeURIComponent(id)}`,
  steelManifests: '/v1/steel-framing/manifests',
  steelManifest: (id: string) => `/v1/steel-framing/manifests/${encodeURIComponent(id)}`,
  steelManifestFrames: (id: string) =>
    `/v1/steel-framing/manifests/${encodeURIComponent(id)}/frames`,
  steelManifestSign: (id: string) => `/v1/steel-framing/manifests/${encodeURIComponent(id)}/sign`,
  steelMachines: '/v1/steel-framing/machines',
  steelMachine: (id: string) => `/v1/steel-framing/machines/${encodeURIComponent(id)}`,
  steelMachineStatus: '/v1/steel-framing/machines/status',
  steelMachineTelemetry: (id: string) =>
    `/v1/steel-framing/machines/${encodeURIComponent(id)}/telemetry`,
  vendorIntakePreview: '/v1/vendor-payments/intake/preview',
  vendorIntakeConfirm: '/v1/vendor-payments/intake/confirm',
  vendorIntakes: '/v1/vendor-payments/intakes',
  vendorIntake: (id: string) => `/v1/vendor-payments/intakes/${encodeURIComponent(id)}`,
  vendorBatches: '/v1/vendor-payments/batches',
  vendorBatch: (id: string) => `/v1/vendor-payments/batches/${encodeURIComponent(id)}`,
  vendorBatchItems: (id: string) => `/v1/vendor-payments/batches/${encodeURIComponent(id)}/items`,
  vendorBatchItemsRemove: (id: string) =>
    `/v1/vendor-payments/batches/${encodeURIComponent(id)}/items/remove`,
  vendorBatchApprove: (id: string) => `/v1/vendor-payments/batches/${encodeURIComponent(id)}/approve`,
  vendorBatchRecord: (id: string) => `/v1/vendor-payments/batches/${encodeURIComponent(id)}/record`,
  vendorBatchCancel: (id: string) => `/v1/vendor-payments/batches/${encodeURIComponent(id)}/cancel`,
  vendorBatchPayout: (id: string) => `/v1/vendor-payments/batches/${encodeURIComponent(id)}/payout`,
  vendorPaymentVendors: '/v1/vendor-payments/vendors',
  vendorPaymentDetail: (vendorName: string) =>
    `/v1/vendor-payments/vendor-detail?vendorName=${encodeURIComponent(vendorName)}`,
  paymentsRailStatus: '/v1/integrations/payments-rail/status',
  drywallEstimates: '/v1/drywall/estimates',
  drywallEstimate: (id: string) => `/v1/drywall/estimates/${encodeURIComponent(id)}`,
  drywallEstimateApprove: (id: string) =>
    `/v1/drywall/estimates/${encodeURIComponent(id)}/approve`,
  drywallEstimateComplete: (id: string) =>
    `/v1/drywall/estimates/${encodeURIComponent(id)}/complete`,
  drywallInventory: (id: string) =>
    `/v1/drywall/estimates/${encodeURIComponent(id)}/inventory`,
  drywallReceipts: (id: string) =>
    `/v1/drywall/estimates/${encodeURIComponent(id)}/receipts`,
  drywallScheduleTasks: (id: string) =>
    `/v1/drywall/estimates/${encodeURIComponent(id)}/schedule-tasks`,
  drywallDeliveries: (id: string) =>
    `/v1/drywall/estimates/${encodeURIComponent(id)}/deliveries`,
  drywallDelivery: (id: string) => `/v1/drywall/deliveries/${encodeURIComponent(id)}`,
  scheduleQualityJobs: '/v1/pm/schedule/quality-jobs',
  scheduleQualityReport: (jobId: string) =>
    `/v1/pm/jobs/${encodeURIComponent(jobId)}/schedule/quality-report`,
  sopRules: '/v1/pm/schedule/sop-rules',
  budgetLedgers: '/v1/ledger/ledgers',
  budgetLedger: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}`,
  budgetLedgerView: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/view`,
  budgetLedgerLines: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/lines`,
  budgetLedgerLineFromMeasurement: (id: string) =>
    `/v1/ledger/ledgers/${encodeURIComponent(id)}/lines/from-measurement`,
  budgetLine: (id: string) => `/v1/ledger/lines/${encodeURIComponent(id)}`,
  budgetLedgerSubmit: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/submit`,
  budgetLedgerWithdraw: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/withdraw`,
  budgetLedgerApprove: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/approve`,
  budgetLedgerChangeOrders: (id: string) =>
    `/v1/ledger/ledgers/${encodeURIComponent(id)}/change-orders`,
  budgetLedgerApplyChangeOrder: (id: string, coId: string) =>
    `/v1/ledger/ledgers/${encodeURIComponent(id)}/change-orders/${encodeURIComponent(coId)}/apply`,
  budgetLedgerPlanChanges: (id: string) =>
    `/v1/ledger/ledgers/${encodeURIComponent(id)}/plan-changes`,
  budgetLedgerRecompute: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/recompute`,
  budgetLedgerExport: (id: string, versionId: string) =>
    `/v1/ledger/ledgers/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/export`,
  budgetLedgerTrail: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/trail`,
  budgetLedgerEstimates: (jobId: string) => `/v1/ledger/jobs/${encodeURIComponent(jobId)}/estimates`,
  budgetLedgerMeasurements: (id: string) => `/v1/ledger/ledgers/${encodeURIComponent(id)}/measurements`,
  sopRule: (id: string) => `/v1/pm/schedule/sop-rules/${encodeURIComponent(id)}`,
  mediaUploads: '/v1/media/uploads',

  // cross-company network (workstreams 06-09)
  directory: '/v1/network/directory',
  networkListing: '/v1/network/listing',
  connections: '/v1/network/connections',
  connectionAccept: (id: string) => `/v1/network/connections/${encodeURIComponent(id)}/accept`,
  connectionDecline: (id: string) => `/v1/network/connections/${encodeURIComponent(id)}/decline`,
  connectionRevoke: (id: string) => `/v1/network/connections/${encodeURIComponent(id)}/revoke`,
  networkProjects: '/v1/network/projects',
  roofMeasurements: '/v1/roof/measurements',
  roofMeasurement: (id: string) => `/v1/roof/measurements/${encodeURIComponent(id)}`,
  roofMeasurementRevisions: (id: string) =>
    `/v1/roof/measurements/${encodeURIComponent(id)}/revisions`,
  roofMeasurementApprove: (id: string) => `/v1/roof/measurements/${encodeURIComponent(id)}/approve`,
  roofMeasurementEstimates: (id: string) =>
    `/v1/roof/measurements/${encodeURIComponent(id)}/estimates`,
  plumbingProjects: '/v1/plumbing/projects',
  plumbingProject: (id: string) => `/v1/plumbing/projects/${encodeURIComponent(id)}`,
  plumbingPlan: (id: string) => `/v1/plumbing/projects/${encodeURIComponent(id)}/plan`,
  plumbingRevisions: (id: string) => `/v1/plumbing/projects/${encodeURIComponent(id)}/revisions`,
  plumbingEstimates: (id: string) => `/v1/plumbing/projects/${encodeURIComponent(id)}/estimates`,
  plumbingEstimateApprove: (id: string, estimateId: string) =>
    `/v1/plumbing/projects/${encodeURIComponent(id)}/estimates/${encodeURIComponent(estimateId)}/approve`,
  invoices: '/v1/invoices',
  invoice: (id: string) => `/v1/invoices/${encodeURIComponent(id)}`,
  invoiceSend: (id: string) => `/v1/invoices/${encodeURIComponent(id)}/send`,
  invoiceEmail: (id: string) => `/v1/invoices/${encodeURIComponent(id)}/email`,
  invoiceViewLink: (id: string) => `/v1/invoices/${encodeURIComponent(id)}/view-link`,
  proposalViewLink: (id: string) => `/v1/proposals/${encodeURIComponent(id)}/view-link`,
  estimateViewLink: (id: string) => `/v1/estimates/${encodeURIComponent(id)}/view-link`,
  documentLinkRevoke: (id: string) => `/v1/document-links/${encodeURIComponent(id)}/revoke`,
  invoiceSign: (id: string) => `/v1/invoices/${encodeURIComponent(id)}/sign`,
  estimateSign: (id: string) => `/v1/estimates/${encodeURIComponent(id)}/sign`,
  mailboxes: '/v1/mailboxes',
  mailboxConnect: '/v1/mailboxes/connect',
  mailboxConfirm: '/v1/mailboxes/confirm',
  mailboxDefault: '/v1/mailboxes/default',
  mailbox: (mailbox: string) => `/v1/mailboxes/${encodeURIComponent(mailbox)}`,
  bills: '/v1/bills',
  bill: (id: string) => `/v1/bills/${encodeURIComponent(id)}`,
  billView: (id: string) => `/v1/bills/${encodeURIComponent(id)}/view`,
  billApprove: (id: string) => `/v1/bills/${encodeURIComponent(id)}/approve`,
  billDispute: (id: string) => `/v1/bills/${encodeURIComponent(id)}/dispute`,
  billPaymentLink: (id: string) => `/v1/bills/${encodeURIComponent(id)}/payment-link`,
  billSettle: (id: string) => `/v1/bills/${encodeURIComponent(id)}/settle`,
  ledger: '/v1/ledger',
} as const;

// ---------------------------------------------------------------- schemas not yet in contracts
/** GET /v1/auth/providers. Proposed contract (no AuthProvider DTO exists in contracts yet). */
export const AuthProviderSchema = z
  .object({
    // API provider IDs differ from persisted identity-provider names (dev vs dev_idp).
    id: z.enum(['microsoft', 'google', 'dev']),
    label: z.string(),
    /** Where the browser goes to start the OIDC flow; defaults to API_PATHS.authLogin(id). */
    loginUrl: z.string().optional(),
    /** Dev-only providers (the local stand-in IdP) must be visibly labelled. */
    development: z.boolean().optional(),
    /** API field names: whether the provider is configured, and whether it is dev-only. */
    available: z.boolean().optional(),
    developmentOnly: z.boolean().optional(),
  })
  .transform(({ available, developmentOnly, ...p }) => ({
    ...p,
    development: p.development ?? developmentOnly,
    available: available ?? true,
  }));
export type AuthProvider = z.output<typeof AuthProviderSchema>;
/** Unconfigured providers are dropped: a button that cannot sign in would be a dead end. */
export const AuthProvidersResponseSchema = z
  .object({ providers: z.array(AuthProviderSchema) })
  .transform((r) => ({ providers: r.providers.filter((p) => p.available) }));

/** GET /v1/invitations/:token: what the invitee may see before accepting. Proposed contract. */
export const InvitationPreviewSchema = z.object({
  orgDisplayName: z.string(),
  role: MemberRoleSchema,
  status: InvitationSchema.shape.status,
  expiresAt: z.string(),
  invitedByName: z.string().nullable().optional(),
});
export type InvitationPreview = z.infer<typeof InvitationPreviewSchema>;

export const NotificationPreferencesResponseSchema = z.object({
  preferences: z.array(NotificationPreferenceSchema),
});

export type CreateOrganizationInput = z.input<typeof CreateOrganizationRequestSchema>;
export type UpdateOrganizationInput = z.input<typeof UpdateOrganizationRequestSchema>;
export type UpdateMemberInput = z.input<typeof UpdateMemberRequestSchema>;
export type CreateInvitationInput = z.input<typeof CreateInvitationRequestSchema>;
export type CreateUploadInput = z.input<typeof CreateUploadRequestSchema>;
export type NotificationPreference = z.infer<typeof NotificationPreferenceSchema>;

/** Sorts sign-in providers: Microsoft first (owner decision), dev-only providers last. */
export function orderProviders(providers: readonly AuthProvider[]): AuthProvider[] {
  const rank = (p: AuthProvider) => (p.id === 'microsoft' ? 0 : p.development ? 2 : 1);
  return [...providers].sort((a, b) => rank(a) - rank(b));
}

export function createEndpoints(api: ApiClient) {
  return {
    authProviders: () => api.get(API_PATHS.authProviders, { schema: AuthProvidersResponseSchema }),
    logout: () => api.post(API_PATHS.authLogout),
    passwordSignIn: (input: PasswordSignInRequest) =>
      api.post(API_PATHS.passwordSignIn, input, { schema: PasswordSignInResponseSchema }),
    passwordSignUp: (input: PasswordSignUpRequest) =>
      api.post(API_PATHS.passwordSignUp, input, { schema: PasswordSignInResponseSchema }),
    passwordStatus: () => api.get(API_PATHS.password, { schema: PasswordStatusSchema }),
    setPassword: (input: SetPasswordRequest) =>
      api.put(API_PATHS.password, input, { schema: PasswordStatusSchema }),
    /** Delete your own account. The server requires the typed DELETE confirmation. */
    deleteAccount: () =>
      api.post(
        API_PATHS.accountDelete,
        DeleteAccountRequestSchema.parse({ confirm: 'DELETE' }),
        { schema: DeleteAccountResponseSchema },
      ),
    me: () => api.get(API_PATHS.me, { schema: MeResponseSchema }),
    switchWorkspace: (orgId: string) =>
      api.post(API_PATHS.meWorkspace, { orgId }, { schema: MeResponseSchema }),

    createOrganization: (input: CreateOrganizationInput, idempotencyKey: string) =>
      api.post(API_PATHS.orgs, CreateOrganizationRequestSchema.parse(input), {
        schema: OrganizationSchema,
        idempotencyKey,
      }),
    organization: (orgId: string) => api.get(API_PATHS.org(orgId), { schema: OrganizationSchema }),
    updateOrganization: (orgId: string, input: UpdateOrganizationInput, revision: number) =>
      api.patch(API_PATHS.org(orgId), UpdateOrganizationRequestSchema.parse(input), {
        schema: OrganizationSchema,
        ifMatch: revision,
      }),
    orgSettings: (orgId: string) =>
      api.get(API_PATHS.orgSettings(orgId), { schema: OrgSettingsSchema }),
    /** Settings are versioned server-side (PLT-014 R): each save creates a new revision. */
    saveOrgSettings: (
      section: OrgSettingsSection,
      settings: Record<string, unknown>,
      changeReason: string,
      revisionNumber?: number,
    ) =>
      api.put(
        API_PATHS.orgSettingsSection(section),
        { settings, changeReason },
        { schema: OrgSettingsSchema, ifMatch: revisionNumber },
      ),

    members: () => api.get(API_PATHS.members, { schema: MemberListSchema, query: { limit: 100 } }),
    updateMember: (membershipId: string, input: UpdateMemberInput, revision: number) =>
      api.patch(API_PATHS.member(membershipId), UpdateMemberRequestSchema.parse(input), {
        schema: MemberSchema,
        ifMatch: revision,
      }),
    invitations: () =>
      api.get(API_PATHS.invitations, { schema: InvitationListSchema, query: { limit: 100 } }),
    createInvitation: (input: CreateInvitationInput, idempotencyKey: string) =>
      api.post(API_PATHS.invitations, CreateInvitationRequestSchema.parse(input), {
        schema: InvitationSchema,
        idempotencyKey,
      }),
    revokeInvitation: (invitationId: string) =>
      api.post(API_PATHS.invitationRevoke(invitationId), undefined, { schema: InvitationSchema }),
    transferOwnership: (toMembershipId: string, idempotencyKey: string) =>
      api.post(API_PATHS.transferOwnership, { toMembershipId }, { idempotencyKey }),

    invitationPreview: (token: string) =>
      api.post(API_PATHS.invitationPreview, AcceptInvitationRequestSchema.parse({ token }), {
        schema: InvitationPreviewSchema,
      }),
    acceptInvitation: (token: string, idempotencyKey: string) =>
      api.post(API_PATHS.invitationAccept, AcceptInvitationRequestSchema.parse({ token }), {
        schema: MembershipSummarySchema,
        idempotencyKey,
      }),

    dashboard: () => api.get(API_PATHS.dashboard, { schema: DashboardResponseSchema }),
    search: (q: string, signal?: AbortSignal) =>
      api.get(API_PATHS.search, { schema: SearchResponseSchema, query: { q, limit: 20 }, signal }),

    assistantAsk: (input: AssistantAskRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.assistantAsk, AssistantAskRequestSchema.parse(input), {
        schema: AssistantAskResponseSchema,
        signal,
      }),
    houseModelChat: (input: HouseModelChatRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.assistantHouseModel, HouseModelChatRequestSchema.parse(input), {
        schema: HouseModelChatResponseSchema,
        signal,
      }),
    assistantStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.assistantStatus, { schema: AssistantStatusResponseSchema, signal }),
    assistantHelp: (q: string, tool?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.assistantHelp, {
        schema: AssistantHelpResponseSchema,
        query: { q, ...(tool ? { tool } : {}) },
        signal,
      }),

    landScoutStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.landScoutStatus, { schema: LandScoutStatusSchema, signal }),
    landScoutParse: (input: LandParseRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.landScoutParse, LandParseRequestSchema.parse(input), {
        schema: LandParseResponseSchema,
        signal,
      }),
    landScoutSearch: (input: LandSearchRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.landScoutSearch, LandSearchRequestSchema.parse(input), {
        schema: LandSearchResponseSchema,
        signal,
      }),
    landScoutPipelineExport: (input: LandSearchRequest, signal?: AbortSignal) =>
      api.post(
        API_PATHS.landScoutPipelineExport,
        LandPipelineExportRequestSchema.parse(input),
        {
          schema: LandPipelineExportResponseSchema,
          signal,
        },
      ),
    landScoutBuyBoxes: (signal?: AbortSignal) =>
      api.get(API_PATHS.landScoutBuyBoxes, {
        schema: z.object({ items: z.array(SavedBuyBoxSchema) }),
        signal,
      }),
    landScoutSaveBuyBox: (input: SaveBuyBoxRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.landScoutBuyBoxes, SaveBuyBoxRequestSchema.parse(input), {
        schema: SavedBuyBoxSchema,
        signal,
      }),
    landScoutDeleteBuyBox: (id: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.landScoutBuyBox(id), {
        schema: z.object({ ok: z.boolean() }),
        signal,
      }),
    landScoutImport: (input: LandImportRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.landScoutImport, LandImportRequestSchema.parse(input), {
        schema: LandImportResponseSchema,
        signal,
      }),
    landScoutReport: (
      county: LandCounty,
      parcelId: string,
      buyBox: BuyBox,
      signal?: AbortSignal,
    ) =>
      api.get(API_PATHS.landScoutReport, {
        schema: LandReportSchema,
        query: { county, parcelId, buyBox: JSON.stringify(buyBox) },
        signal,
      }),

    planToBidStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.planToBidStatus, { schema: PlanToBidStatusResponseSchema, signal }),
    homeBriefStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.homeBriefStatus, { schema: HouseBriefStatusResponseSchema, signal }),

    planToBidRead: (input: PlanToBidReadRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.planToBidRead, PlanToBidReadRequestSchema.parse(input), {
        schema: PlanToBidReadResponseSchema,
        signal,
      }),

    planToBidAudit: (input: PlanToBidReadRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.planToBidAudit, PlanToBidReadRequestSchema.parse(input), {
        schema: PlanAuditResponseSchema,
        signal,
      }),

    planToBidBidPackage: (input: PlanToBidBidPackageRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.planToBidBidPackage, PlanToBidBidPackageRequestSchema.parse(input), {
        schema: PlanToBidBidPackageResponseSchema,
        signal,
      }),

    planToBidLaborRates: (signal?: AbortSignal) =>
      api.get(API_PATHS.planToBidLaborRates, { schema: LaborRatesListResponseSchema, signal }),

    planToBidCreateLaborRate: (input: LaborRateCreate, signal?: AbortSignal) =>
      api.post(API_PATHS.planToBidLaborRates, LaborRateCreateSchema.parse(input), {
        schema: LaborRateSchema,
        signal,
      }),

    planToBidUpdateLaborRate: (id: string, input: LaborRateUpdate, signal?: AbortSignal) =>
      api.patch(API_PATHS.planToBidLaborRate(id), LaborRateUpdateSchema.parse(input), {
        schema: LaborRateSchema,
        signal,
      }),

    planToBidDeleteLaborRate: (id: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.planToBidLaborRate(id), {
        schema: LaborRateDeleteResponseSchema,
        signal,
      }),

    planTakeoffProjects: (signal?: AbortSignal) =>
      api.get(API_PATHS.planTakeoffProjects, { schema: PlanTakeoffProjectsListSchema, signal }),

    planTakeoffCreateProject: (input: PlanTakeoffProjectCreate, signal?: AbortSignal) =>
      api.post(API_PATHS.planTakeoffProjects, PlanTakeoffProjectCreateSchema.parse(input), {
        schema: PlanTakeoffProjectDetailSchema,
        signal,
      }),

    planTakeoffProject: (projectId: string, signal?: AbortSignal) =>
      api.get(API_PATHS.planTakeoffProject(projectId), {
        schema: PlanTakeoffProjectDetailSchema,
        signal,
      }),

    planTakeoffDeleteProject: (projectId: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.planTakeoffProject(projectId), {
        schema: PlanTakeoffOkSchema,
        signal,
      }),

    planTakeoffCalibrate: (
      projectId: string,
      sheetId: string,
      input: PlanTakeoffCalibrationInput,
      signal?: AbortSignal,
    ) =>
      api.post(
        API_PATHS.planTakeoffCalibration(projectId, sheetId),
        PlanTakeoffCalibrationInputSchema.parse(input),
        { schema: PlanTakeoffSheetSchema, signal },
      ),

    planTakeoffCreateMeasurement: (
      projectId: string,
      input: PlanTakeoffMeasurementCreate,
      signal?: AbortSignal,
    ) =>
      api.post(API_PATHS.planTakeoffMeasurements(projectId), PlanTakeoffMeasurementCreateSchema.parse(input), {
        schema: PlanTakeoffMeasurementSchema,
        signal,
      }),

    planTakeoffUpdateMeasurement: (
      projectId: string,
      measurementId: string,
      input: PlanTakeoffMeasurementUpdate,
      signal?: AbortSignal,
    ) =>
      api.patch(
        API_PATHS.planTakeoffMeasurement(projectId, measurementId),
        PlanTakeoffMeasurementUpdateSchema.parse(input),
        { schema: PlanTakeoffMeasurementSchema, signal },
      ),

    planTakeoffDeleteMeasurement: (projectId: string, measurementId: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.planTakeoffMeasurement(projectId, measurementId), {
        schema: PlanTakeoffOkSchema,
        signal,
      }),

    planTakeoffAcceptMeasurement: (projectId: string, measurementId: string, signal?: AbortSignal) =>
      api.post(API_PATHS.planTakeoffMeasurementAccept(projectId, measurementId), {}, {
        schema: PlanTakeoffMeasurementSchema,
        signal,
      }),

    planTakeoffApplyAssembly: (
      projectId: string,
      measurementId: string,
      input: PlanTakeoffApplyAssembly,
      signal?: AbortSignal,
    ) =>
      api.post(
        API_PATHS.planTakeoffMeasurementAssembly(projectId, measurementId),
        PlanTakeoffApplyAssemblySchema.parse(input),
        { schema: PlanTakeoffMeasurementSchema, signal },
      ),

    planTakeoffExport: (projectId: string, input: PlanTakeoffExportRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.planTakeoffExport(projectId), PlanTakeoffExportRequestSchema.parse(input), {
        schema: PlanTakeoffExportResponseSchema,
        signal,
      }),

    planTakeoffProposals: (projectId: string, sheetId: string, signal?: AbortSignal) =>
      api.post(API_PATHS.planTakeoffProposals(projectId, sheetId), {}, {
        schema: PlanTakeoffProposalsResponseSchema,
        signal,
      }),

    planTakeoffAssemblies: (signal?: AbortSignal) =>
      api.get(API_PATHS.planTakeoffAssemblies, { schema: PlanTakeoffAssembliesListSchema, signal }),

    planTakeoffCreateAssembly: (input: PlanTakeoffAssemblyCreate, signal?: AbortSignal) =>
      api.post(API_PATHS.planTakeoffAssemblies, PlanTakeoffAssemblyCreateSchema.parse(input), {
        schema: PlanTakeoffAssemblySchema,
        signal,
      }),

    planTakeoffUpdateAssembly: (id: string, input: PlanTakeoffAssemblyUpdate, signal?: AbortSignal) =>
      api.patch(API_PATHS.planTakeoffAssembly(id), PlanTakeoffAssemblyUpdateSchema.parse(input), {
        schema: PlanTakeoffAssemblySchema,
        signal,
      }),

    planTakeoffDeleteAssembly: (id: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.planTakeoffAssembly(id), { schema: PlanTakeoffOkSchema, signal }),

    planImportHouse: (projectId: string, input: PlanImportHouseCreate, signal?: AbortSignal) =>
      api.post(API_PATHS.planImportHouse(projectId), PlanImportHouseCreateSchema.parse(input), {
        schema: PlanImportHouseResponseSchema,
        signal,
      }),

    planRoomProposals: (projectId: string, sheetId: string, signal?: AbortSignal) =>
      api.post(API_PATHS.planRoomProposals(projectId, sheetId), {}, {
        schema: PlanTakeoffProposalsResponseSchema,
        signal,
      }),

    planImportSyncRooms: (houseId: string, input: PlanImportSyncRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.planImportSyncRooms(houseId), PlanImportSyncRequestSchema.parse(input), {
        schema: PlanImportSyncResponseSchema,
        signal,
      }),

    govOpportunitiesStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.govOpportunitiesStatus, { schema: GovStatusResponseSchema, signal }),

    govOpportunities: (
      query: { trade: string; company?: string; city?: string },
      signal?: AbortSignal,
    ) =>
      api.get(API_PATHS.govOpportunities, {
        schema: GovOpportunitiesResponseSchema,
        query,
        signal,
      }),

    govOpportunitiesRefresh: (signal?: AbortSignal) =>
      api.post(API_PATHS.govOpportunitiesRefresh, {}, { schema: GovRefreshResponseSchema, signal }),

    govOpportunitiesDraft: (input: GovDraftRequest, signal?: AbortSignal) =>
      api.post(API_PATHS.govOpportunitiesDraft, GovDraftRequestSchema.parse(input), {
        schema: GovDraftResponseSchema,
        signal,
      }),

    adsStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.adsStatus, { schema: AdsStatusSchema, signal }),

    adsRecordStep: (step: 'facebook_linked' | 'consent_approved', signal?: AbortSignal) =>
      api.post(API_PATHS.adsConnectionStep, AdsRecordStepRequestSchema.parse({ step }), {
        schema: AdsStatusSchema,
        signal,
      }),

    adsSetAccount: (
      input: { adAccountId: string; adAccountName?: string },
      signal?: AbortSignal,
    ) =>
      api.post(API_PATHS.adsConnectionAccount, AdsSetAccountRequestSchema.parse(input), {
        schema: AdsStatusSchema,
        signal,
      }),

    adsConnectorStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.adsConnectorStatus, { schema: AdsConnectorStatusSchema, signal }),

    adsConnectorStart: (signal?: AbortSignal) =>
      api.post(API_PATHS.adsConnectorStart, undefined, {
        schema: AdsOAuthStartResponseSchema,
        signal,
      }),

    adsConnectorDisconnect: (signal?: AbortSignal) =>
      api.post(API_PATHS.adsConnectorDisconnect, undefined, {
        schema: AdsConnectorStatusSchema,
        signal,
      }),

    adsConnectorAccounts: (signal?: AbortSignal) =>
      api.get(API_PATHS.adsConnectorAccounts, { schema: AdsAdAccountsResponseSchema, signal }),

    adsConnectorSelectAccount: (adAccountId: string, signal?: AbortSignal) =>
      api.post(API_PATHS.adsConnectorSelectAccount, AdsSelectAccountRequestSchema.parse({ adAccountId }), {
        schema: AdsConnectorStatusSchema,
        signal,
      }),

    adsConnectorCreateAccount: (
      input: { businessName: string; currency: string; timezone: string },
      signal?: AbortSignal,
    ) =>
      api.post(API_PATHS.adsConnectorCreateAccount, AdsCreateAccountRequestSchema.parse(input), {
        schema: AdsCreateAccountResultSchema,
        signal,
      }),

    adsPerformance: (signal?: AbortSignal) =>
      api.get(API_PATHS.adsPerformance, { schema: AdsPerformanceSchema, signal }),

    adsSuggestions: (signal?: AbortSignal) =>
      api.get(API_PATHS.adsSuggestions, { schema: AdsSuggestionsResponseSchema, signal }),

    adsExplain: (suggestionId: string, signal?: AbortSignal) =>
      api.post(API_PATHS.adsExplain, AdsExplainRequestSchema.parse({ suggestionId }), {
        schema: AdsExplainResponseSchema,
        signal,
      }),

    adsDrafts: (signal?: AbortSignal) =>
      api.get(API_PATHS.adsDrafts, { schema: AdCampaignDraftListSchema, signal }),

    adsCreateDraft: (
      input: {
        name: string;
        objective?: string;
        dailyBudgetMinor?: number | null;
        targetZips?: string[];
        suggestionKind?:
          | 'storm_response'
          | 'lead_source_mix'
          | 'permit_pipeline'
          | 'meta_opportunity_score'
          | null;
      },
      signal?: AbortSignal,
    ) =>
      api.post(API_PATHS.adsDrafts, CreateAdCampaignDraftSchema.parse(input), {
        schema: AdCampaignDraftSchema,
        signal,
      }),

    adsCreateDraftInMeta: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.adsDraftCreateInMeta(id), {}, { schema: AdCampaignDraftResultSchema, signal }),

    adsActivateDraft: (id: string, dailyBudgetMinor: number, signal?: AbortSignal) =>
      api.post(
        API_PATHS.adsDraftActivate(id),
        ActivateAdCampaignDraftSchema.parse({ confirm: true, dailyBudgetMinor }),
        { schema: AdCampaignDraftResultSchema, signal },
      ),

    adsLeadIntake: (
      input: {
        name: string;
        email?: string;
        phone?: string;
        contactMethod?: 'none' | 'email' | 'phone';
        inboundEventId?: string;
        campaignName?: string;
      },
      signal?: AbortSignal,
    ) =>
      api.post(API_PATHS.adsLeadIntake, AdLeadIntakeSchema.parse(input), {
        schema: AdLeadIntakeResultSchema,
        signal,
      }),

    adsLeads: (signal?: AbortSignal) =>
      api.get(API_PATHS.adsLeads, { schema: AdsLeadsSummarySchema, signal }),

    steelJobs: (signal?: AbortSignal) =>
      api.get(API_PATHS.steelJobs, { schema: SteelJobOptionListSchema, signal }),

    steelFrames: (
      query: { jobId?: string; stage?: string; studioHouseId?: string } = {},
      signal?: AbortSignal,
    ) =>
      api.get(API_PATHS.steelFrames, {
        schema: SteelFrameListSchema,
        query: {
          ...(query.jobId ? { jobId: query.jobId } : {}),
          ...(query.stage ? { stage: query.stage } : {}),
          ...(query.studioHouseId ? { studioHouseId: query.studioHouseId } : {}),
        },
        signal,
      }),

    steelCreateFrame: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelFrames, CreateSteelFrameSchema.parse(input), {
        schema: SteelFrameSchema,
        signal,
      }),

    steelUpdateFrame: (id: string, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.steelFrame(id), UpdateSteelFrameSchema.parse(input), {
        schema: SteelFrameSchema,
        signal,
      }),

    steelDeleteFrame: (id: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.steelFrame(id), {
        schema: z.object({ deleted: z.literal(true) }),
        signal,
      }),

    steelHouseOverlay: (studioHouseId: string, signal?: AbortSignal) =>
      api.get(API_PATHS.steelHouseOverlay(studioHouseId), {
        schema: SteelHouseOverlaySchema,
        signal,
      }),

    steelDashboard: (jobId?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.steelDashboard, {
        schema: SteelDashboardSchema,
        query: jobId ? { jobId } : {},
        signal,
      }),

    steelProductionLogs: (jobId?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.steelProductionLogs, {
        schema: SteelProductionLogListSchema,
        query: jobId ? { jobId } : {},
        signal,
      }),

    steelCreateProductionLog: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelProductionLogs, CreateSteelProductionLogSchema.parse(input), {
        schema: SteelProductionLogSchema,
        signal,
      }),

    steelUpdateProductionLog: (id: string, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.steelProductionLog(id), UpdateSteelProductionLogSchema.parse(input), {
        schema: SteelProductionLogSchema,
        signal,
      }),

    steelDeleteProductionLog: (id: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.steelProductionLog(id), {
        schema: z.object({ deleted: z.literal(true) }),
        signal,
      }),

    steelReschedulePreview: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelReschedulePreview, SteelRescheduleRequestSchema.parse(input), {
        schema: SteelReschedulePreviewSchema,
        signal,
      }),

    steelRescheduleApply: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelRescheduleApply, SteelRescheduleApplySchema.parse(input), {
        schema: SteelRescheduleApplyResultSchema,
        signal,
      }),

    steelForecasts: (jobId?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.steelForecasts, {
        schema: SteelForecastListSchema,
        query: jobId ? { jobId } : {},
        signal,
      }),

    steelCreateForecast: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelForecasts, CreateSteelForecastSchema.parse(input), {
        schema: SteelForecastSchema,
        signal,
      }),

    steelManifests: (jobId?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.steelManifests, {
        schema: SteelManifestListSchema,
        query: jobId ? { jobId } : {},
        signal,
      }),

    steelCreateManifest: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelManifests, CreateSteelManifestSchema.parse(input), {
        schema: SteelManifestSchema,
        signal,
      }),

    steelUpdateManifest: (id: string, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.steelManifest(id), UpdateSteelManifestSchema.parse(input), {
        schema: SteelManifestSchema,
        signal,
      }),

    steelAddManifestFrames: (id: string, frameIds: string[], signal?: AbortSignal) =>
      api.post(API_PATHS.steelManifestFrames(id), SteelManifestFramesSchema.parse({ frameIds }), {
        schema: SteelManifestSchema,
        signal,
      }),

    steelSignManifest: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelManifestSign(id), SignSteelManifestSchema.parse(input), {
        schema: SteelManifestSchema,
        signal,
      }),

    steelMachines: (signal?: AbortSignal) =>
      api.get(API_PATHS.steelMachines, { schema: SteelMachineListSchema, signal }),

    steelMachineStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.steelMachineStatus, { schema: SteelMachineStatusSchema, signal }),

    steelCreateMachine: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.steelMachines, CreateSteelMachineSchema.parse(input), {
        schema: SteelMachineSchema,
        signal,
      }),

    steelUpdateMachine: (id: string, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.steelMachine(id), UpdateSteelMachineSchema.parse(input), {
        schema: SteelMachineSchema,
        signal,
      }),

    steelMachineTelemetry: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.steelMachineTelemetry(id), {}, {
        schema: SteelTelemetryResultSchema,
        signal,
      }),

    vendorIntakePreview: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorIntakePreview, VendorIntakeRequestSchema.parse(input), {
        schema: VendorIntakePreviewSchema,
        signal,
      }),
    vendorIntakeConfirm: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorIntakeConfirm, VendorIntakeRequestSchema.parse(input), {
        schema: VendorIntakeConfirmSchema,
        signal,
      }),
    vendorIntakes: (signal?: AbortSignal) =>
      api.get(API_PATHS.vendorIntakes, { schema: VendorIntakeRunListSchema, signal }),
    vendorIntake: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.vendorIntake(id), { schema: VendorIntakeDetailSchema, signal }),
    vendorBatches: (signal?: AbortSignal) =>
      api.get(API_PATHS.vendorBatches, { schema: VendorPaymentBatchListSchema, signal }),
    vendorCreateBatch: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorBatches, CreateVendorBatchRequestSchema.parse(input), {
        schema: VendorPaymentBatchDetailSchema,
        signal,
      }),
    vendorBatch: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.vendorBatch(id), { schema: VendorPaymentBatchDetailSchema, signal }),
    vendorBatchAddItems: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorBatchItems(id), AddVendorBatchItemsRequestSchema.parse(input), {
        schema: VendorPaymentBatchDetailSchema,
        signal,
      }),
    vendorBatchRemoveItem: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(
        API_PATHS.vendorBatchItemsRemove(id),
        RemoveVendorBatchItemRequestSchema.parse(input),
        { schema: VendorPaymentBatchDetailSchema, signal },
      ),
    vendorBatchApprove: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorBatchApprove(id), {}, {
        schema: VendorPaymentBatchDetailSchema,
        signal,
      }),
    vendorBatchRecord: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorBatchRecord(id), {}, {
        schema: VendorPaymentBatchDetailSchema,
        signal,
      }),
    vendorBatchCancel: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorBatchCancel(id), {}, {
        schema: VendorPaymentBatchDetailSchema,
        signal,
      }),
    vendorBatchPayout: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.vendorBatchPayout(id), {}, {
        schema: VendorBatchPayoutResultSchema,
        signal,
      }),
    vendorPaymentVendors: (signal?: AbortSignal) =>
      api.get(API_PATHS.vendorPaymentVendors, { schema: VendorPaymentSummaryListSchema, signal }),
    vendorPaymentDetail: (vendorName: string, signal?: AbortSignal) =>
      api.get(API_PATHS.vendorPaymentDetail(vendorName), {
        schema: VendorPaymentDetailSchema,
        signal,
      }),
    paymentsRailStatus: (signal?: AbortSignal) =>
      api.get(API_PATHS.paymentsRailStatus, { schema: PaymentsRailStatusSchema, signal }),

    drywallEstimates: (jobId?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.drywallEstimates, {
        schema: DrywallEstimateListSchema,
        signal,
        ...(jobId ? { query: { jobId } } : {}),
      }),
    drywallCreateEstimate: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.drywallEstimates, CreateDrywallEstimateRequestSchema.parse(input), {
        schema: DrywallEstimateSchema,
        signal,
      }),
    drywallEstimate: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.drywallEstimate(id), { schema: DrywallEstimateSchema, signal }),
    drywallUpdateEstimate: (id: string, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.drywallEstimate(id), UpdateDrywallEstimateRequestSchema.parse(input), {
        schema: DrywallEstimateSchema,
        signal,
      }),
    drywallApproveEstimate: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.drywallEstimateApprove(id), {}, {
        schema: DrywallEstimateSchema,
        signal,
      }),
    drywallCompleteEstimate: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.drywallEstimateComplete(id), {}, {
        schema: DrywallCompleteResultSchema,
        signal,
      }),
    drywallInventory: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.drywallInventory(id), { schema: DrywallInventorySchema, signal }),
    drywallCreateReceipt: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.drywallReceipts(id), CreateDrywallReceiptRequestSchema.parse(input), {
        schema: DrywallReceiptSchema,
        signal,
      }),
    drywallScheduleTasks: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.drywallScheduleTasks(id), {
        schema: DrywallScheduleTaskOptionListSchema,
        signal,
      }),
    drywallDeliveries: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.drywallDeliveries(id), { schema: DrywallDeliveryListSchema, signal }),
    drywallCreateDelivery: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.drywallDeliveries(id), CreateDrywallDeliveryRequestSchema.parse(input), {
        schema: DrywallDeliverySchema,
        signal,
      }),
    drywallUpdateDelivery: (id: string, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.drywallDelivery(id), UpdateDrywallDeliveryRequestSchema.parse(input), {
        schema: DrywallDeliverySchema,
        signal,
      }),

    budgetLedgers: (jobId?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgers, {
        schema: BudgetLedgerListSchema,
        signal,
        ...(jobId ? { query: { jobId } } : {}),
      }),
    budgetLedgerCreate: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.budgetLedgers, CreateBudgetLedgerRequestSchema.parse(input), {
        schema: BudgetLedgerSchema,
        signal,
      }),
    budgetLedger: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedger(id), { schema: BudgetLedgerDetailSchema, signal }),
    budgetLedgerView: (id: string, versionId?: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgerView(id), {
        schema: LedgerViewSchema,
        signal,
        ...(versionId ? { query: { versionId } } : {}),
      }),
    budgetLedgerAddLine: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.budgetLedgerLines(id), CreateBudgetLineRequestSchema.parse(input), {
        schema: BudgetLineSchema,
        signal,
      }),
    budgetLedgerAddLineFromMeasurement: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(
        API_PATHS.budgetLedgerLineFromMeasurement(id),
        CreateLineFromMeasurementRequestSchema.parse(input),
        { schema: BudgetLineSchema, signal },
      ),
    budgetLineUpdate: (id: string, revision: number, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.budgetLine(id), UpdateBudgetLineRequestSchema.parse(input), {
        schema: BudgetLineSchema,
        signal,
        ifMatch: revision,
      }),
    budgetLedgerSubmit: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.budgetLedgerSubmit(id), {}, { schema: BudgetLedgerDetailSchema, signal }),
    budgetLedgerWithdraw: (id: string, signal?: AbortSignal) =>
      api.post(API_PATHS.budgetLedgerWithdraw(id), {}, {
        schema: BudgetLedgerDetailSchema,
        signal,
      }),
    budgetLedgerApprove: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.budgetLedgerApprove(id), ApproveBudgetVersionRequestSchema.parse(input), {
        schema: BudgetApprovalResultSchema,
        signal,
      }),
    budgetLedgerChangeOrders: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgerChangeOrders(id), {
        schema: LedgerChangeOrderListSchema,
        signal,
      }),
    budgetLedgerCreateChangeOrder: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(
        API_PATHS.budgetLedgerChangeOrders(id),
        CreateLedgerChangeOrderRequestSchema.parse(input),
        { schema: LedgerChangeOrderSchema, signal },
      ),
    budgetLedgerApplyChangeOrder: (id: string, coId: string, signal?: AbortSignal) =>
      api.post(API_PATHS.budgetLedgerApplyChangeOrder(id, coId), {}, {
        schema: ApplyChangeOrderResultSchema,
        signal,
      }),
    budgetLedgerPlanChanges: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgerPlanChanges(id), { schema: PlanChangesResultSchema, signal }),
    budgetLedgerRecompute: (id: string, input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.budgetLedgerRecompute(id), RecomputeBudgetRequestSchema.parse(input), {
        schema: RecomputeBudgetResultSchema,
        signal,
      }),
    budgetLedgerExport: (id: string, versionId: string, format: 'csv' | 'pdf', signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgerExport(id, versionId), {
        schema: BudgetExportSchema,
        signal,
        query: { format },
      }),
    budgetLedgerTrail: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgerTrail(id), { schema: LedgerTrailSchema, signal }),
    budgetLedgerEstimates: (jobId: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgerEstimates(jobId), {
        schema: LedgerEstimateOptionListSchema,
        signal,
      }),
    budgetLedgerMeasurements: (id: string, signal?: AbortSignal) =>
      api.get(API_PATHS.budgetLedgerMeasurements(id), {
        schema: LedgerMeasurementOptionListSchema,
        signal,
      }),

    scheduleQualityJobs: (signal?: AbortSignal) =>
      api.get(API_PATHS.scheduleQualityJobs, {
        schema: ScheduleQualityJobOptionListSchema,
        signal,
      }),
    scheduleQualityReport: (jobId: string, signal?: AbortSignal) =>
      api.get(API_PATHS.scheduleQualityReport(jobId), {
        schema: ScheduleQualityReportSchema,
        signal,
      }),
    sopRules: (signal?: AbortSignal) =>
      api.get(API_PATHS.sopRules, { schema: SopRuleListSchema, signal }),
    sopRuleCreate: (input: unknown, signal?: AbortSignal) =>
      api.post(API_PATHS.sopRules, CreateSopRuleRequestSchema.parse(input), {
        schema: ScheduleSopRuleSchema,
        signal,
      }),
    sopRuleUpdate: (id: string, revision: number, input: unknown, signal?: AbortSignal) =>
      api.patch(API_PATHS.sopRule(id), UpdateSopRuleRequestSchema.parse(input), {
        schema: ScheduleSopRuleSchema,
        signal,
        ifMatch: revision,
      }),
    sopRuleDelete: (id: string, signal?: AbortSignal) =>
      api.delete(API_PATHS.sopRule(id), { schema: ScheduleSopRuleSchema, signal }),

    notificationPreferences: () =>
      api.get(API_PATHS.meNotificationPreferences, {
        schema: NotificationPreferencesResponseSchema,
      }),
    updateNotificationPreferences: (preferences: NotificationPreference[]) =>
      api.put(
        API_PATHS.meNotificationPreferences,
        UpdateNotificationPreferencesRequestSchema.parse({ preferences }),
        { schema: NotificationPreferencesResponseSchema },
      ),

    directory: (q?: string) =>
      api.get(API_PATHS.directory, {
        schema: CompanyDirectoryResponseSchema,
        query: { limit: 25, ...(q ? { q } : {}) },
      }),
    updateNetworkListing: (input: { directoryOptIn: boolean; serviceArea?: string | null }) =>
      api.patch(API_PATHS.networkListing, input, {
        schema: z.object({ directoryOptIn: z.boolean(), serviceArea: z.string().nullable() }),
      }),
    connections: (status?: 'pending' | 'active' | 'declined' | 'revoked') =>
      api.get(API_PATHS.connections, {
        schema: ConnectionListSchema,
        query: { limit: 100, ...(status ? { status } : {}) },
      }),
    requestConnection: (
      input: { partnerOrgId: string; scopes?: string[]; message?: string },
      idempotencyKey: string,
    ) =>
      api.post(API_PATHS.connections, CreateConnectionRequestSchema.parse(input), {
        schema: ConnectionSchema,
        idempotencyKey,
      }),
    acceptConnection: (id: string) =>
      api.post(API_PATHS.connectionAccept(id), undefined, { schema: ConnectionSchema }),
    declineConnection: (id: string) =>
      api.post(API_PATHS.connectionDecline(id), undefined, { schema: ConnectionSchema }),
    revokeConnection: (id: string) =>
      api.post(API_PATHS.connectionRevoke(id), undefined, { schema: ConnectionSchema }),
    networkProjects: () => api.get(API_PATHS.networkProjects, { schema: NetworkProjectListSchema }),
    shareNetworkProject: (
      input: {
        connectionId: string;
        name: string;
        clientName?: string;
        siteAddress?: string;
        contractValueMinor?: number;
      },
      idempotencyKey: string,
    ) =>
      api.post(API_PATHS.networkProjects, CreateNetworkProjectRequestSchema.parse(input), {
        schema: NetworkProjectSchema,
        idempotencyKey,
      }),

    roofMeasurements: () =>
      api.get(API_PATHS.roofMeasurements, { schema: RoofMeasurementListSchema }),
    roofMeasurement: (id: string) =>
      api.get(API_PATHS.roofMeasurement(id), { schema: RoofMeasurementDetailSchema }),
    createRoofMeasurement: (
      input: z.input<typeof CreateRoofMeasurementRequestSchema>,
      idempotencyKey: string,
    ) =>
      api.post(API_PATHS.roofMeasurements, CreateRoofMeasurementRequestSchema.parse(input), {
        schema: RoofMeasurementDetailSchema,
        idempotencyKey,
      }),
    reviseRoofMeasurement: (
      id: string,
      input: z.input<typeof ReviseRoofMeasurementRequestSchema>,
    ) =>
      api.post(
        API_PATHS.roofMeasurementRevisions(id),
        ReviseRoofMeasurementRequestSchema.parse(input),
        { schema: RoofMeasurementDetailSchema },
      ),
    approveRoofMeasurement: (id: string) =>
      api.post(API_PATHS.roofMeasurementApprove(id), undefined, {
        schema: RoofMeasurementDetailSchema,
      }),
    roofEstimates: (id: string) =>
      api.get(API_PATHS.roofMeasurementEstimates(id), { schema: RoofEstimateListSchema }),
    createRoofEstimate: (
      id: string,
      input: z.input<typeof CreateRoofEstimateRequestSchema>,
      idempotencyKey: string,
    ) =>
      api.post(
        API_PATHS.roofMeasurementEstimates(id),
        CreateRoofEstimateRequestSchema.parse(input),
        {
          schema: RoofEstimateRecordSchema,
          idempotencyKey,
        },
      ),

    plumbingProjects: () =>
      api.get(API_PATHS.plumbingProjects, { schema: PlumbingProjectListSchema }),
    createPlumbingProject: (
      input: z.input<typeof CreatePlumbingProjectRequestSchema>,
      idempotencyKey: string,
    ) =>
      api.post(API_PATHS.plumbingProjects, CreatePlumbingProjectRequestSchema.parse(input), {
        schema: PlumbingProjectSchema,
        idempotencyKey,
      }),
    plumbingProject: (id: string) =>
      api.get(API_PATHS.plumbingProject(id), { schema: PlumbingProjectDetailSchema }),
    calibratePlan: (id: string, input: z.input<typeof CalibratePlanRequestSchema>) =>
      api.post(API_PATHS.plumbingPlan(id), CalibratePlanRequestSchema.parse(input), {
        schema: PlanVersionSchema,
      }),
    createPlumbingRevision: (
      id: string,
      input: z.input<typeof CreateRevisionRequestSchema>,
      idempotencyKey: string,
    ) =>
      api.post(API_PATHS.plumbingRevisions(id), CreateRevisionRequestSchema.parse(input), {
        schema: PlumbingRevisionSchema,
        idempotencyKey,
      }),
    computePlumbingEstimate: (id: string, input: z.input<typeof ComputeEstimateRequestSchema>) =>
      api.post(API_PATHS.plumbingEstimates(id), ComputeEstimateRequestSchema.parse(input), {
        schema: PlumbingEstimateRecordSchema,
      }),
    approvePlumbingEstimate: (id: string, estimateId: string) =>
      api.post(API_PATHS.plumbingEstimateApprove(id, estimateId), undefined, {
        schema: PlumbingEstimateRecordSchema,
      }),

    invoices: (status?: string) =>
      api.get(API_PATHS.invoices, {
        schema: IssuedInvoiceListSchema,
        query: { limit: 50, ...(status ? { status } : {}) },
      }),
    invoice: (id: string) => api.get(API_PATHS.invoice(id), { schema: IssuedInvoiceSchema }),
    invoiceClients: (q?: string) =>
      api.get('/v1/invoice-clients', {
        schema: InvoiceClientListSchema,
        ...(q ? { query: { q } } : {}),
      }),
    importInvoices: (input: z.input<typeof ImportInvoicesRequestSchema>) =>
      api.post('/v1/invoices/import', ImportInvoicesRequestSchema.parse(input), {
        schema: ImportInvoicesResponseSchema,
      }),
    createInvoice: (
      input: z.input<typeof CreateNetworkInvoiceRequestSchema>,
      idempotencyKey: string,
    ) =>
      api.post(API_PATHS.invoices, CreateNetworkInvoiceRequestSchema.parse(input), {
        schema: IssuedInvoiceSchema,
        idempotencyKey,
      }),
    sendInvoice: (id: string, message?: string) =>
      api.post(API_PATHS.invoiceSend(id), SendInvoiceRequestSchema.parse({ message }), {
        schema: IssuedInvoiceSchema,
      }),
    emailInvoice: (id: string, input: z.input<typeof EmailInvoiceRequestSchema> = {}) =>
      api.post(API_PATHS.invoiceEmail(id), EmailInvoiceRequestSchema.parse(input), {
        schema: IssuedInvoiceSchema,
      }),
    invoiceViewLink: (id: string) =>
      api.post(API_PATHS.invoiceViewLink(id), undefined, { schema: DocumentViewLinkSchema }),
    proposalViewLink: (id: string) =>
      api.post(API_PATHS.proposalViewLink(id), {}, { schema: DocumentViewLinkSchema }),
    estimateViewLink: (id: string) =>
      api.post(API_PATHS.estimateViewLink(id), undefined, { schema: DocumentViewLinkSchema }),

    mailboxes: () => api.get(API_PATHS.mailboxes, { schema: MailboxListSchema }),
    connectMailbox: (provider: MailboxProvider, loginHint?: string | null) =>
      api.post(
        API_PATHS.mailboxConnect,
        { provider, ...(loginHint ? { loginHint } : {}) },
        { schema: ConnectMailboxResponseSchema },
      ),
    confirmMailbox: (pending: string) =>
      api.post(API_PATHS.mailboxConfirm, { pending }, { schema: MailboxListSchema }),
    setDefaultMailbox: (mailbox: MailboxRef) =>
      api.put(API_PATHS.mailboxDefault, { mailbox }, { schema: MailboxListSchema }),
    disconnectMailbox: (mailbox: MailboxRef) =>
      api.delete(API_PATHS.mailbox(mailbox), { schema: MailboxListSchema }),

    bills: (status?: 'received' | 'approved' | 'disputed' | 'paid' | 'void') =>
      api.get(API_PATHS.bills, {
        schema: BillListSchema,
        query: { limit: 50, ...(status ? { status } : {}) },
      }),
    bill: (id: string) => api.get(API_PATHS.bill(id), { schema: BillSchema }),
    viewBill: (id: string) => api.post(API_PATHS.billView(id), undefined, { schema: BillSchema }),
    approveBill: (id: string, comment?: string) =>
      api.post(API_PATHS.billApprove(id), { comment }, { schema: BillSchema }),
    disputeBill: (id: string, reason: string) =>
      api.post(API_PATHS.billDispute(id), DisputeBillRequestSchema.parse({ reason }), {
        schema: BillSchema,
      }),
    createPaymentLink: (id: string, idempotencyKey: string) =>
      api.post(API_PATHS.billPaymentLink(id), CreatePaymentLinkRequestSchema.parse({}), {
        schema: PaymentLinkSchema,
        idempotencyKey,
      }),
    settleBill: (
      id: string,
      method: 'bank_transfer' | 'check' | 'cash' | 'card_stand_in',
      reference?: string,
      idempotencyKey?: string,
    ) =>
      api.post(
        API_PATHS.billSettle(id),
        RecordSettlementRequestSchema.parse({ method, reference }),
        {
          schema: BillSchema,
          idempotencyKey,
        },
      ),
    ledger: () => api.get(API_PATHS.ledger, { schema: LedgerResponseSchema }),

    createUpload: (input: CreateUploadInput, idempotencyKey: string) =>
      api.post(API_PATHS.mediaUploads, CreateUploadRequestSchema.parse(input), {
        schema: CreateUploadResponseSchema,
        idempotencyKey,
      }),
  };
}

export type Endpoints = ReturnType<typeof createEndpoints>;
