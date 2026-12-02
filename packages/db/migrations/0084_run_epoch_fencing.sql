CREATE TABLE run_epoch_leases (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  task_id text NOT NULL REFERENCES tasks(id),
  run_id text NOT NULL REFERENCES runs(id),
  computer_id text NOT NULL REFERENCES computers(id),
  agent_instance_id text NOT NULL REFERENCES agent_instances(id),
  epoch integer NOT NULL CHECK (epoch >= 1),
  status text NOT NULL CHECK (status IN ('active', 'stop_requested', 'expired_uncertain', 'closed_confirmed', 'fenced')),
  lease_expires_at timestamptz NOT NULL,
  stop_requested_at timestamptz,
  process_closure_confirmed boolean NOT NULL DEFAULT false,
  closure_confirmed_at timestamptz,
  last_heartbeat_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT run_epoch_leases_task_epoch_uniq UNIQUE (organization_id, task_id, epoch),
  CONSTRAINT run_epoch_leases_run_uniq UNIQUE (run_id)
);
--> statement-breakpoint
CREATE INDEX run_epoch_leases_task_idx ON run_epoch_leases (organization_id, task_id, epoch DESC);
