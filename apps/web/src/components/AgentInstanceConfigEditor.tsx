import {
  RuntimeModelIdSchema,
  type AgentInstance,
  type RuntimeExecutionConfigV1,
  type ThinkingEffort,
  type WorkspaceAccessMode,
} from "@artoo/domain";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { SlidersHorizontal } from "lucide-react";
import { useId, useState } from "react";
import { useApi } from "../app/ApiContext.js";
import { instanceExecutionConfig, modelGuideForRuntime, runtimeDisplayName } from "../app/agentPresets.js";
import { queryKeys } from "../app/queryKeys.js";
import { newIdempotencyKey } from "../api/idempotency.js";
import { Button, Input, Modal, Select, useToast } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

export function AgentInstanceConfigEditor({
  instance,
  agentName,
  role,
}: {
  instance: AgentInstance;
  agentName?: string;
  role: string;
}): React.ReactNode {
  const api = useApi();
  const toast = useToast();
  const query = useQueryClient();
  const [open, setOpen] = useState(false);
  const current = instanceExecutionConfig(instance);
  const [model, setModel] = useState(current?.model ?? "");
  const [effort, setEffort] = useState<ThinkingEffort | "">(current?.thinking_effort ?? "");
  const [workspaceAccess, setWorkspaceAccess] = useState<WorkspaceAccessMode>(
    current?.workspace_access ?? "workspace_rw",
  );
  const [workspaceRoot, setWorkspaceRoot] = useState(instance.workspace_root ?? "");
  const [validationError, setValidationError] = useState<Error | null>(null);
  const datalistId = useId();
  const guide = modelGuideForRuntime(instance.runtime);

  const save = useMutation({
    mutationFn: async () => {
      const trimmedModel = model.trim();
      if (trimmedModel) {
        const parsed = RuntimeModelIdSchema.safeParse(trimmedModel);
        if (!parsed.success) {
          throw new Error(parsed.error.issues[0]?.message ?? "Invalid model identifier.");
        }
      }
      const nextConfig: RuntimeExecutionConfigV1 = {
        version: 1,
        model: trimmedModel || null,
        thinking_effort: effort || null,
        workspace_access: workspaceAccess,
      };
      const trimmedWorkspace = workspaceRoot.trim();
      return api.updateAgentInstance(
        instance.id,
        {
          execution_config: nextConfig,
          ...(trimmedWorkspace && trimmedWorkspace !== (instance.workspace_root ?? "")
            ? { workspace_root: trimmedWorkspace }
            : {}),
        },
        newIdempotencyKey(),
      );
    },
    onSuccess: async () => {
      toast.push({ tone: "success", message: "Runtime execution settings saved." });
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.bootstrap }),
        query.invalidateQueries({ queryKey: queryKeys.projectSquad() }),
      ]);
      setOpen(false);
    },
  });

  if (!["owner", "admin"].includes(role)) return null;

  const openEditor = (): void => {
    const latest = instanceExecutionConfig(instance);
    setModel(latest?.model ?? "");
    setEffort(latest?.thinking_effort ?? "");
    setWorkspaceAccess(latest?.workspace_access ?? "workspace_rw");
    setWorkspaceRoot(instance.workspace_root ?? "");
    setValidationError(null);
    save.reset();
    setOpen(true);
  };

  return (
    <>
      <Button size="sm" variant="secondary" iconLeft={SlidersHorizontal} onClick={openEditor}>
        Configure model & effort
      </Button>
      <Modal
        open={open}
        onClose={() => {
          if (!save.isPending) setOpen(false);
        }}
        title={`Configure ${agentName ?? instance.id}`}
      >
        <form
          className="resource-form u-stack"
          aria-label="Configure agent instance execution"
          onSubmit={(event) => {
            event.preventDefault();
            setValidationError(null);
            const trimmedModel = model.trim();
            if (trimmedModel) {
              const parsed = RuntimeModelIdSchema.safeParse(trimmedModel);
              if (!parsed.success) {
                setValidationError(new Error(parsed.error.issues[0]?.message ?? "Invalid model identifier."));
                return;
              }
            }
            if (!save.isPending) save.mutate();
          }}
        >
          <p className="resource-form__notice">
            Runtime: <strong>{runtimeDisplayName(instance.runtime)}</strong>. {guide.hint}
          </p>
          <Input
            label="Model (optional)"
            list={guide.suggestedModels.length > 0 ? datalistId : undefined}
            placeholder="CLI default (or type any model ID)"
            value={model}
            disabled={save.isPending}
            onChange={(event) => {
              setModel(event.target.value);
              setValidationError(null);
            }}
            helperText="Leave empty to use the CLI's default model. Pick a suggested model or enter a custom ID."
          />
          {guide.suggestedModels.length > 0 && (
            <datalist id={datalistId}>
              {guide.suggestedModels.map((candidate) => (
                <option key={candidate} value={candidate} />
              ))}
            </datalist>
          )}
          <div className="resource-form__grid">
            <Select
              label="Thinking effort"
              value={effort}
              disabled={save.isPending}
              onChange={(event) => setEffort(event.target.value as ThinkingEffort | "")}
            >
              <option value="">CLI default</option>
              {guide.supportedEfforts.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </Select>
            <Select
              label="Workspace access"
              value={workspaceAccess}
              disabled={save.isPending}
              onChange={(event) => setWorkspaceAccess(event.target.value as WorkspaceAccessMode)}
            >
              <option value="workspace_rw">Workspace RW (read & edit files)</option>
              <option value="readonly">Read-only (planning & code review)</option>
            </Select>
          </div>
          <Input
            label="Workspace root"
            value={workspaceRoot}
            disabled={save.isPending}
            onChange={(event) => setWorkspaceRoot(event.target.value)}
            helperText="Must stay within the allowed workspace roots configured on this Windows machine."
          />
          <ActionError error={validationError ?? save.error} />
          <div className="resource-form__actions">
            <Button disabled={save.isPending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={save.isPending}>
              Save settings
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
