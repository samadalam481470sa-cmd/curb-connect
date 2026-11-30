-- 0136: Per-company Facebook Ads connector (Meta Marketing API).
--   * ad_connections gains the per-company OAuth connection: the company's
--     Meta user/business ids, the access token sealed with AES-256-GCM
--     (write-only; never returned by any API, never logged), token expiry
--     and granted scopes, the pending OAuth state hash (CSRF protection,
--     single-use), and the selected ad account's currency/timezone/status.
--   * status grows token_expired / revoked / no_ad_account so the Ads
--     section can report the connector state honestly per company.
-- Nothing here spends money; campaign activation stays a separate
-- owner-approved step.
ALTER TABLE public.ad_connections
  ADD COLUMN meta_user_id text CHECK (meta_user_id IS NULL OR length(meta_user_id) BETWEEN 1 AND 64),
  ADD COLUMN meta_business_id text CHECK (meta_business_id IS NULL OR length(meta_business_id) BETWEEN 1 AND 64),
  ADD COLUMN sealed_access_token text,
  ADD COLUMN token_expires_at timestamptz,
  ADD COLUMN token_scopes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(token_scopes) = 'array'),
  ADD COLUMN oauth_state_hash text CHECK (oauth_state_hash IS NULL OR length(oauth_state_hash) = 64),
  ADD COLUMN oauth_state_expires_at timestamptz,
  ADD COLUMN ad_account_currency text CHECK (ad_account_currency IS NULL OR length(ad_account_currency) = 3),
  ADD COLUMN ad_account_timezone text CHECK (ad_account_timezone IS NULL OR length(ad_account_timezone) BETWEEN 1 AND 64),
  ADD COLUMN ad_account_status text CHECK (ad_account_status IS NULL OR length(ad_account_status) BETWEEN 1 AND 32);
--> statement-breakpoint
ALTER TABLE public.ad_connections DROP CONSTRAINT ad_connections_status_check;
--> statement-breakpoint
ALTER TABLE public.ad_connections
  ADD CONSTRAINT ad_connections_status_check
  CHECK (status IN ('not_connected','pending_consent','connected','token_expired','revoked','no_ad_account'));
