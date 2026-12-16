import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Bot, Check, FileCheck2, Plus, ShieldCheck } from "lucide-react";
import {
  RuntimeModelIdSchema,
  SkillManifestSchema,
  summarizeSkillPermissions,
  type AgentInstance,
  type AgentRuntime,
  type Capability,
  type CliDiscoveryInventoryV1,
  type PermissionSummary,
  type RuntimeExecutionConfigV1,
  type ThinkingEffort,
  type WorkspaceAccessMode,
} from "@artoo/domain";
import { useApi } from "../app/ApiContext.js";
import { isRestrictedSingleTurnRuntime, modelGuideForRuntime, runtimeDisplayName } from "../app/agentPresets.js";
import { queryKeys } from "../app/queryKeys.js";
import { newIdempotencyKey } from "../api/idempotency.js";
import { useProject } from "../app/useProject.js";
import { Badge, Button, Input, Modal, Select, Textarea, useToast } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import { CAPABILITY_LABELS } from "./taskPresentation.js";
import "../ui/resource-management.css";

export function AgentRegistration({
  computerId,
  computerName,
  runtimes,
  cliDiscovery,
  allowedRoots = [],
  preferredAgentId,
  openRequest = false,
  onOpened,
}: {
  computerId: string;
  computerName?: string;
  runtimes: AgentRuntime[];
  cliDiscovery?: CliDiscoveryInventoryV1 | null;
  allowedRoots?: string[];
  preferredAgentId?: string;
  openRequest?: boolean;
  onOpened?: () => void;
}): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const [open, setOpen] = useState(false);
  const [runtime, setSelectedRuntime] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [name, setName] = useState("");
  const [capabilities, setCapabilities] = useState("");
  const [model, setModel] = useState("");
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort | "">("");
  const [workspaceAccess, setWorkspaceAccess] = useState<WorkspaceAccessMode | "">("");
  const [validationError, setValidationError] = useState<Error | null>(null);
  const [agentId, setAgentId] = useState("");
  const [instanceProjectId, setInstanceProjectId] = useState("");
  const modelListId = useId();
  const { bootstrap, projectId } = useProject();
  const agents = bootstrap.data?.agents ?? [];
  const selectedAgent = agents.find((agent) => agent.id === agentId);
  const creatingAgent = agentId === "__new__";
  const discoveryEntryFor = (runtimeId: string) => cliDiscovery?.entries.find((entry) => entry.id === runtimeId);
  const isSingleTurnItem = (item: AgentRuntime): boolean =>
    isRestrictedSingleTurnRuntime(item.runtime, {
      advertisedRuntime: item,
      discoveryEntry: discoveryEntryFor(item.runtime),
    });
  const selectedRuntimeEntry = runtimes.find((item) => item.runtime === runtime);
  const singleTurnSelected = selectedRuntimeEntry
    ? isSingleTurnItem(selectedRuntimeEntry)
    : isRestrictedSingleTurnRuntime(runtime, { discoveryEntry: discoveryEntryFor(runtime) });
  const modelGuide = modelGuideForRuntime(runtime);
  const setRuntime = (next: string): void => {
    if (next === runtime) return;
    setSelectedRuntime(next);
    setModel("");
    setThinkingEffort("");
  };
  const compatible = (item: AgentRuntime): boolean =>
    item.status === "available" &&
    (!selectedAgent ||
      (isSingleTurnItem(item)
        ? selectedAgent.capabilities.length === 0
        : selectedAgent.capabilities.every((capability) => item.capabilities.includes(capability))));
  const mutation = useMutation({
    mutationFn: () => {
      const trimmedModel = model.trim();
      if (trimmedModel && !RuntimeModelIdSchema.safeParse(trimmedModel).success) {
        throw new Error("Model ID contains unsupported characters or spaces.");
      }
      const executionConfig: RuntimeExecutionConfigV1 | undefined =
        trimmedModel || thinkingEffort || workspaceAccess
          ? {
              version: 1,
              ...(trimmedModel ? { model: trimmedModel } : {}),
              ...(thinkingEffort ? { thinking_effort: thinkingEffort } : {}),
              ...(workspaceAccess ? { workspace_access: workspaceAccess } : {}),
            }
          : undefined;
      return api.registerAgent(
        computerId,
        {
          runtime,
          workspace_root: workspace.trim(),
          project_id: instanceProjectId || null,
          ...(executionConfig ? { execution_config: executionConfig } : {}),
          ...(creatingAgent
            ? {
                display_name: name.trim() || undefined,
                ...(singleTurnSelected
                  ? { capabilities: [] }
                  : capabilities.trim()
                    ? {
                        capabilities: capabilities
                          .split(",")
                          .map((item) => item.trim())
                          .filter(Boolean) as Capability[],
                      }
                    : {}),
              }
            : { agent_id: agentId }),
        },
        newIdempotencyKey(),
      );
    },
    onSuccess: async () => {
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.bootstrap }),
        query.invalidateQueries({ queryKey: queryKeys.projectSquad() }),
      ]);
      setOpen(false);
      setName("");
      setCapabilities("");
      setModel("");
      setThinkingEffort("");
      setWorkspaceAccess("");
      setValidationError(null);
    },
  });
  const openForm = (): void => {
    mutation.reset();
    setValidationError(null);
    const agent = agents.find((item) => item.id === preferredAgentId) ?? agents[0];
    setAgentId(agent?.id ?? "__new__");
    setRuntime(
      runtimes.find(
        (item) =>
          item.status === "available" &&
          (!agent ||
            (isSingleTurnItem(item)
              ? agent.capabilities.length === 0
              : agent.capabilities.every((capability) => item.capabilities.includes(capability)))),
      )?.runtime ?? "",
    );
    setWorkspace(allowedRoots[0] ?? "");
    setInstanceProjectId(projectId ?? "");
    setModel("");
    setThinkingEffort("");
    setWorkspaceAccess("");
    setOpen(true);
  };
  useEffect(() => {
    if (openRequest && bootstrap.data) {
      openForm();
      onOpened?.();
    }
    // A request is consumed once; ordinary heartbeat refreshes must not reset a form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest, !!bootstrap.data]);
  if (!["owner", "admin"].includes(bootstrap.data?.user.role ?? "")) return null;
  const validRuntime = runtimes.some((item) => item.runtime === runtime && compatible(item));
  const validAgent = creatingAgent || !!selectedAgent;
  return (
    <>
      <Button iconLeft={Plus} size="sm" onClick={openForm}>
        Create instance
      </Button>
      {mutation.isSuccess && (
        <p className="resource-success" role="status">
          <Check size={15} aria-hidden="true" />
          Instance created. Find it in your Agent Squad.
        </p>
      )}
      <Modal
        open={open}
        onClose={() => {
          if (!mutation.isPending) setOpen(false);
        }}
        title="Create agent instance"
      >
        <form
          aria-label="Create agent instance"
          className="resource-form"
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
            if (!mutation.isPending && validAgent && validRuntime && workspace.trim()) mutation.mutate();
          }}
        >
          <div className="resource-form__intro">
            <Bot size={22} aria-hidden="true" />
            <div>
              <strong>{computerName ?? "This machine"}</strong>
              <p>An instance gives an Agent a runtime and workspace on this machine.</p>
            </div>
          </div>
          <Select
            label="Project squad"
            disabled={mutation.isPending}
            value={instanceProjectId}
            onChange={(event) => setInstanceProjectId(event.target.value)}
          >
            <option value="">Unassigned</option>
            {bootstrap.data?.projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
          <p className="resource-form__notice">
            This instance only accepts work from its project. Create another instance with a separate workspace to use
            the same Agent in another project.
          </p>
          <Select
            label="Agent"
            required
            disabled={mutation.isPending}
            value={agentId}
            onChange={(event) => {
              const id = event.target.value,
                agent = agents.find((item) => item.id === id);
              setAgentId(id);
              setRuntime(
                runtimes.find(
                  (item) =>
                    item.status === "available" &&
                    (!agent ||
                      (isSingleTurnItem(item)
                        ? agent.capabilities.length === 0
                        : agent.capabilities.every((capability) => item.capabilities.includes(capability)))),
                )?.runtime ?? "",
              );
            }}
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.display_name}
              </option>
            ))}
            <option value="__new__">+ Create a new Agent</option>
          </Select>
          {selectedAgent && (
            <p className="resource-form__notice">
              Uses <strong>{selectedAgent.display_name}</strong> from your Agent library. Its identity and capabilities
              stay the same across instances.
            </p>
          )}
          {creatingAgent && (
            <Input
              label="Agent display name"
              placeholder="e.g. Frontend engineer"
              disabled={mutation.isPending}
              value={name}
              onChange={(event) => setName(event.target.value)}
              helperText="A reusable identity for this Agent across machines."
            />
          )}
          {runtimes.length === 0 && (
            <p className="resource-form__notice" role="status">
              No runtimes reported yet. Connect this machine and install a supported CLI to continue.
            </p>
          )}
          <Select
            label="Agent runtime"
            required
            disabled={mutation.isPending}
            value={runtime}
            onChange={(event) => setRuntime(event.target.value)}
          >
            <option value="">Choose runtime</option>
            {runtimes.map((item) => (
              <option key={item.id} value={item.runtime} disabled={!compatible(item)}>
                {item.runtime}
                {isSingleTurnItem(item) ? " (manual single-turn only)" : ""} ·{" "}
                {compatible(item)
                  ? "available"
                  : item.status !== "available"
                    ? item.status
                    : "incompatible capabilities"}
              </option>
            ))}
          </Select>
          {singleTurnSelected && (
            <p className="resource-form__notice" role="status">
              This runtime is reported in single-turn text-only mode (no workspace tools, empty capabilities, standalone
              manual tasks only).
            </p>
          )}
          {selectedAgent && runtimes.length > 0 && !runtimes.some(compatible) && (
            <p className="resource-form__notice" role="status">
              No available runtime on this machine supports all of {selectedAgent.display_name}'s capabilities. Choose
              another Agent or connect a compatible runtime.
            </p>
          )}
          <Input
            label="Agent workspace path"
            required
            disabled={mutation.isPending}
            value={workspace}
            onChange={(event) => setWorkspace(event.target.value)}
            helperText={
              allowedRoots.length
                ? `Allowed folders: ${allowedRoots.join(", ")}`
                : "An absolute folder path allowed by this machine. Reconnect with the latest daemon to choose its reported folders."
            }
          />
          {allowedRoots.length > 1 && (
            <div className="action-row" aria-label="Allowed workspace folders">
              {allowedRoots.map((root) => (
                <Button key={root} size="sm" disabled={mutation.isPending} onClick={() => setWorkspace(root)}>
                  {root}
                </Button>
              ))}
            </div>
          )}
          {!singleTurnSelected && runtime && (
            <div className="u-stack-sm" aria-label="Execution settings">
              <Input
                label="Model (optional)"
                list={modelGuide.suggestedModels.length > 0 ? modelListId : undefined}
                placeholder="CLI default (or type any model ID)"
                disabled={mutation.isPending}
                value={model}
                onChange={(event) => {
                  setModel(event.target.value);
                  setValidationError(null);
                }}
                helperText={`${runtimeDisplayName(runtime)}: ${modelGuide.hint}`}
              />
              {modelGuide.suggestedModels.length > 0 && (
                <datalist id={modelListId}>
                  {modelGuide.suggestedModels.map((candidate) => (
                    <option key={candidate} value={candidate} />
                  ))}
                </datalist>
              )}
              <div className="resource-form__grid">
                <Select
                  label="Thinking effort"
                  disabled={mutation.isPending}
                  value={thinkingEffort}
                  onChange={(event) => setThinkingEffort(event.target.value as ThinkingEffort | "")}
                >
                  <option value="">CLI default</option>
                  {modelGuide.supportedEfforts.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Workspace access"
                  disabled={mutation.isPending}
                  value={workspaceAccess}
                  onChange={(event) => setWorkspaceAccess(event.target.value as WorkspaceAccessMode | "")}
                >
                  <option value="">Runtime default (Workspace RW)</option>
                  <option value="workspace_rw">Workspace RW (read & edit files)</option>
                  <option value="readonly">Read-only (planning & code review)</option>
                </Select>
              </div>
            </div>
          )}
          {creatingAgent && !singleTurnSelected && (
            <details className="resource-details">
              <summary>Advanced configuration</summary>
              <Input
                label="Agent capabilities (optional)"
                disabled={mutation.isPending}
                helperText="Comma-separated; leave empty to use the runtime's capabilities"
                value={capabilities}
                onChange={(event) => setCapabilities(event.target.value)}
              />
            </details>
          )}
          <ActionError error={validationError ?? mutation.error} />
          <div className="resource-form__actions">
            <Button disabled={mutation.isPending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={mutation.isPending}
              disabled={!validAgent || !validRuntime || !workspace.trim()}
            >
              Create instance
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

export function AgentEnabledControl({ instance }: { instance: AgentInstance }): React.ReactNode {
  const api = useApi();
  const toast = useToast();
  const query = useQueryClient();
  const bootstrap = useQuery({ queryKey: queryKeys.bootstrap, queryFn: () => api.bootstrap() });
  const disabled = instance.config.enabled === false || instance.status === "disabled";
  const mutation = useMutation({
    mutationFn: (enabled: boolean) => api.setAgentEnabled(instance.id, enabled, newIdempotencyKey()),
    onSuccess: async (_, enabled) => {
      toast.push({
        tone: "success",
        message: enabled ? "Agent enabled for future assignments." : "Agent disabled for future assignments.",
      });
      await query.invalidateQueries({ queryKey: queryKeys.bootstrap });
    },
  });
  if (!["owner", "admin"].includes(bootstrap.data?.user.role ?? "")) return null;
  return (
    <div className="resource-enabled-control">
      <span>{disabled ? "Enable to accept new assignments" : "Enabled for future assignments"}</span>
      <Button size="sm" loading={mutation.isPending} onClick={() => mutation.mutate(disabled)}>
        {disabled ? "Enable agent" : "Disable agent"}
      </Button>
      <ActionError error={mutation.error} />
    </div>
  );
}

export function SkillPermissionSummary({ permissions }: { permissions: PermissionSummary }): React.ReactNode {
  const groups: [string, string[]][] = [
    ["Files to read", permissions.filesystem.read],
    ["Files to write", permissions.filesystem.write],
    ["Network destinations", permissions.network.outbound],
    ["Secret references", permissions.secrets],
    ["External services", permissions.external_services],
  ];
  return (
    <div className="resource-permissions">
      {permissions.categories.length === 0 && permissions.approval_risks.length === 0 && (
        <p>No additional permissions declared.</p>
      )}
      {groups
        .filter(([, entries]) => entries.length > 0)
        .map(([label, entries]) => (
          <section key={label}>
            <h4>{label}</h4>
            <ul>
              {entries.map((entry, index) => (
                <li key={`${entry}-${index}`}>
                  <code>{entry}</code>
                </li>
              ))}
            </ul>
          </section>
        ))}
      {permissions.high_risk_actions.length > 0 && (
        <section>
          <h4>High-risk actions</h4>
          <ul>
            {permissions.high_risk_actions.map((item, index) => (
              <li key={`${item.action}-${index}`}>
                <span>{item.action}</span>
                <Badge tone={item.risk === "high" ? "danger" : item.risk === "medium" ? "warning" : "success"}>
                  {item.risk} risk
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
      {permissions.approval_risks.length > 0 && (
        <section>
          <h4>Approval requirements</h4>
          <ul>
            {permissions.approval_risks.map((item, index) => (
              <li key={`${item.action}-${index}`}>
                <div>
                  <strong>{item.action}</strong>
                  {item.reason && <p>{item.reason}</p>}
                </div>
                <Badge tone={item.risk === "high" ? "danger" : item.risk === "medium" ? "warning" : "success"}>
                  {item.risk} risk
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function SkillInstallForm(): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const { bootstrap, projectId, project } = useProject();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("project");
  const [manifest, setManifest] = useState("");
  const [preview, setPreview] = useState<ReturnType<typeof SkillManifestSchema.parse> | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const mutation = useMutation({
    mutationFn: () =>
      api.installSkill(
        { project_id: scope === "project" ? projectId : null, manifest: preview!, enabled: true },
        newIdempotencyKey(),
      ),
    onSuccess: async () => {
      await query.invalidateQueries({ queryKey: queryKeys.skillInstalls });
      setManifest("");
      setPreview(null);
      setOpen(false);
    },
  });
  const review = (): void => {
    setError(null);
    mutation.reset();
    try {
      const parsed = SkillManifestSchema.safeParse(JSON.parse(manifest));
      if (!parsed.success)
        throw new Error(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      setPreview(parsed.data);
    } catch (cause) {
      setPreview(null);
      setError(cause instanceof Error ? cause : new Error(String(cause)));
    }
  };
  if (!["owner", "admin"].includes(bootstrap.data?.user.role ?? "")) return null;
  const permissions = preview ? summarizeSkillPermissions(preview) : null;
  return (
    <>
      <Button
        variant="primary"
        iconLeft={Plus}
        onClick={() => {
          mutation.reset();
          setOpen(true);
        }}
      >
        Install a skill manifest
      </Button>
      {mutation.isSuccess && (
        <span className="resource-success" role="status">
          Skill installed.
        </span>
      )}
      <Modal
        open={open}
        onClose={() => {
          if (!mutation.isPending) setOpen(false);
        }}
        title="Install a skill"
      >
        <div className="resource-form">
          <ol className="resource-steps" aria-label="Install steps">
            <li aria-current={preview ? undefined : "step"}>
              <span>1</span>Add manifest
            </li>
            <li aria-current={preview ? "step" : undefined}>
              <span>2</span>Review access
            </li>
          </ol>
          {!preview ? (
            <>
              <div className="resource-form__intro">
                <FileCheck2 size={22} aria-hidden="true" />
                <p>Paste a skill manifest to review its capabilities and requested access.</p>
              </div>
              <Select label="Install scope" value={scope} onChange={(event) => setScope(event.target.value)}>
                <option value="project">Current project{project ? ` · ${project.name}` : ""}</option>
                <option value="organization">Organization</option>
              </Select>
              <Textarea
                label="Skill manifest (JSON)"
                rows={8}
                value={manifest}
                spellCheck={false}
                onChange={(event) => {
                  setManifest(event.target.value);
                  setPreview(null);
                  setError(null);
                }}
                placeholder={
                  '{"api_version":"v1alpha1","id":"my-skill","name":"My skill","version":"1.0.0","capabilities":["test.run"],"compatible_runtimes":["codex"]}'
                }
              />
              <ActionError error={error} />
              <div className="resource-form__actions">
                <Button onClick={() => setOpen(false)}>Cancel</Button>
                <Button variant="primary" disabled={!manifest.trim()} onClick={review}>
                  Review manifest
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="resource-form__intro">
                <ShieldCheck size={24} aria-hidden="true" />
                <div>
                  <h3>{preview.name}</h3>
                  <p>
                    Version {preview.version} ·{" "}
                    {scope === "project" ? (project?.name ?? "Current project") : "Organization"}
                  </p>
                </div>
                <Badge
                  tone={
                    permissions?.risk === "high" ? "danger" : permissions?.risk === "medium" ? "warning" : "success"
                  }
                >
                  {permissions?.risk} risk
                </Badge>
              </div>
              {preview.description && <p className="resource-description">{preview.description}</p>}
              <div className="resource-review-facts">
                <div>
                  <h4>Capabilities</h4>
                  <p>
                    {preview.capabilities.map((capability) => CAPABILITY_LABELS[capability] ?? capability).join(", ") ||
                      "None declared"}
                  </p>
                </div>
                <div>
                  <h4>Compatible runtimes</h4>
                  <p>{preview.compatible_runtimes.join(", ")}</p>
                </div>
              </div>
              {permissions && <SkillPermissionSummary permissions={permissions} />}
              <details className="resource-details">
                <summary>Manifest source</summary>
                <pre className="resource-source">{JSON.stringify(preview, null, 2)}</pre>
              </details>
              <p className="resource-form__notice">
                Register this manifest for compatible agents in{" "}
                {scope === "project" ? (project?.name ?? "the current project") : "your organization"}. Runtime tools
                and skill instructions require separate configuration.
              </p>
              <ActionError error={mutation.error} />
              <div className="resource-form__actions">
                <Button disabled={mutation.isPending} onClick={() => setPreview(null)}>
                  Back to manifest
                </Button>
                <Button
                  variant="primary"
                  loading={mutation.isPending}
                  disabled={scope === "project" && !projectId}
                  onClick={() => {
                    if (!mutation.isPending) mutation.mutate();
                  }}
                >
                  Install reviewed skill
                </Button>
              </div>
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
