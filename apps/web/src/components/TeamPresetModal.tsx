import {
  RECOMMENDED_TEAM_PRESETS_V1,
  RuntimeModelIdSchema,
  type ThinkingEffort,
  type WorkspaceAccessMode,
} from "@artoo/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Sparkles } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useApi } from "../app/ApiContext.js";
import {
  PRIMARY_CLI_RUNTIMES,
  buildProvisionMembers,
  createEditableSlotsFromPreset,
  getRecommendedTeamPreset,
  modelGuideForRuntime,
  runtimeDisplayName,
  type EditableTeamSlot,
} from "../app/agentPresets.js";
import { queryKeys } from "../app/queryKeys.js";
import { useDaemons } from "../app/useDaemons.js";
import type { BootstrapResponse } from "../api/types.js";
import { Badge, Button, Input, Modal, Select, Textarea, useToast } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

export interface TeamPresetModalProps {
  open: boolean;
  onClose: () => void;
  bootstrap: BootstrapResponse;
  defaultProjectId?: string;
  defaultComputerId?: string;
  onProvisioned?: (result: { projectId: string; count: number }) => void;
}

export function TeamPresetModal({
  open,
  onClose,
  bootstrap,
  defaultProjectId,
  defaultComputerId,
  onProvisioned,
}: TeamPresetModalProps): React.ReactNode {
  const api = useApi();
  const toast = useToast();
  const query = useQueryClient();
  const daemons = useDaemons({ enabled: open });
  const presetsQuery = useQuery({
    queryKey: ["team-presets"] as const,
    queryFn: async () => {
      try {
        return await api.listTeamPresets();
      } catch {
        return { presets: [...RECOMMENDED_TEAM_PRESETS_V1] };
      }
    },
    enabled: open,
    staleTime: 60_000,
  });

  const activePreset = getRecommendedTeamPreset(presetsQuery.data?.presets);
  const computers = bootstrap.computers;
  const initialProjectId = defaultProjectId ?? bootstrap.projects[0]?.id ?? "";
  const onlineComputer =
    computers.find((c) => c.id === defaultComputerId) ??
    computers.find((c) => {
      const daemon = daemons.data?.daemons.find((d) => d.computer_id === c.id);
      return daemon ? daemon.connected && daemon.status === "online" : c.status === "online";
    }) ??
    computers[0];

  const [projectId, setProjectId] = useState(initialProjectId);
  const [computerId, setComputerId] = useState(onlineComputer?.id ?? "");
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [slots, setSlots] = useState<EditableTeamSlot[]>(() => createEditableSlotsFromPreset(activePreset));
  const [validationError, setValidationError] = useState<Error | null>(null);
  const idPrefix = useId();

  const computerRuntimesQuery = useQuery({
    queryKey: queryKeys.computerRuntimes(computerId),
    queryFn: () => api.listComputerRuntimes(computerId),
    enabled: open && !!computerId,
  });

  const selectedDaemon = daemons.data?.daemons.find((d) => d.computer_id === computerId);
  const selectedProject = bootstrap.projects.find((p) => p.id === projectId);
  const allowedRoots = selectedDaemon?.workspace_roots?.paths ?? [];

  const availableRuntimes = useMemo(() => {
    const runtimeEntries = computerRuntimesQuery.data?.runtimes ?? selectedDaemon?.runtimes ?? [];
    return runtimeEntries.filter((entry) => entry.status === "available");
  }, [computerRuntimesQuery.data?.runtimes, selectedDaemon?.runtimes]);

  const availableRuntimeIds = useMemo(
    () => new Set(availableRuntimes.map((entry) => entry.runtime)),
    [availableRuntimes],
  );

  const advertisedCapabilitiesByRuntime = useMemo(() => {
    const map = new Map<string, readonly string[]>();
    for (const entry of availableRuntimes) {
      map.set(entry.runtime, entry.capabilities);
    }
    return map;
  }, [availableRuntimes]);

  const runtimeChoices = useMemo(() => {
    const ordered: string[] = [...PRIMARY_CLI_RUNTIMES];
    for (const entry of availableRuntimes) {
      if (!ordered.includes(entry.runtime)) ordered.push(entry.runtime);
    }
    return ordered;
  }, [availableRuntimes]);

  // Reset form defaults cleanly each time the modal opens.
  useEffect(() => {
    if (!open) return;
    const nextProjectId = defaultProjectId ?? bootstrap.projects[0]?.id ?? "";
    const nextComputer =
      computers.find((c) => c.id === defaultComputerId) ?? computers.find((c) => c.status === "online") ?? computers[0];
    setProjectId(nextProjectId);
    setComputerId(nextComputer?.id ?? "");
    const proj = bootstrap.projects.find((p) => p.id === nextProjectId);
    const daemon = daemons.data?.daemons.find((d) => d.computer_id === nextComputer?.id);
    setWorkspaceRoot(daemon?.workspace_roots?.paths[0] ?? proj?.default_workspace ?? "");
    setSlots(createEditableSlotsFromPreset(activePreset));
    setValidationError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultProjectId, defaultComputerId]);

  // Fill empty workspace root once daemon workspace_roots or selected project arrives.
  useEffect(() => {
    if (!open || workspaceRoot.trim()) return;
    const candidate = allowedRoots[0] ?? selectedProject?.default_workspace ?? "";
    if (candidate) setWorkspaceRoot(candidate);
  }, [open, allowedRoots, selectedProject?.default_workspace, workspaceRoot]);

  const enabledSlots = slots.filter((slot) => slot.enabled);
  const discoveryKnown =
    computerRuntimesQuery.isSuccess || (selectedDaemon !== undefined && selectedDaemon.runtimes.length > 0);

  const missingRuntimeSlots = discoveryKnown
    ? enabledSlots.filter((slot) => !availableRuntimeIds.has(slot.runtime))
    : [];

  const updateSlot = (slotId: string, patch: Partial<EditableTeamSlot>): void => {
    setSlots((current) =>
      current.map((slot) => {
        if (slot.slot_id !== slotId) return slot;
        const changedRuntime = patch.runtime !== undefined && patch.runtime !== slot.runtime;
        return { ...slot, ...(changedRuntime ? { model: "", thinking_effort: "" as const } : {}), ...patch };
      }),
    );
    setValidationError(null);
  };

  const provision = useMutation({
    mutationFn: async () => {
      if (!projectId) throw new Error("Choose a target project first.");
      if (!computerId) throw new Error("Choose a connected Windows machine first.");
      if (enabledSlots.length === 0) throw new Error("Enable at least one team member slot.");
      for (const slot of enabledSlots) {
        if (!slot.display_name.trim()) {
          throw new Error("Each enabled team member needs a display name.");
        }
        const trimmedModel = slot.model.trim();
        if (trimmedModel) {
          const parsed = RuntimeModelIdSchema.safeParse(trimmedModel);
          if (!parsed.success) {
            throw new Error(`${slot.display_name}: ${parsed.error.issues[0]?.message ?? "invalid model ID"}`);
          }
        }
      }
      const members = buildProvisionMembers(slots, computerId, workspaceRoot, advertisedCapabilitiesByRuntime);
      return api.provisionProjectTeam(projectId, members);
    },
    onSuccess: async (result) => {
      toast.push({
        tone: "success",
        message: `Provisioned ${result.agent_instances.length} team agent${result.agent_instances.length === 1 ? "" : "s"}.`,
      });
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.bootstrap }),
        query.invalidateQueries({ queryKey: queryKeys.projectSquad(projectId) }),
        query.invalidateQueries({ queryKey: queryKeys.projectControlView(projectId) }),
      ]);
      onProvisioned?.({ projectId, count: result.agent_instances.length });
      onClose();
    },
  });

  const firstAvailableRuntime = availableRuntimes[0]?.runtime;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!provision.isPending) onClose();
      }}
      title="Provision Recommended Agent Team"
    >
      <form
        className="resource-form team-preset-form u-stack"
        aria-label="Provision recommended agent team"
        onSubmit={(event) => {
          event.preventDefault();
          setValidationError(null);
          if (!projectId) {
            setValidationError(new Error("Choose a target project first."));
            return;
          }
          if (!computerId) {
            setValidationError(new Error("Choose a connected Windows machine first."));
            return;
          }
          if (enabledSlots.length === 0) {
            setValidationError(new Error("Enable at least one team member before provisioning."));
            return;
          }
          for (const slot of enabledSlots) {
            const trimmedModel = slot.model.trim();
            if (trimmedModel && !RuntimeModelIdSchema.safeParse(trimmedModel).success) {
              setValidationError(
                new Error(`${slot.display_name}: model ID contains unsupported characters or spaces.`),
              );
              return;
            }
          }
          if (!provision.isPending) provision.mutate();
        }}
      >
        <div className="resource-form__intro">
          <Sparkles size={20} aria-hidden="true" />
          <div>
            <strong>{activePreset.name}</strong>
            <p>
              {activePreset.description} Every CLI, model, thinking effort, role, and instruction is editable below.
            </p>
          </div>
        </div>

        <div className="team-preset-target">
          <Select
            label="Target project"
            required
            disabled={provision.isPending}
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">Choose a project</option>
            {bootstrap.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>

          <Select
            label="Windows execution machine"
            required
            disabled={provision.isPending}
            value={computerId}
            onChange={(event) => setComputerId(event.target.value)}
          >
            <option value="">Choose a machine</option>
            {computers.map((computer) => (
              <option key={computer.id} value={computer.id}>
                {computer.display_name} · {computer.status}
              </option>
            ))}
          </Select>

          <div className="team-preset-target__wide u-stack-sm">
            <Input
              label="Workspace root"
              value={workspaceRoot}
              disabled={provision.isPending}
              onChange={(event) => setWorkspaceRoot(event.target.value)}
              placeholder="e.g. C:\Users\you\ArtooWorkspaces\project"
              helperText={
                allowedRoots.length > 0
                  ? `Allowed folders on this machine: ${allowedRoots.join(", ")}`
                  : "Optional if the project already defines a default workspace."
              }
            />
            {allowedRoots.length > 1 && (
              <div className="action-row" aria-label="Choose allowed workspace folder">
                {allowedRoots.map((root) => (
                  <Button key={root} size="sm" disabled={provision.isPending} onClick={() => setWorkspaceRoot(root)}>
                    {root}
                  </Button>
                ))}
              </div>
            )}
          </div>
        </div>

        {discoveryKnown && missingRuntimeSlots.length > 0 && (
          <div className="resource-form__notice" role="status">
            <AlertTriangle size={15} aria-hidden="true" />{" "}
            <span>
              {missingRuntimeSlots.length} selected slot{missingRuntimeSlots.length === 1 ? " uses" : "s use"} a CLI not
              currently reported as available on this machine (
              {missingRuntimeSlots
                .map((slot) => `${slot.display_name}: ${runtimeDisplayName(slot.runtime)}`)
                .join(", ")}
              ). Swap to an available CLI below or install it on Windows and restart <code>artood</code>.
            </span>
          </div>
        )}

        <div className="team-preset-slots-head">
          <h4>Team slots</h4>
          <Badge tone="accent">
            {enabledSlots.length} of {slots.length} enabled
          </Badge>
        </div>

        <div className="team-preset-slots" aria-label="Team preset slots">
          {slots.map((slot) => {
            const guide = modelGuideForRuntime(slot.runtime);
            const listId = `${idPrefix}-models-${slot.slot_id}`;
            const runtimeMissing = discoveryKnown && !availableRuntimeIds.has(slot.runtime);
            const suggestedSwap =
              slot.fallback_runtimes.find((candidate) => availableRuntimeIds.has(candidate)) ?? firstAvailableRuntime;
            const slotClass = [
              "team-slot-card",
              !slot.enabled ? "team-slot-card--disabled" : "",
              slot.enabled && runtimeMissing ? "team-slot-card--missing" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <fieldset
                key={slot.slot_id}
                className={slotClass}
                aria-label={`Team slot ${slot.display_name || slot.slot_id}`}
              >
                <div className="team-slot-card__head">
                  <label className="team-slot-card__toggle">
                    <input
                      type="checkbox"
                      checked={slot.enabled}
                      disabled={provision.isPending}
                      onChange={(event) => updateSlot(slot.slot_id, { enabled: event.target.checked })}
                    />
                    <strong>{slot.display_name || slot.slot_id}</strong>
                  </label>
                  <Badge>{slot.kind}</Badge>
                  <Badge tone={slot.workspace_access === "readonly" ? "neutral" : "info"}>
                    {slot.workspace_access === "readonly" ? "Read-only" : "Workspace RW"}
                  </Badge>
                  {runtimeMissing && <Badge tone="warning">{runtimeDisplayName(slot.runtime)} not detected</Badge>}
                </div>
                {slot.role && <p className="team-slot-card__role-note">{slot.role}</p>}

                {slot.enabled && (
                  <>
                    <div className="team-slot-card__grid">
                      <Select
                        label="CLI runtime"
                        value={slot.runtime}
                        disabled={provision.isPending}
                        onChange={(event) => updateSlot(slot.slot_id, { runtime: event.target.value })}
                      >
                        {runtimeChoices.map((rt) => {
                          const available = availableRuntimeIds.has(rt);
                          return (
                            <option key={rt} value={rt}>
                              {runtimeDisplayName(rt)}
                              {discoveryKnown ? (available ? " · available" : " · not detected") : ""}
                            </option>
                          );
                        })}
                      </Select>
                      <Input
                        label="Model (optional)"
                        list={guide.suggestedModels.length > 0 ? listId : undefined}
                        placeholder="CLI default (or type model ID)"
                        value={slot.model}
                        disabled={provision.isPending}
                        onChange={(event) => updateSlot(slot.slot_id, { model: event.target.value })}
                      />
                      {guide.suggestedModels.length > 0 && (
                        <datalist id={listId}>
                          {guide.suggestedModels.map((candidate) => (
                            <option key={candidate} value={candidate} />
                          ))}
                        </datalist>
                      )}
                      {runtimeMissing && suggestedSwap && (
                        <div className="team-slot-card__swap">
                          <span>{runtimeDisplayName(slot.runtime)} is not detected on this machine.</span>
                          <Button size="sm" onClick={() => updateSlot(slot.slot_id, { runtime: suggestedSwap })}>
                            Switch to {runtimeDisplayName(suggestedSwap)}
                          </Button>
                        </div>
                      )}
                      <Select
                        label="Thinking effort"
                        value={slot.thinking_effort}
                        disabled={provision.isPending}
                        onChange={(event) =>
                          updateSlot(slot.slot_id, { thinking_effort: event.target.value as ThinkingEffort | "" })
                        }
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
                        value={slot.workspace_access}
                        disabled={provision.isPending}
                        onChange={(event) =>
                          updateSlot(slot.slot_id, { workspace_access: event.target.value as WorkspaceAccessMode })
                        }
                      >
                        <option value="workspace_rw">Workspace RW (read & edit files)</option>
                        <option value="readonly">Read-only (planning & code review)</option>
                      </Select>
                    </div>
                    <details className="resource-details">
                      <summary>Identity, role &amp; instructions</summary>
                      <div className="team-slot-card__advanced">
                        <div className="team-slot-card__advanced-grid">
                          <Input
                            label="Agent name"
                            value={slot.display_name}
                            required
                            disabled={provision.isPending}
                            onChange={(event) => updateSlot(slot.slot_id, { display_name: event.target.value })}
                          />
                          <Input
                            label="Team role"
                            value={slot.role}
                            disabled={provision.isPending}
                            onChange={(event) => updateSlot(slot.slot_id, { role: event.target.value })}
                          />
                        </div>
                        <Textarea
                          label="Agent instructions"
                          rows={3}
                          value={slot.instructions}
                          disabled={provision.isPending}
                          helperText={guide.hint}
                          onChange={(event) => updateSlot(slot.slot_id, { instructions: event.target.value })}
                        />
                      </div>
                    </details>
                  </>
                )}
              </fieldset>
            );
          })}
        </div>

        <ActionError error={validationError ?? provision.error} />
        <div className="resource-form__actions">
          <Button disabled={provision.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={provision.isPending}
            disabled={!projectId || !computerId || enabledSlots.length === 0}
          >
            Provision {enabledSlots.length} {enabledSlots.length === 1 ? "agent" : "agents"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
