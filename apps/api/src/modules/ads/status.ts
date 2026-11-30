// Facebook Ads connection status: pure derivation from the org's recorded
// connection steps plus API-service env, following the gated-integration
// pattern (QuickBooks / payments rail). The Meta connector is not connected
// today — access needs the owner's linked Facebook account (Meta Accounts
// Center), the Meta Business Manager professional consent, and an ad account
// with a payment method. No Meta token is stored in Field Pro; live campaign
// reads additionally need META_ADS_ACCESS_TOKEN on the API service and the
// live read client verified against a connected account. Until then every
// state here is honest: nothing is read, nothing spends.
import type { AdsStatus } from '@fieldline/contracts';

export const META_ADS_ENV_VARS = ['META_ADS_ACCESS_TOKEN'] as const;

export interface AdsConnectionRow {
  status: string;
  adAccountId: string | null;
  adAccountName: string | null;
  facebookLinkedAt: Date | null;
  consentApprovedAt: Date | null;
  connectedAt: Date | null;
  lastCheckedAt: Date | null;
  lastError: string | null;
}

export const ADS_STEP_LABELS = {
  facebook_linked: 'Link a Facebook account in Meta Accounts Center',
  consent_approved: 'Approve the Meta Business Manager consent',
  ad_account_set: 'Name your Meta ad account (needs a payment method in Meta)',
} as const;

/** Whether the API service has Meta credentials configured for live reads. */
export function metaAdsLiveConfigured(env: NodeJS.ProcessEnv): boolean {
  return META_ADS_ENV_VARS.every((v) => Boolean(env[v]?.trim()));
}

export function deriveConnectionState(
  row: Pick<AdsConnectionRow, 'facebookLinkedAt' | 'consentApprovedAt' | 'adAccountId'> | null,
): AdsStatus['state'] {
  if (!row?.facebookLinkedAt) return 'not_connected';
  if (!row.consentApprovedAt || !row.adAccountId) return 'pending_consent';
  return 'connected';
}

export function adsStatus(row: AdsConnectionRow | null, env: NodeJS.ProcessEnv): AdsStatus {
  const liveReadsConfigured = metaAdsLiveConfigured(env);
  const steps: AdsStatus['steps'] = [
    {
      id: 'facebook_linked',
      label: ADS_STEP_LABELS.facebook_linked,
      done: Boolean(row?.facebookLinkedAt),
      doneAt: row?.facebookLinkedAt?.toISOString() ?? null,
    },
    {
      id: 'consent_approved',
      label: ADS_STEP_LABELS.consent_approved,
      done: Boolean(row?.consentApprovedAt),
      doneAt: row?.consentApprovedAt?.toISOString() ?? null,
    },
    {
      id: 'ad_account_set',
      label: ADS_STEP_LABELS.ad_account_set,
      done: Boolean(row?.adAccountId),
      doneAt: row?.adAccountId ? (row.connectedAt?.toISOString() ?? null) : null,
    },
  ];
  const missing = steps.filter((s) => !s.done).map((s) => s.label);
  const state = deriveConnectionState(row);
  let message: string;
  if (state === 'not_connected') {
    message =
      'Facebook Ads is not connected. Link a Facebook account in Meta Accounts Center, then approve the Meta Business Manager consent. Until then this section shows no ad figures and nothing spends.';
  } else if (state === 'pending_consent') {
    message = `Facebook account linked. Still needed: ${missing.join('; ')}. No ad figures are read and nothing spends until the connection is complete.`;
  } else if (!liveReadsConfigured) {
    message =
      'Your Meta connection steps are recorded. Live campaign figures still need META_ADS_ACCESS_TOKEN on the API service and the live read verified against your account — until then no figures are shown and nothing is estimated. Local drafts and lead intake work now; nothing spends.';
  } else {
    message =
      'Meta connection steps recorded and an access token is configured. Live campaign figures appear once the Meta read is verified against your connected account; nothing is estimated in the meantime, and nothing spends without your explicit approval.';
  }
  return {
    state,
    missing,
    message,
    steps,
    adAccountId: row?.adAccountId ?? null,
    adAccountName: row?.adAccountName ?? null,
    liveReadsConfigured,
    lastCheckedAt: row?.lastCheckedAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
  };
}
