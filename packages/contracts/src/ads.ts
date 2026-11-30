// Facebook Ads contracts: the Ads section (Meta Business Manager). The Meta
// connector is NOT connected for the owner today — access needs a linked
// Facebook account (Meta Accounts Center) plus the Meta Business Manager
// professional consent, and an ad account with a payment method. These
// contracts describe the honest states the API reports until then, following
// the gated-integration pattern (QuickBooks, payments rail): status names
// exactly what is missing, actions answer not_connected, and nothing here
// invents ad figures. Ad spend is real money: reads first, campaign drafts
// are created PAUSED, and activation is a separate owner-approved step that
// states the daily budget — never automatic. No billing data (balance owed,
// payments, credits) is ever returned by Meta tooling, so none is modeled.
import { z } from 'zod';
import { IsoDateTimeSchema, UuidSchema } from './common';

// ---------------------------------------------------------------- connection

export const AdsConnectionStateSchema = z.enum(['not_connected', 'pending_consent', 'connected']);
export type AdsConnectionState = z.infer<typeof AdsConnectionStateSchema>;

export const AdsConnectionStepSchema = z.object({
  id: z.enum(['facebook_linked', 'consent_approved', 'ad_account_set']),
  label: z.string(),
  done: z.boolean(),
  doneAt: IsoDateTimeSchema.nullable(),
});
export type AdsConnectionStep = z.infer<typeof AdsConnectionStepSchema>;

export const AdsStatusSchema = z.object({
  state: AdsConnectionStateSchema,
  /** What is still missing, named so the owner knows exactly what to do. */
  missing: z.array(z.string()),
  message: z.string(),
  steps: z.array(AdsConnectionStepSchema),
  /** Meta ad account id (digits, no act_ prefix); null until the owner sets it. */
  adAccountId: z.string().nullable(),
  adAccountName: z.string().nullable(),
  /** Whether the API service has Meta credentials configured for live reads. */
  liveReadsConfigured: z.boolean(),
  lastCheckedAt: IsoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
});
export type AdsStatus = z.infer<typeof AdsStatusSchema>;

export const AdsRecordStepRequestSchema = z.strictObject({
  step: z.enum(['facebook_linked', 'consent_approved']),
});
export type AdsRecordStepRequest = z.infer<typeof AdsRecordStepRequestSchema>;

export const AdsSetAccountRequestSchema = z.strictObject({
  /** Meta ad account id, digits only (the act_ prefix is stripped by the API). */
  adAccountId: z
    .string()
    .trim()
    .regex(/^(act_)?\d{5,20}$/, 'Enter the numeric Meta ad account id.'),
  adAccountName: z.string().trim().min(1).max(200).optional(),
});
export type AdsSetAccountRequest = z.infer<typeof AdsSetAccountRequestSchema>;

// ---------------------------------------------------------------- performance

export const AdsPerformanceCampaignSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  /** Delivery spend for the named period, minor units; null when Meta did not return it. */
  spendMinor: z.number().int().nullable(),
  /** Results for the campaign objective over the named period; null when not returned. */
  results: z.number().int().nullable(),
  /** Cost per result, minor units; null when not returned (never derived here). */
  costPerResultMinor: z.number().int().nullable(),
  currency: z.string(),
});
export type AdsPerformanceCampaign = z.infer<typeof AdsPerformanceCampaignSchema>;

export const AdsPerformanceSchema = z.object({
  state: z.enum(['ok', 'not_connected']),
  message: z.string(),
  /** The exact window the figures cover; null when nothing was read. */
  period: z
    .object({ label: z.string(), since: z.string(), until: z.string() })
    .nullable(),
  campaigns: z.array(AdsPerformanceCampaignSchema),
  deliveryErrors: z.array(z.string()),
});
export type AdsPerformance = z.infer<typeof AdsPerformanceSchema>;

// ---------------------------------------------------------------- suggestions

export const AdsSuggestionKindSchema = z.enum([
  'storm_response',
  'lead_source_mix',
  'permit_pipeline',
  'meta_opportunity_score',
]);
export type AdsSuggestionKind = z.infer<typeof AdsSuggestionKindSchema>;

