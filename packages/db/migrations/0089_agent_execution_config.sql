ALTER TABLE runs ADD COLUMN execution_config jsonb;
--> statement-breakpoint
ALTER TABLE runs ADD CONSTRAINT runs_execution_config_chk
  CHECK (
    execution_config IS NULL OR
    (jsonb_typeof(execution_config) = 'object' AND execution_config -> 'version' = '1'::jsonb) IS TRUE
  );
