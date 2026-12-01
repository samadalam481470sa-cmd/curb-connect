-- 0140: concrete live operations (attention-flag read state).
--   * concrete_attention_reads: one row per (org, user, flag) recording that
--     the user has seen a derived attention flag (water added, returned
--     concrete, long wait, out-of-tolerance batch, past discharge limit).
--     Flags are computed from stored dispatch/telematics/quality records;
--     only the read fact is stored. Nothing here represents a sensor
--     reading, a position, or an ETA.
CREATE TABLE public.concrete_attention_reads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  user_id uuid NOT NULL,
  flag_key text NOT NULL CHECK (length(flag_key) BETWEEN 1 AND 200),
  read_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT concrete_attention_reads_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT concrete_attention_reads_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX concrete_attention_reads_org_id_user_id_flag_key_uq ON public.concrete_attention_reads(org_id, user_id, flag_key);
--> statement-breakpoint
CREATE INDEX concrete_attention_reads_org_id_idx ON public.concrete_attention_reads(org_id);
--> statement-breakpoint
CREATE INDEX concrete_attention_reads_org_id_user_id_idx ON public.concrete_attention_reads(org_id, user_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.concrete_attention_reads');
