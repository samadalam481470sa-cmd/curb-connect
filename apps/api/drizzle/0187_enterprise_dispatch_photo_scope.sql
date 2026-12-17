ALTER TABLE enterprise_suite.media_upload_sessions
  ADD COLUMN dispatch_reservation_id uuid,
  ADD COLUMN dispatch_field_revision integer,
  ADD CONSTRAINT media_upload_sessions_dispatch_scope_check CHECK (
    (dispatch_reservation_id IS NULL AND dispatch_field_revision IS NULL)
    OR (dispatch_reservation_id IS NOT NULL AND dispatch_field_revision IS NOT NULL AND dispatch_field_revision > 0)
  ),
  ADD CONSTRAINT media_upload_sessions_dispatch_journal_fkey
    FOREIGN KEY (org_id, project_id, dispatch_reservation_id, dispatch_field_revision)
    REFERENCES enterprise_suite.dispatch_field_events(org_id, project_id, reservation_id, revision)
    ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX media_upload_sessions_dispatch_scope_idx
  ON enterprise_suite.media_upload_sessions (org_id, project_id, dispatch_reservation_id, created_at)
  WHERE dispatch_reservation_id IS NOT NULL;

GRANT UPDATE (revision, finalized_at, finalized_request_id)
  ON enterprise_suite.media_upload_sessions TO fieldline_platform;
