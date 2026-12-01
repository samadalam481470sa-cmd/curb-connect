ALTER TABLE enterprise_suite.bid_reviewed_rfqs
  ADD COLUMN auto_remind boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE enterprise_suite.bid_reviewed_rfqs
  ALTER COLUMN auto_remind SET DEFAULT true;
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  due_at timestamptz NOT NULL,
  scheduled_at timestamptz NOT NULL CHECK (scheduled_at < due_at),
  timezone text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','processing','confirmed','failed','unknown','not_connected','skipped')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, package_id, invitation_id, due_at),
  FOREIGN KEY (org_id, project_id, package_id, invitation_id)
    REFERENCES enterprise_suite.bid_rfq_deliveries(org_id, project_id, package_id, invitation_id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_reminders'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_reminders TO fieldline_app, fieldline_platform;
GRANT UPDATE (status, updated_at) ON enterprise_suite.bid_rfq_reminders TO fieldline_platform;
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_reminder_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  enabled boolean NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 700),
  client_request_id uuid NOT NULL,
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, package_id, revision),
  UNIQUE (org_id, project_id, package_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id)
    REFERENCES enterprise_suite.bid_reviewed_rfqs(org_id, project_id, package_id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_reminder_policies'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_reminder_policies TO fieldline_app, fieldline_platform;
