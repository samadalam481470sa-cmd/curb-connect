ALTER TABLE enterprise_suite.vendor_compliance_credentials
  ADD COLUMN is_renewal boolean NOT NULL DEFAULT false,
  ADD COLUMN renewal_of_id uuid,
  ADD CONSTRAINT enterprise_vendor_renewal_expiration_ck CHECK (NOT is_renewal OR expires_on IS NOT NULL),
  ADD CONSTRAINT enterprise_vendor_renewal_flag_ck CHECK (is_renewal OR renewal_of_id IS NULL),
  ADD FOREIGN KEY (org_id, vendor_id, renewal_of_id)
    REFERENCES enterprise_suite.vendor_compliance_credentials(org_id, vendor_id, id) ON DELETE RESTRICT;
