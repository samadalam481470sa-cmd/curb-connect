CREATE TABLE enterprise_suite.dispatch_offer_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  draft_revision integer NOT NULL,
  purchase_order_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  template_revision integer NOT NULL CHECK (template_revision > 0),
  issued_by_user_id uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  request_key varchar(128) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  CHECK (expires_at > issued_at),
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, draft_id, draft_revision),
  UNIQUE (org_id, project_id, request_key),
  FOREIGN KEY (org_id, project_id, draft_id, draft_revision)
    REFERENCES enterprise_suite.dispatch_approval_requests(org_id, project_id, draft_id, draft_revision) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, purchase_order_id)
    REFERENCES enterprise_suite.purchase_orders(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX dispatch_offers_order_history_idx
  ON enterprise_suite.dispatch_offer_batches(org_id, project_id, purchase_order_id, draft_revision DESC);
--> statement-breakpoint
CREATE TABLE enterprise_suite.dispatch_offer_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  recipient_org_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  recipient_email text NOT NULL,
  recipient_company_name text NOT NULL,
  purpose text NOT NULL CHECK (purpose = 'work_order'),
  CHECK (recipient_org_id <> org_id),
  UNIQUE (org_id, project_id, batch_id, recipient_user_id, purpose),
  UNIQUE (org_id, project_id, id),
  FOREIGN KEY (org_id, project_id, batch_id)
    REFERENCES enterprise_suite.dispatch_offer_batches(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX dispatch_offers_recipient_idx
  ON enterprise_suite.dispatch_offer_grants(recipient_org_id, recipient_user_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.dispatch_offer_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  status text NOT NULL CHECK (status IN ('queued', 'processing', 'confirmed', 'failed', 'unknown', 'not_connected')),
  queued_by_user_id uuid NOT NULL,
  request_key varchar(128) NOT NULL,
  reason text,
  queued_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, grant_id, attempt),
  UNIQUE (org_id, project_id, grant_id, request_key),
  FOREIGN KEY (org_id, project_id, grant_id)
    REFERENCES enterprise_suite.dispatch_offer_grants(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_offer_batches'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_offer_grants'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_offer_deliveries'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_offer_batches, enterprise_suite.dispatch_offer_grants,
  enterprise_suite.dispatch_offer_deliveries TO fieldline_app, fieldline_platform;
GRANT UPDATE (status, updated_at) ON enterprise_suite.dispatch_offer_deliveries TO fieldline_platform;
