// Tables owned by the `ads` module (Facebook Ads section, Meta Business
// Manager): connection state and local campaign drafts. The Meta connector
// is not connected today — access needs the owner's linked Facebook account
// plus Meta Business Manager professional consent, and an ad account with a
// payment method. No Meta token is ever stored here (none reaches this
// system); the connection row records only the owner-completed steps and the
// ad account the owner named. Campaign drafts are local records created
// PAUSED by design: nothing spends until the owner explicitly approves
// activation with a stated daily budget. Ad leads land in the existing
// enterprise sales_leads table under a per-org "Facebook Ads" source.
import { sql } from 'drizzle-orm';
import { jsonb, text, uuid } from 'drizzle-orm/pg-core';
import { minorUnits, revisionColumn, tsColumn } from './_columns';
import { tenantTable } from './_tenant';

export type AdsConnectionStatus =
  | 'not_connected'
  | 'pending_consent'
  | 'connected'
  | 'token_expired'
  | 'revoked'
  | 'no_ad_account';

/** One row per org: the recorded Meta connection steps for the Ads section. */
export const adConnections = tenantTable(
  'ad_connections',
  {
    status: text('status').$type<AdsConnectionStatus>().notNull().default('not_connected'),
    /** Meta ad account id, digits only (no act_ prefix); null until the owner sets it. */
    adAccountId: text('ad_account_id'),
    adAccountName: text('ad_account_name'),
    /** When the owner recorded linking a Facebook account in Meta Accounts Center. */
    facebookLinkedAt: tsColumn('facebook_linked_at'),
    /** When the owner recorded approving the Meta Business Manager consent. */
    consentApprovedAt: tsColumn('consent_approved_at'),
    connectedAt: tsColumn('connected_at'),
    /** Meta user id that granted access (per-company OAuth); null until connected. */
    metaUserId: text('meta_user_id'),
    /** Meta business id owning the selected ad account, when Meta reports one. */
    metaBusinessId: text('meta_business_id'),
    /**
     * The company's Meta access token sealed with AES-256-GCM (vault pattern).
     * Write-only: never returned by any API, never logged.
     */
    sealedAccessToken: text('sealed_access_token'),
    tokenExpiresAt: tsColumn('token_expires_at'),
    /** Scopes Meta granted, as returned by the token debug endpoint. */
    tokenScopes: jsonb('token_scopes')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** SHA-256 of the pending OAuth state (CSRF); single-use, cleared on callback. */
    oauthStateHash: text('oauth_state_hash'),
    oauthStateExpiresAt: tsColumn('oauth_state_expires_at'),
    /** Selected ad account facts as returned by Meta; null until selected. */
    adAccountCurrency: text('ad_account_currency'),
    adAccountTimezone: text('ad_account_timezone'),
    adAccountStatus: text('ad_account_status'),
    lastCheckedAt: tsColumn('last_checked_at'),
    lastError: text('last_error'),
    revision: revisionColumn(),
  },
  (_t, h) => [h.uniq('orgId')],
);

export type AdCampaignDraftStatus = 'draft' | 'created_paused' | 'activation_requested' | 'active';

/**
 * A campaign draft built in Field Pro. Drafts are local records until created
 * in Meta (always PAUSED); activation is a separate owner-approved step that
 * states the daily budget. The budget is contractor-entered minor units —
 * null means not set, never defaulted.
 */
export const adCampaignDrafts = tenantTable(
  'ad_campaign_drafts',
  {
    name: text('name').notNull(),
    objective: text('objective').notNull().default('leads'),
    dailyBudgetMinor: minorUnits('daily_budget_minor'),
    targetZips: jsonb('target_zips')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    suggestionKind: text('suggestion_kind'),
    status: text('status').$type<AdCampaignDraftStatus>().notNull().default('draft'),
    /** Meta campaign id once created in Meta (paused); null while local. */
    metaCampaignId: text('meta_campaign_id'),
    createdByUserId: uuid('created_by_user_id').notNull(),
    revision: revisionColumn(),
  },
  (_t, h) => [h.idx('orgId', 'status')],
);
