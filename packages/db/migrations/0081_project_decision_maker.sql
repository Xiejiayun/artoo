CREATE TABLE project_authorizations (
  project_id text PRIMARY KEY REFERENCES projects(id),
  organization_id text NOT NULL REFERENCES organizations(id),
  version integer NOT NULL CHECK (version >= 1),
  mode text NOT NULL CHECK (mode IN ('key_checkpoints', 'delegated_team')),
  status text NOT NULL CHECK (status IN ('active', 'revoked')),
  decision_maker_agent_id text REFERENCES agents(id),
  authorized_by_user_id text NOT NULL REFERENCES users(id),
  scope jsonb NOT NULL,
  revoked_at timestamptz,
  revoked_by_user_id text REFERENCES users(id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT project_authorizations_delegated_dm_chk CHECK (
    mode <> 'delegated_team' OR (status = 'active' AND decision_maker_agent_id IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX project_authorizations_org_idx ON project_authorizations (organization_id, status);
--> statement-breakpoint
CREATE TABLE project_decisions (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  authorization_version integer NOT NULL CHECK (authorization_version >= 0),
  authorized_by_user_id text NOT NULL REFERENCES users(id),
  decider_kind text NOT NULL CHECK (decider_kind IN ('user', 'decision_maker_agent')),
  decider_user_id text REFERENCES users(id),
  decider_agent_id text REFERENCES agents(id),
  subject_kind text NOT NULL CHECK (subject_kind IN ('disagreement', 'plan_split', 'auto_repair', 'release_gate', 'escalation')),
  subject_id text NOT NULL,
  subject_revision integer NOT NULL CHECK (subject_revision >= 1),
  outcome text NOT NULL CHECK (outcome IN ('approved', 'rejected', 'resolved', 'escalated')),
  rationale text NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT project_decisions_attribution_chk CHECK (
    (decider_kind = 'user' AND decider_user_id IS NOT NULL AND decider_agent_id IS NULL) OR
    (decider_kind = 'decision_maker_agent' AND decider_agent_id IS NOT NULL AND decider_user_id IS NULL)
  ),
  CONSTRAINT project_decisions_subject_uniq UNIQUE (organization_id, project_id, subject_kind, subject_id, subject_revision)
);
--> statement-breakpoint
CREATE INDEX project_decisions_project_idx ON project_decisions (organization_id, project_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE FUNCTION artoo_project_decisions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Project decisions are immutable audit records'; END $$;
--> statement-breakpoint
CREATE TRIGGER project_decisions_immutable BEFORE UPDATE OR DELETE ON project_decisions FOR EACH ROW EXECUTE FUNCTION artoo_project_decisions_immutable();
