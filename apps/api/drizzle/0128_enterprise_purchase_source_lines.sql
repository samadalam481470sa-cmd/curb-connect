ALTER TABLE enterprise_suite.purchase_orders ADD COLUMN award_source_snapshot jsonb
  CHECK (award_source_snapshot IS NULL OR jsonb_typeof(award_source_snapshot) = 'object');
--> statement-breakpoint
CREATE FUNCTION enterprise_suite.guard_purchase_award_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.award_source_snapshot IS DISTINCT FROM OLD.award_source_snapshot THEN
    RAISE EXCEPTION 'The awarded source snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guard_purchase_award_source BEFORE UPDATE ON enterprise_suite.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION enterprise_suite.guard_purchase_award_source();
