CREATE TABLE enterprise_suite.purchase_delivery_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 160),
  address text NOT NULL CHECK (length(trim(address)) BETWEEN 5 AND 1000),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, client_request_id),
  FOREIGN KEY (org_id, project_id) REFERENCES enterprise_suite.projects(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX enterprise_purchase_delivery_addresses_project_idx ON enterprise_suite.purchase_delivery_addresses
  (org_id, project_id, created_at DESC, id DESC);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.purchase_delivery_addresses'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.purchase_delivery_addresses TO fieldline_app, fieldline_platform;
--> statement-breakpoint
ALTER TABLE enterprise_suite.purchase_orders ADD COLUMN delivery_address_id uuid,
  ADD FOREIGN KEY (org_id, project_id, delivery_address_id)
    REFERENCES enterprise_suite.purchase_delivery_addresses(org_id, project_id, id) ON DELETE RESTRICT;
