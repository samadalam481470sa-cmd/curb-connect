CREATE TABLE enterprise_suite.bid_scope_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  trade_id uuid NOT NULL,
  trade varchar(100) NOT NULL,
  name varchar(180) NOT NULL,
  scope text NOT NULL CHECK (length(trim(scope)) BETWEEN 3 AND 8000),
  revision integer NOT NULL CHECK (revision > 0),
  reason varchar(700) NOT NULL,
  approved_by_user_id uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (org_id, trade_id, revision),
  UNIQUE (org_id, trade_id, id),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX enterprise_trade_label_uq ON enterprise_suite.bid_scope_templates (org_id, lower(trade)) WHERE revision = 1;
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_reviewed_rfqs (
  package_id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title varchar(180) NOT NULL,
  trade_id uuid NOT NULL,
  trade varchar(100) NOT NULL,
  template_revision_id uuid NOT NULL,
  template_name varchar(180) NOT NULL,
  template_revision integer NOT NULL CHECK (template_revision > 0),
  template_scope text NOT NULL,
  scope text NOT NULL,
  due_at timestamptz NOT NULL,
  documents jsonb NOT NULL CHECK (jsonb_typeof(documents) = 'array' AND jsonb_array_length(documents) > 0),
  cost_codes jsonb NOT NULL CHECK (jsonb_typeof(cost_codes) = 'array' AND jsonb_array_length(cost_codes) > 0),
  prepared_by_user_id uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (org_id, project_id, package_id),
  UNIQUE (org_id, project_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id) REFERENCES enterprise_suite.bid_packages (org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, trade_id, template_revision_id) REFERENCES enterprise_suite.bid_scope_templates (org_id, trade_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_reviewed_rfq_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  package_revision integer NOT NULL CHECK (package_revision > 1),
  reason varchar(700) NOT NULL,
  issued_by_user_id uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (org_id, project_id, package_id),
  FOREIGN KEY (org_id, project_id, package_id) REFERENCES enterprise_suite.bid_reviewed_rfqs (org_id, project_id, package_id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_scope_templates'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_reviewed_rfqs'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_reviewed_rfq_issues'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.bid_scope_templates, enterprise_suite.bid_reviewed_rfqs, enterprise_suite.bid_reviewed_rfq_issues TO fieldline_app, fieldline_platform;
