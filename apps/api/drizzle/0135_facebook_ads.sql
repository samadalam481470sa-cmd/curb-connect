-- 0134: Facebook Ads section (Meta Business Manager).
--   * ad_connections: one row per org recording the owner-completed Meta
--     connection steps (Facebook account linked in Meta Accounts Center,
--     Meta Business Manager consent approved) and the ad account the owner
--     named. No Meta token is stored — none reaches this system.
--   * ad_campaign_drafts: local campaign drafts built in Field Pro. Drafts
--     are created PAUSED by design; activation is a separate owner-approved
--     step that states the daily budget. daily_budget_minor is
--     contractor-entered — NULL means not set, never defaulted.
-- The Meta connector is not connected today; nothing here spends money.
CREATE TABLE public.ad_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'not_connected' CHECK (status IN ('not_connected','pending_consent','connected')),
  ad_account_id text CHECK (ad_account_id IS NULL OR ad_account_id ~ '^\d{5,20}$'),
  ad_account_name text CHECK (ad_account_name IS NULL OR length(ad_account_name) BETWEEN 1 AND 200),
  facebook_linked_at timestamptz,
  consent_approved_at timestamptz,
  connected_at timestamptz,
  last_checked_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 2000),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ad_connections_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT ad_connections_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT ad_connections_org_id_uq UNIQUE (org_id)
);
--> statement-breakpoint
CREATE INDEX ad_connections_org_id_idx ON public.ad_connections(org_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.ad_connections');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ad_connections TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.ad_campaign_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  objective text NOT NULL DEFAULT 'leads' CHECK (length(objective) BETWEEN 1 AND 80),
  daily_budget_minor bigint CHECK (daily_budget_minor IS NULL OR daily_budget_minor > 0),
  target_zips jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(target_zips) = 'array'),
  suggestion_kind text CHECK (suggestion_kind IS NULL OR suggestion_kind IN ('storm_response','lead_source_mix','permit_pipeline','meta_opportunity_score')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','created_paused','activation_requested','active')),
  meta_campaign_id text CHECK (meta_campaign_id IS NULL OR length(meta_campaign_id) BETWEEN 1 AND 64),
  created_by_user_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ad_campaign_drafts_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT ad_campaign_drafts_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX ad_campaign_drafts_org_id_idx ON public.ad_campaign_drafts(org_id);
--> statement-breakpoint
CREATE INDEX ad_campaign_drafts_org_id_status_idx ON public.ad_campaign_drafts(org_id, status);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.ad_campaign_drafts');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ad_campaign_drafts TO fieldline_app, fieldline_platform;
