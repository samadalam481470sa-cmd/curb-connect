CREATE TABLE enterprise_suite.takeoff_raster_sources (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title varchar(180) NOT NULL,
  filename varchar(200) NOT NULL,
  media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg')),
  storage_key text NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  sha256_hex varchar(64) NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN ('queued', 'processing', 'ready', 'rejected', 'failed')),
  error_code varchar(50),
  document_version_id uuid,
  width_pixels integer CHECK (width_pixels > 0),
  height_pixels integer CHECK (height_pixels > 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by_user_id uuid NOT NULL,
  retry_request_id uuid,
  retry_by_user_id uuid,
  retry_base_revision integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, project_id) REFERENCES enterprise_suite.projects(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, document_version_id) REFERENCES enterprise_suite.documents(org_id, project_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, sha256_hex),
  CHECK ((state = 'ready') = (document_version_id IS NOT NULL)),
  CHECK (state <> 'ready' OR (width_pixels IS NOT NULL AND height_pixels IS NOT NULL)),
  CHECK ((state IN ('rejected','failed')) = (error_code IS NOT NULL))
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.takeoff_raster_sources'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.takeoff_raster_sources TO fieldline_app, fieldline_platform;
--> statement-breakpoint
GRANT UPDATE (state, error_code, revision, retry_request_id, retry_by_user_id, retry_base_revision)
  ON enterprise_suite.takeoff_raster_sources TO fieldline_app;
--> statement-breakpoint
GRANT UPDATE (state, error_code, revision, document_version_id, width_pixels, height_pixels)
  ON enterprise_suite.takeoff_raster_sources TO fieldline_platform;
--> statement-breakpoint
CREATE TABLE enterprise_suite.takeoff_raster_source_requests (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  source_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  created_by_user_id uuid NOT NULL,
  PRIMARY KEY (org_id, project_id, client_request_id),
  FOREIGN KEY (org_id, project_id, source_id) REFERENCES enterprise_suite.takeoff_raster_sources(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.takeoff_raster_source_requests'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.takeoff_raster_source_requests TO fieldline_app, fieldline_platform;
