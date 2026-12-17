ALTER TABLE enterprise_suite.dispatch_approval_requests
  ADD COLUMN completion_quantity_basis jsonb CHECK (jsonb_typeof(completion_quantity_basis) = 'object');

ALTER TABLE enterprise_suite.dispatch_completion_reviews
  DROP CONSTRAINT dispatch_completion_reviews_step_outcome_check,
  ADD CONSTRAINT dispatch_completion_reviews_step_outcome_check CHECK (
    (step = 'inspection' AND outcome IN ('passed', 'failed'))
    OR (step = 'decision' AND outcome IN ('accepted', 'partially_accepted', 'rejected', 'correction_requested'))
    OR (step = 'reopen' AND outcome = 'reopened')
  );

CREATE TABLE enterprise_suite.dispatch_accepted_quantities (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  purchase_order_revision integer NOT NULL CHECK (purchase_order_revision > 0),
  review_id uuid NOT NULL,
  scope_code text NOT NULL,
  unit text NOT NULL,
  quantity numeric(14, 6) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, project_id, review_id, scope_code),
  FOREIGN KEY (org_id, project_id, purchase_order_id)
    REFERENCES enterprise_suite.purchase_orders(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, review_id)
    REFERENCES enterprise_suite.dispatch_completion_reviews(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX dispatch_accepted_quantities_order_idx
  ON enterprise_suite.dispatch_accepted_quantities (org_id, project_id, purchase_order_id, scope_code);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_accepted_quantities'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_accepted_quantities TO fieldline_platform;
