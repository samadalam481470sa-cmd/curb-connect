ALTER TABLE enterprise_suite.dispatch_completion_submissions
  ADD COLUMN photo_evidence jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(photo_evidence) = 'array');
