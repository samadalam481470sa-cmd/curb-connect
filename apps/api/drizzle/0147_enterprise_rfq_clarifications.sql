CREATE TABLE enterprise_suite.bid_rfq_clarifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  invitation_id uuid,
  response_id uuid,
  visibility text NOT NULL CHECK (visibility IN ('private','all')),
  question text NOT NULL CHECK (length(trim(question)) BETWEEN 3 AND 4000),
  review_reason varchar(700),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  CHECK (
    (visibility = 'private' AND invitation_id IS NOT NULL AND review_reason IS NULL)
    OR (visibility = 'all' AND invitation_id IS NULL AND response_id IS NULL AND review_reason IS NOT NULL)
  ),
  UNIQUE (org_id, project_id, package_id, id),
  UNIQUE (org_id, project_id, package_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id) REFERENCES enterprise_suite.bid_reviewed_rfqs (org_id, project_id, package_id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, package_id, invitation_id) REFERENCES enterprise_suite.bid_rfq_invitations (org_id, project_id, package_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, package_id, invitation_id, response_id) REFERENCES enterprise_suite.bid_rfq_responses (org_id, project_id, package_id, invitation_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_clarification_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  clarification_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 2),
  author text NOT NULL CHECK (author IN ('buyer','vendor')),
  message text NOT NULL CHECK (length(trim(message)) BETWEEN 3 AND 4000),
  buyer_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  CHECK ((author = 'buyer') = (buyer_user_id IS NOT NULL)),
  UNIQUE (org_id, project_id, package_id, clarification_id, revision),
  UNIQUE (org_id, project_id, package_id, clarification_id, author, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id, clarification_id) REFERENCES enterprise_suite.bid_rfq_clarifications (org_id, project_id, package_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_clarifications'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_clarification_replies'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_clarifications, enterprise_suite.bid_rfq_clarification_replies TO fieldline_app, fieldline_platform;
