import type { Goal, Plan } from "@artoo/domain";
import { Check, Clock3 } from "lucide-react";

/** Saved milestones only; this deliberately has no simulated progress clock. */
export function PlanningStages({
  goal,
  plans,
  automatic,
}: {
  goal: Goal;
  plans?: Plan[];
  automatic: boolean;
}): React.ReactNode {
  const accepted = plans?.find((plan) => plan.id === goal.current_plan_id && plan.status === "accepted");
  const proposed = plans?.some((plan) => plan.status === "proposed");
  const stages: Array<{ title: string; state: string; tone: "done" | "active" | "pending" }> = [
    { title: "Describe outcome", state: "Saved", tone: "done" },
    {
      title: "Plan together",
      state:
        plans === undefined ? "Awaiting observation" : plans.length > 0 ? "Proposal recorded" : "Awaiting proposal",
      tone: plans && plans.length > 0 ? "done" : "active",
    },
    {
      title: automatic ? "Authorized plan decision" : "Review & accept",
      state: accepted
        ? "Accepted"
        : proposed
          ? automatic
            ? "Managed by goal policy"
            : "Needs your review"
          : "Not accepted",
      tone: accepted ? "done" : proposed ? "active" : "pending",
    },
    {
      title: "Create team tasks",
      state: accepted?.materialized_at ? "Tasks recorded" : "No materialized plan",
      tone: accepted?.materialized_at ? "done" : accepted ? "active" : "pending",
    },
  ];
  return (
    <ol className="cowork-planning-stages" aria-label="Planning milestones">
      {stages.map((stage, index) => (
        <li key={stage.title} data-stage-state={stage.tone}>
          <span aria-hidden="true">
            {stage.tone === "done" ? <Check size={12} /> : stage.tone === "active" ? <Clock3 size={12} /> : index + 1}
          </span>
          <div>
            <strong>{stage.title}</strong>
            <small>{stage.state}</small>
          </div>
        </li>
      ))}
    </ol>
  );
}
