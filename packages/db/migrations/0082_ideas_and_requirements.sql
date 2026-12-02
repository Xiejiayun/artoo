CREATE TABLE project_ideas (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  title text NOT NULL,
  prompt text NOT NULL,
  status text NOT NULL CHECK (status IN ('discussing', 'paused', 'ready_to_split', 'materialized')),
  discussion_mode text NOT NULL CHECK (discussion_mode IN ('auto', 'step')),
  current_round integer NOT NULL DEFAULT 1 CHECK (current_round >= 0),
  max_rounds integer NOT NULL DEFAULT 5 CHECK (max_rounds >= 1 AND max_rounds <= 20),
  proposal_summary text,
  split_draft_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  source_task_id text REFERENCES tasks(id),
  source_requirement_id text,
  created_by_user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX project_ideas_project_idx ON project_ideas (organization_id, project_id, updated_at DESC, id DESC);
--> statement-breakpoint
CREATE TABLE idea_messages (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  idea_id text NOT NULL REFERENCES project_ideas(id),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
  actor_id text NOT NULL,
  round integer NOT NULL CHECK (round >= 0),
  body text NOT NULL,
  created_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX idea_messages_idea_idx ON idea_messages (organization_id, idea_id, created_at ASC, id ASC);
--> statement-breakpoint
CREATE TABLE idea_disagreements (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  idea_id text NOT NULL REFERENCES project_ideas(id),
  idea_revision integer NOT NULL CHECK (idea_revision >= 1),
  question text NOT NULL,
  positions_summary text NOT NULL DEFAULT '',
  options_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL CHECK (status IN ('open', 'resolved')),
  resolution_text text,
  resolution_decision_id text REFERENCES project_decisions(id),
  resolved_by_user_id text REFERENCES users(id),
  resolved_by_agent_id text REFERENCES agents(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL,
  CONSTRAINT idea_disagreements_resolution_chk CHECK (
    status = 'open' OR (
      resolution_text IS NOT NULL AND
      resolution_decision_id IS NOT NULL AND
      ((resolved_by_user_id IS NOT NULL AND resolved_by_agent_id IS NULL) OR
       (resolved_by_agent_id IS NOT NULL AND resolved_by_user_id IS NULL))
    )
  )
);
--> statement-breakpoint
CREATE INDEX idea_disagreements_idea_idx ON idea_disagreements (organization_id, idea_id, status, created_at ASC);
--> statement-breakpoint
CREATE TABLE project_requirements (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  project_id text NOT NULL REFERENCES projects(id),
  source_idea_id text REFERENCES project_ideas(id),
  code text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  acceptance_criteria jsonb NOT NULL DEFAULT '[]'::jsonb,
  priority text NOT NULL DEFAULT 'p2' CHECK (priority IN ('p0', 'p1', 'p2', 'p3')),
  owner_role text NOT NULL DEFAULT 'coding',
  stage text NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'dev', 'review', 'ready_to_ship', 'pr_open', 'merged', 'released')),
  latest_verification_id text,
  delivery_ref text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT project_requirements_code_uniq UNIQUE (organization_id, project_id, code)
);
--> statement-breakpoint
CREATE INDEX project_requirements_project_idx ON project_requirements (organization_id, project_id, created_at DESC, id DESC);
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN requirement_id text REFERENCES project_requirements(id);
--> statement-breakpoint
CREATE INDEX tasks_requirement_idx ON tasks (requirement_id);
