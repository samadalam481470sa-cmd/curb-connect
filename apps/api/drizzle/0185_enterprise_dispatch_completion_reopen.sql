ALTER TABLE enterprise_suite.dispatch_completion_reviews
  DROP CONSTRAINT dispatch_completion_reviews_step_check,
  DROP CONSTRAINT dispatch_completion_reviews_check,
  ADD CONSTRAINT dispatch_completion_reviews_step_check
    CHECK (step IN ('inspection', 'decision', 'reopen')),
  ADD CONSTRAINT dispatch_completion_reviews_step_outcome_check CHECK (
    (step = 'inspection' AND outcome IN ('passed', 'failed'))
    OR (step = 'decision' AND outcome IN ('accepted', 'rejected', 'correction_requested'))
    OR (step = 'reopen' AND outcome = 'reopened')
  );
