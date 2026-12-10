CREATE TABLE enterprise_suite.vendor_invoice_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  invoice_revision integer NOT NULL CHECK (invoice_revision > 0),
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  FOREIGN KEY (org_id, vendor_id) REFERENCES enterprise_suite.vendor_onboarding_invites(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, invoice_id) REFERENCES public.ap_invoices(org_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, invoice_id),
  UNIQUE (org_id, vendor_id, client_request_id)
);
--> statement-breakpoint
CREATE INDEX vendor_invoice_references_vendor_idx ON enterprise_suite.vendor_invoice_references(org_id, vendor_id, recorded_at DESC);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_invoice_references'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_invoice_references TO fieldline_app, fieldline_platform;
