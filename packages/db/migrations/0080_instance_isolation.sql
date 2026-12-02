ALTER TABLE agent_instances ADD COLUMN memory_scope text NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE agent_instances
SET memory_scope = CASE
  WHEN project_id IS NOT NULL THEN 'project:' || project_id || ':instance:' || id
  ELSE 'unassigned:instance:' || id
END
WHERE memory_scope = '';
--> statement-breakpoint
CREATE INDEX agent_instances_memory_scope_idx ON agent_instances (organization_id, memory_scope);
