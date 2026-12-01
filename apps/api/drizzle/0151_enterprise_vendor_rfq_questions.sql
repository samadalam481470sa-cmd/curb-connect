ALTER TABLE enterprise_suite.bid_rfq_clarifications
  ALTER COLUMN created_by_user_id DROP NOT NULL,
  ADD CONSTRAINT bid_rfq_clarification_vendor_is_private
  CHECK (created_by_user_id IS NOT NULL OR (visibility = 'private' AND invitation_id IS NOT NULL));
