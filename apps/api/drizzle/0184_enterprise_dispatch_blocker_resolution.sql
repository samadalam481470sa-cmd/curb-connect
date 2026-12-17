ALTER TABLE enterprise_suite.dispatch_field_events
  DROP CONSTRAINT dispatch_field_events_action_check,
  DROP CONSTRAINT dispatch_field_events_check1,
  ADD CONSTRAINT dispatch_field_events_action_check
    CHECK (action IN ('start', 'add_note', 'block', 'resolve_blocker')),
  ADD CONSTRAINT dispatch_field_events_action_details_check CHECK (
    (action = 'start' AND status = 'in_progress' AND note IS NULL)
    OR (action = 'add_note' AND note IS NOT NULL AND length(btrim(note)) BETWEEN 1 AND 2000)
    OR (action = 'block' AND status = 'blocked' AND note IS NOT NULL AND length(btrim(note)) BETWEEN 5 AND 2000)
    OR (action = 'resolve_blocker' AND status = 'in_progress' AND note IS NOT NULL AND length(btrim(note)) BETWEEN 5 AND 2000)
  );
