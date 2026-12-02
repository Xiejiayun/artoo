CREATE TABLE requirement_independent_reviews (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  requirement_id text NOT NULL REFERENCES project_requirements(id),
  verification_id text NOT NULL REFERENCES requirement_verifications(id),
  version_ref_json jsonb NOT NULL,
  manifest_digest text NOT NULL,
  author_agent_id text NOT NULL REFERENCES agents(id),
  reviewer_agent_id text NOT NULL REFERENCES agents(id),
  outcome text NOT NULL CHECK (outcome IN ('approved', 'changes_requested')),
  findings_summary text NOT NULL,
  criteria_coverage_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL,
  CONSTRAINT requirement_independent_reviews_distinct_chk CHECK (author_agent_id <> reviewer_agent_id)
);
--> statement-breakpoint
CREATE INDEX requirement_independent_reviews_req_idx ON requirement_independent_reviews (organization_id, requirement_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE requirement_repair_attempts (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  requirement_id text NOT NULL REFERENCES project_requirements(id),
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  source_verification_id text REFERENCES requirement_verifications(id),
  trigger_reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'repaired', 'exhausted_escalated')),
  repair_task_id text REFERENCES tasks(id),
  escalated_idea_id text REFERENCES project_ideas(id),
  created_at timestamptz NOT NULL,
  CONSTRAINT requirement_repair_attempts_uniq UNIQUE (organization_id, requirement_id, attempt_number)
);
--> statement-breakpoint
CREATE INDEX requirement_repair_attempts_req_idx ON requirement_repair_attempts (organization_id, requirement_id, attempt_number DESC);
