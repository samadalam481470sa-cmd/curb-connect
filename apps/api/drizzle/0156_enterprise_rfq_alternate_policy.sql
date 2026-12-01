ALTER TABLE enterprise_suite.bid_reviewed_rfqs
  ADD COLUMN allow_alternates boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE enterprise_suite.bid_reviewed_rfqs
  ALTER COLUMN allow_alternates SET DEFAULT false;