export const AdsSuggestionSchema = z.object({
  id: z.string(),
  kind: AdsSuggestionKindSchema,
  title: z.string(),
  detail: z.string(),
  /** grounded = every figure cited was read from stored data; insufficient_data = named gap. */
  dataStatus: z.enum(['grounded', 'insufficient_data']),
  /** The exact stored figures behind the suggestion; empty when insufficient_data. */
  evidence: z.array(z.object({ label: z.string(), value: z.string() })),
});
export type AdsSuggestion = z.infer<typeof AdsSuggestionSchema>;

export const AdsSuggestionsResponseSchema = z.object({
  suggestions: z.array(AdsSuggestionSchema),
});
export type AdsSuggestionsResponse = z.infer<typeof AdsSuggestionsResponseSchema>;

export const AdsExplainRequestSchema = z.strictObject({ suggestionId: z.string().min(1).max(120) });
export type AdsExplainRequest = z.infer<typeof AdsExplainRequestSchema>;

export const AdsExplainResponseSchema = z.object({
  explanation: z.string(),
  model: z.string(),
  source: z.enum(['home', 'open']),
});
export type AdsExplainResponse = z.infer<typeof AdsExplainResponseSchema>;

// ---------------------------------------------------------------- campaign drafts

export const AdCampaignDraftStatusSchema = z.enum([
  'draft',
  'created_paused',
  'activation_requested',
  'active',
]);
export type AdCampaignDraftStatus = z.infer<typeof AdCampaignDraftStatusSchema>;

export const AdCampaignDraftSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  objective: z.string(),
  /** Contractor-entered daily budget in minor units; null = not set (never defaulted). */
  dailyBudgetMinor: z.number().int().nullable(),
  targetZips: z.array(z.string()),
  suggestionKind: AdsSuggestionKindSchema.nullable(),
  status: AdCampaignDraftStatusSchema,
  /** Meta campaign id once created in Meta (paused); null while it is a local draft. */
  metaCampaignId: z.string().nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type AdCampaignDraft = z.infer<typeof AdCampaignDraftSchema>;

export const CreateAdCampaignDraftSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  objective: z.string().trim().min(1).max(80).default('leads'),
  dailyBudgetMinor: z.number().int().positive().max(100_000_000).nullable().default(null),
  targetZips: z
    .array(z.string().trim().regex(/^\d{5}$/, 'Enter 5-digit ZIP codes.'))
    .max(100)
    .default([]),
  suggestionKind: AdsSuggestionKindSchema.nullable().default(null),
});
export type CreateAdCampaignDraft = z.infer<typeof CreateAdCampaignDraftSchema>;

export const ActivateAdCampaignDraftSchema = z.strictObject({
  /** The owner must explicitly confirm; activation never happens without it. */
  confirm: z.literal(true),
  /** The daily budget being approved, minor units — stated in plain words before approval. */
  dailyBudgetMinor: z.number().int().positive().max(100_000_000),
});
export type ActivateAdCampaignDraft = z.infer<typeof ActivateAdCampaignDraftSchema>;

export const AdCampaignDraftResultSchema = z.object({
  state: z.enum(['ok', 'not_connected', 'blocked']),
  message: z.string(),
  draft: AdCampaignDraftSchema,
});
export type AdCampaignDraftResult = z.infer<typeof AdCampaignDraftResultSchema>;

export const AdCampaignDraftListSchema = z.object({
  items: z.array(AdCampaignDraftSchema),
});
export type AdCampaignDraftList = z.infer<typeof AdCampaignDraftListSchema>;

// ---------------------------------------------------------------- lead intake

export const AdLeadIntakeSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[\d(). -]{7,32}$/, 'Enter a valid phone number.')
    .transform((value) => value.replace(/\D/g, ''))
    .refine((value) => value.length >= 7 && value.length <= 15, 'Enter 7 to 15 phone digits.')
    .optional(),
  contactMethod: z.enum(['none', 'email', 'phone']).default('none'),
  /** Meta leadgen event id when the lead came from Meta; makes intake idempotent. */
  inboundEventId: z.string().trim().min(1).max(160).optional(),
  /** Campaign the lead came from, as reported by the source; never invented. */
  campaignName: z.string().trim().min(1).max(200).optional(),
});
export type AdLeadIntake = z.infer<typeof AdLeadIntakeSchema>;

export const AdLeadIntakeResultSchema = z.object({
  state: z.enum(['created', 'duplicate']),
  message: z.string(),
  leadId: UuidSchema,
  sourceName: z.string(),
});
export type AdLeadIntakeResult = z.infer<typeof AdLeadIntakeResultSchema>;

