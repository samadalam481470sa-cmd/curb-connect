ALTER TABLE enterprise_suite.bid_rfq_responses
  ADD COLUMN alternates jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(alternates) = 'array' AND jsonb_array_length(alternates) <= 30);
