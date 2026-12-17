CREATE TABLE enterprise_suite.dispatch_offer_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  recipient_org_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accepted', 'declined', 'change_requested')),
  reason text,
  acknowledged_scope boolean NOT NULL,
  acknowledged_schedule boolean NOT NULL,
  acknowledged_compensation boolean NOT NULL,
  client_request_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (decision = 'accepted' AND reason IS NULL AND acknowledged_scope AND acknowledged_schedule AND acknowledged_compensation)
    OR (decision <> 'accepted' AND reason IS NOT NULL AND length(btrim(reason)) BETWEEN 5 AND 2000
        AND NOT acknowledged_scope AND NOT acknowledged_schedule AND NOT acknowledged_compensation)
  ),
  UNIQUE (org_id, project_id, grant_id),
  UNIQUE (recipient_org_id, recipient_user_id, client_request_id),
  FOREIGN KEY (org_id, project_id, grant_id)
    REFERENCES enterprise_suite.dispatch_offer_grants(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_offer_responses'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_offer_responses TO fieldline_platform;
