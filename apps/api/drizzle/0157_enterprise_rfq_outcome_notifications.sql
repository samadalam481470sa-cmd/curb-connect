ALTER TABLE enterprise_suite.bid_rfq_outcomes
  ADD COLUMN notification text NOT NULL DEFAULT 'not_requested'
    CHECK (notification IN ('not_requested', 'queued', 'processing', 'confirmed', 'failed', 'unknown', 'not_connected')),
  ADD COLUMN notification_updated_at timestamptz;
--> statement-breakpoint
GRANT UPDATE (notification, notification_updated_at)
  ON enterprise_suite.bid_rfq_outcomes TO fieldline_platform;
