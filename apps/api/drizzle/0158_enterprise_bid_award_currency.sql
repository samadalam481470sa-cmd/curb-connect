ALTER TABLE enterprise_suite.bid_award_approvals ADD COLUMN fx_conversion jsonb;
--> statement-breakpoint
ALTER TABLE enterprise_suite.bid_approved_awards ADD COLUMN fx_conversion jsonb;
