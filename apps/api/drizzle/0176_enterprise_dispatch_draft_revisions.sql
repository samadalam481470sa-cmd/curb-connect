ALTER TABLE enterprise_suite.vendor_project_assignments ADD CONSTRAINT dispatch_assignment_project_id_unique UNIQUE (org_id, project_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.dispatch_draft_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_id uuid NOT NULL,
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  assignment_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  FOREIGN KEY (org_id, project_id) REFERENCES enterprise_suite.projects(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, assignment_id) REFERENCES enterprise_suite.vendor_project_assignments(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, lot_id) REFERENCES public.land_lots(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, purchase_order_id) REFERENCES enterprise_suite.purchase_orders(org_id, project_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, project_id, draft_id, revision),
  UNIQUE (org_id, project_id, client_request_id)
);
--> statement-breakpoint
CREATE INDEX enterprise_dispatch_project_idx ON enterprise_suite.dispatch_draft_revisions(org_id, project_id, draft_id, revision DESC);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_draft_revisions'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_draft_revisions TO fieldline_app, fieldline_platform;
