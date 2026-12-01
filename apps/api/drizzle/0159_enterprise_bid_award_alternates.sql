ALTER TABLE enterprise_suite.bid_award_approvals
  ADD COLUMN selected_alternates jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE enterprise_suite.bid_approved_awards
  ADD COLUMN selected_alternates jsonb NOT NULL DEFAULT '[]'::jsonb;