export const AdsLeadsSummarySchema = z.object({
  sourceName: z.string(),
  totalAdLeads: z.number().int(),
  recent: z.array(
    z.object({ id: UuidSchema, name: z.string(), createdAt: IsoDateTimeSchema }),
  ),
});
export type AdsLeadsSummary = z.infer<typeof AdsLeadsSummarySchema>;

// ---------------------------------------------------------------- connector
// Per-company Meta connection inside the Ads section: each company signs in
// with Facebook (OAuth), picks or creates its own ad account, and the
// existing Ads surfaces read THAT company's data. Tokens are sealed
// server-side and never appear in any contract. When the deployment has no
// Meta app configured (META_APP_ID / META_APP_SECRET /
// META_OAUTH_REDIRECT_URI unset) the state is not_configured and the owner
// setup steps are named — never a fake connection.

export const AdsConnectorStateSchema = z.enum([
  'not_configured',
  'not_connected',
  'connected',
  'token_expired',
  'revoked',
  'no_ad_account',
]);
export type AdsConnectorState = z.infer<typeof AdsConnectorStateSchema>;

export const AdsAdAccountSchema = z.object({
  /** Meta ad account id, digits only (no act_ prefix). */
  id: z.string(),
  name: z.string(),
  currency: z.string().nullable(),
  timezone: z.string().nullable(),
  /** Meta account status as returned (e.g. ACTIVE, DISABLED); null when not returned. */
  status: z.string().nullable(),
});
export type AdsAdAccount = z.infer<typeof AdsAdAccountSchema>;

export const AdsConnectorStatusSchema = z.object({
  /** Whether the deployment has a Meta app configured for OAuth. */
  configured: z.boolean(),
  state: AdsConnectorStateSchema,
  message: z.string(),
  /** What is still missing, named so the company knows exactly what to do. */
  missing: z.array(z.string()),
  /** Owner setup steps shown only when the Meta app is not configured. */
  ownerSetupSteps: z.array(z.string()),
  /** The selected ad account; null until the company picks or creates one. */
  adAccount: AdsAdAccountSchema.nullable(),
  connectedAt: IsoDateTimeSchema.nullable(),
  /** When the stored Meta token expires; null when unknown or not connected. */
  tokenExpiresAt: IsoDateTimeSchema.nullable(),
  lastCheckedAt: IsoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
});
export type AdsConnectorStatus = z.infer<typeof AdsConnectorStatusSchema>;

export const AdsOAuthStartResponseSchema = z.object({
  state: z.enum(['ok', 'not_configured']),
  /** Facebook Login for Business authorize URL; null when not configured. */
  authorizeUrl: z.string().nullable(),
  message: z.string(),
});
export type AdsOAuthStartResponse = z.infer<typeof AdsOAuthStartResponseSchema>;

export const AdsAdAccountsResponseSchema = z.object({
  state: z.enum(['ok', 'not_configured', 'not_connected']),
  message: z.string(),
  accounts: z.array(AdsAdAccountSchema),
  selectedAccountId: z.string().nullable(),
});
export type AdsAdAccountsResponse = z.infer<typeof AdsAdAccountsResponseSchema>;

export const AdsSelectAccountRequestSchema = z.strictObject({
  adAccountId: z
    .string()
    .trim()
    .regex(/^(act_)?\d{5,20}$/, 'Enter the numeric Meta ad account id.'),
});
export type AdsSelectAccountRequest = z.infer<typeof AdsSelectAccountRequestSchema>;

export const AdsCreateAccountRequestSchema = z.strictObject({
  businessName: z.string().trim().min(1).max(200),
  /** ISO 4217 currency code for the new ad account. */
  currency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/, 'Enter a 3-letter currency code like USD.'),
  /** IANA timezone name Meta accepts, e.g. America/Chicago. */
  timezone: z.string().trim().min(1).max(64),
});
export type AdsCreateAccountRequest = z.infer<typeof AdsCreateAccountRequestSchema>;

export const AdsCreateAccountResultSchema = z.object({
  state: z.enum(['created', 'manual_required', 'not_configured', 'not_connected', 'error']),
  message: z.string(),
  account: AdsAdAccountSchema.nullable(),
  /**
   * Meta's own screen for the next step (add a payment method, or create the
   * account manually). Field Pro never sees card data.
   */
  metaUrl: z.string().nullable(),
});
export type AdsCreateAccountResult = z.infer<typeof AdsCreateAccountResultSchema>;
