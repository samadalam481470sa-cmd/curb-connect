ALTER TABLE enterprise_suite.sales_report_runs
  ADD COLUMN expires_at timestamptz,
  ADD CONSTRAINT sales_report_expiry_after_creation CHECK (expires_at IS NULL OR expires_at > created_at);
