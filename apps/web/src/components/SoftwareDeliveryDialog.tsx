import { TaskSpecSchema, type SkillRollout } from "@artoo/domain";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { newIdempotencyKey } from "../api/idempotency.js";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { useProject } from "../app/useProject.js";
import { Button, Input, Modal, Select, Textarea } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

export const softwareStages = [
  {
    label: "Requirements",
    query: "requirements",
    stage: "research",
    title: "Define scope and acceptance",
    artifact: "requirements",
    description: "Identify users, constraints, non-goals, dependencies and failure cases.",
    criterion: "The brief maps each user journey to a measurable acceptance check.",
  },
  {
    label: "Design",
    query: "frontend design",
    stage: "design",
    title: "Review the design and contracts",
    artifact: "design",
    description: "Specify interactions, data contracts, authorization boundaries and migration strategy.",
    criterion: "The design covers normal, empty, error and recovery states and records trade-offs.",
  },
  {
    label: "Implementation",
    query: "react",
    stage: "implementation",
    title: "Implement and test the change",
    artifact: "patch",
    description: "Implement the approved scope in a reviewable change with tests for important boundaries.",
    criterion: "A reproducible build, focused test results and the exact source revision are recorded.",
  },
  {
    label: "Validation",
    query: "webapp testing",
    stage: "validation",
    title: "Verify end-to-end behavior",
    artifact: "test_report",
    description: "Review the diff, run regression and end-to-end checks, and distinguish live evidence from fixtures.",
    criterion: "Record evidence for each acceptance check, unresolved risks and a release decision.",
  },
  {
    label: "Deployment",
    query: "deployment",
    stage: undefined,
    title: "Prepare release and recovery",
    artifact: "release_plan",
    description:
      "Identify the immutable candidate, environment, approvals, health checks, backup and rollback steps. Do not deploy from this task.",
    criterion: "Hand off a reviewed runbook for a separately authorized release and post-deploy verification.",
  },
] as const;

function reference(install: SkillRollout) {
  return `${install.source}/${install.skill_id}@${install.revision} (${install.runtime})`;
}

export function SoftwareDeliveryDialog({
  close,
  rollouts,
  error,
}: {
  close: () => void;
  rollouts?: SkillRollout[];
  error: unknown;
}) {
  const { bootstrap, projectId, setSelectedProjectId } = useProject();
  const [project, setProject] = useState(projectId ?? "");
  const [objective, setObjective] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [goalId, setGoalId] = useState<string>();
  const [goalKey, setGoalKey] = useState(newIdempotencyKey);
  const [planKey] = useState(newIdempotencyKey);
  const api = useApi();
  const query = useQueryClient();
  const navigate = useNavigate();
  const options = new Map<string, SkillRollout>();
  for (const install of rollouts ?? []) {
    if (
      !options.has(reference(install)) &&
      install.targets.some(({ status }) => status === "installed" || status === "unchanged")
    )
      options.set(reference(install), install);
  }
  const submit = useMutation({
    mutationFn: async () => {
      const criteria = acceptance
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const specs = softwareStages.map((stage, index) => {
        const hint = choices[stage.label];
        return TaskSpecSchema.parse({
          title: stage.title,
          development_stage: stage.stage,
          description: `${objective.trim()}\n${stage.description}${hint ? `\nOptional skill reference: ${hint}. Check local availability and review before use.` : ""}`,
          dependencies: index ? [{ ref: String(index - 1), type: "blocks" }] : [],
          acceptance_criteria: stage.stage === "validation" ? [stage.criterion, ...criteria] : [stage.criterion],
          expected_artifacts: [{ type: stage.artifact, description: stage.criterion }],
        });
      });
      const id =
        goalId ??
        (
          await api.createGoal(
            {
              project_id: project,
              title: objective.trim().split("\n")[0]!.slice(0, 120),
              objective: objective.trim(),
              priority: "p2",
              acceptance_criteria: criteria,
            },
            goalKey,
          )
        ).goal.id;
      setGoalId(id);
      void query.invalidateQueries({ queryKey: queryKeys.goals(project) });
      await api.proposePlan(
        id,
        {
          rationale:
            "Software delivery in five dependent stages. Skill references are advisory; release is separately authorized.",
          task_specs: specs,
        },
        planKey,
      );
      return id;
    },
    onSuccess: (id) => {
      void query.invalidateQueries({ queryKey: queryKeys.plans(id) });
      setSelectedProjectId(project);
      navigate(`/goals?goal=${encodeURIComponent(id)}`);
    },
  });
  const locked = submit.isPending || !!goalId;
  return (
    <Modal
      open
      title="Plan software delivery"
      onClose={() => {
        if (!submit.isPending) close();
      }}
      footer={
        <>
          <Button disabled={submit.isPending} onClick={close}>
            Close
          </Button>
          <Button
            variant="primary"
            loading={submit.isPending}
            disabled={!project || !objective.trim() || !acceptance.trim()}
            onClick={() => submit.mutate()}
          >
            {goalId ? "Retry proposal" : "Create goal & propose plan"}
          </Button>
        </>
      }
    >
      <div className="skill-dialog" onChange={() => setGoalKey(newIdempotencyKey())}>
        <p>
          Create a manual goal and five dependent tasks for review. Nothing runs or deploys until separately authorized.
        </p>
        <Select label="Project" value={project} disabled={locked} onChange={(event) => setProject(event.target.value)}>
          <option value="">Select project</option>
          {bootstrap.data?.projects.map((item) => (
            <option value={item.id} key={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
        <Input
          label="Delivery objective"
          disabled={locked}
          value={objective}
          maxLength={250}
          onChange={(event) => setObjective(event.target.value)}
        />
        <Textarea
          label="Acceptance checks"
          disabled={locked}
          value={acceptance}
          maxLength={4000}
          helperText="One check per line"
          onChange={(event) => setAcceptance(event.target.value)}
        />
        <p>
          Optional references from confirmed installs. Verify the chosen agent has the skill; this does not grant access
          or guarantee invocation.
        </p>
        <ActionError error={error} />
        {softwareStages.map((stage, index) => (
          <Select
            key={stage.label}
            label={`${index + 1}. ${stage.label}`}
            helperText={stage.title}
            disabled={locked || !options.size}
            value={choices[stage.label] ?? ""}
            onChange={(event) => setChoices({ ...choices, [stage.label]: event.target.value })}
          >
            <option value="">No skill reference</option>
            {Array.from(options, ([value, install]) => (
              <option key={value} value={value}>
                {install.skill_id} · {install.runtime} · {install.source} @ {install.revision.slice(0, 8)}
              </option>
            ))}
          </Select>
        ))}
        {goalId && submit.isError && (
          <p>
            <Link to={`/goals?goal=${encodeURIComponent(goalId)}`}>Goal created</Link>. Retry the proposal without
            creating a second goal.
          </p>
        )}
        <ActionError error={submit.error} />
      </div>
    </Modal>
  );
}
