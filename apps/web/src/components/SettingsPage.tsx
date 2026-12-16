import { ContentManagementSettings } from "./ContentManagement.js";
import { MyContentReports } from "./ContentReporting.js";
import { SchedulerBaseline } from "./SchedulerBaseline.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { FolderKanban, Laptop, Link2, Monitor, ShieldCheck, SlidersHorizontal, Smartphone } from "lucide-react";
import type { DevicePlatform } from "@artoo/domain";
import { useApi } from "../app/ApiContext.js";
import { useMvpMode } from "../app/featureFlags.js";
import { queryKeys } from "../app/queryKeys.js";
import { usePollMs } from "../app/RealtimeContext.js";
import { useProject } from "../app/useProject.js";
import { newIdempotencyKey } from "../api/idempotency.js";
import { Badge, Button, EmptyState, Input, Modal, Select, useToast } from "../ui/index.js";
import { LoadingView } from "./LoadingView.js";
import { ActionError } from "./ActionError.js";
import { AIDataSharingSettings } from "./AIDataSharing.js";
import { DesktopSettings } from "./DesktopSetup.js";
import { ConnectNodeDialog } from "./ConnectNodeDialog.js";
import { ProjectGovernanceEditor } from "./ProjectGovernanceEditor.js";
import { ProjectSquadEditor } from "./ProjectSquadEditor.js";
import { SchedulingPolicyEditor } from "./SchedulingPolicyEditor.js";
import "../ui/settings.css";

export function SettingsPage(): React.ReactNode {
  const api = useApi();
  const mvpMode = useMvpMode();
  const query = useQueryClient();
  const navigate = useNavigate();
  const { bootstrap, project, setSelectedProjectId } = useProject();
  const [params, setParams] = useSearchParams();
  const creating = params.get("create") === "project";
  const setCreating = (open: boolean): void => {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (open) next.set("create", "project");
        else next.delete("create");
        return next;
      },
      { replace: true },
    );
  };
  const [connecting, setConnecting] = useState(false);
  const [platform, setPlatform] = useState<DevicePlatform>("windows");
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [confirmEnroll, setConfirmEnroll] = useState<string | null>(null);
  const devices = useQuery({
    queryKey: queryKeys.devices,
    queryFn: () => api.listDevices(),
    refetchInterval: usePollMs(15000),
  });
  const pairing = useMutation({ mutationFn: () => api.createPairing(platform, newIdempotencyKey()) });
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeDevice(id, newIdempotencyKey()),
    onSuccess: async () => {
      setConfirmRevoke(null);
      await query.invalidateQueries({ queryKey: queryKeys.devices });
    },
  });
  const enroll = useMutation({
    mutationFn: (id: string) => api.enrollDevice(id, newIdempotencyKey()),
    onSuccess: async () => {
      setConfirmEnroll(null);
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.devices }),
        query.invalidateQueries({ queryKey: queryKeys.bootstrap }),
      ]);
    },
  });
  const canManage = ["owner", "admin"].includes(bootstrap.data?.user.role ?? "");
  return (
    <section className="product-page settings-page" aria-label="Settings">
      <header className="settings-page__heading">
        <div className="settings-page__identity">
          <span className="settings-page__icon">
            <SlidersHorizontal size={20} aria-hidden="true" />
          </span>
          <div>
            <p className="t-eyebrow">Workspace &amp; governance</p>
            <h1 className="t-h1">Settings</h1>
            <p>Manage your workspace and the devices you use with your team.</p>
          </div>
        </div>
      </header>
      <ActionError error={bootstrap.error} />
      <nav className="settings-sections" aria-label="Settings sections">
        <button type="button" onClick={() => document.getElementById("project-settings")?.scrollIntoView()}>
          <FolderKanban size={15} />
          Project
        </button>
        {!mvpMode && (
          <button type="button" onClick={() => document.getElementById("team-governance-settings")?.scrollIntoView()}>
            <SlidersHorizontal size={15} />
            Squad &amp; governance
          </button>
        )}
        {!mvpMode && window.artooDesktop?.getConnection && (
          <button type="button" onClick={() => document.getElementById("desktop-settings")?.scrollIntoView()}>
            <Monitor size={15} />
            This computer
          </button>
        )}
        <button type="button" onClick={() => document.getElementById("pairing-settings")?.scrollIntoView()}>
          <Link2 size={15} />
          Connect a device
        </button>
        <button type="button" onClick={() => document.getElementById("device-settings")?.scrollIntoView()}>
          <Laptop size={15} />
          Devices
        </button>
        <button type="button" onClick={() => document.getElementById("privacy-safety-settings")?.scrollIntoView()}>
          <ShieldCheck size={15} />
          Privacy &amp; safety
        </button>
      </nav>
      <section id="project-settings" className="settings-section" aria-label="Projects">
        <header className="settings-section__heading">
          <div>
            <h2>Projects</h2>
            <p>Name your shared workspace and choose where agents work by default.</p>
          </div>
          {canManage && <Button onClick={() => setCreating(true)}>New project</Button>}
        </header>
        {canManage && creating && (
          <ProjectForm
            onSaved={(id) => {
              setSelectedProjectId(id);
              setCreating(false);
            }}
            onClose={() => setCreating(false)}
          />
        )}
        <div className="settings-section__body">
          {project && canManage ? (
            <ProjectForm key={project.id} project={project} onSaved={() => undefined} />
          ) : (
            project && (
              <p>
                {project.name} · {project.default_workspace || "Workspace not configured"}
              </p>
            )
          )}
          {bootstrap.isLoading && <LoadingView label="Loading project settings…" shape="form" />}
        </div>
      </section>
      {!mvpMode && project && <SchedulerBaseline key={project.id} projectId={project.id} />}
      {project && bootstrap.data && (
        <section id="team-governance-settings" className="settings-section" aria-label="Squad and governance">
          <header className="settings-section__heading">
            <div>
              <h2>Squad, governance &amp; scheduling</h2>
              <p>
                Configure isolated agent membership, release authorization, and concurrency limits for {project.name}.
              </p>
            </div>
          </header>
          <div className="settings-section__body u-stack">
            <ProjectSquadEditor key={project.id} projectId={project.id} bootstrap={bootstrap.data} />
            {!mvpMode && (
              <div className="settings-subsection">
                <ProjectGovernanceEditor key={`gov:${project.id}`} projectId={project.id} bootstrap={bootstrap.data} />
              </div>
            )}
            {!mvpMode && (
              <div className="settings-subsection">
                <SchedulingPolicyEditor
                  key={`policy:${project.id}`}
                  kind="project"
                  id={project.id}
                  bootstrap={bootstrap.data}
                />
              </div>
            )}
          </div>
        </section>
      )}
      {!mvpMode && window.artooDesktop?.getConnection && <DesktopSettings />}
      <section id="pairing-settings" className="settings-section" aria-label="Device pairing">
        <header className="settings-section__heading">
          <div>
            <h2>Connect a device</h2>
            <p>Take your conversations and work with you.</p>
          </div>
          <Link2 size={20} aria-hidden="true" />
        </header>
        <div className="settings-section__body u-stack">
          <p>
            Connect a Windows x64 computer with one command, then configure Agents or provision a recommended team
            preset.
          </p>
          <div className="action-row">
            <Button variant="primary" onClick={() => setConnecting(true)}>
              Connect Local Node
            </Button>
            <Button onClick={() => navigate("/computers")}>Manage machines & agents</Button>
          </div>
          {!mvpMode && (
            <details className="resource-details">
              <summary>Pair a desktop or mobile app</summary>
              <p>
                Generate a single-use code and enter it in your ARTOO app. Keep the code private; teammates should
                generate their own.
              </p>
              <div className="pairing-controls">
                <Select
                  label="Device platform"
                  value={platform}
                  onChange={(event) => {
                    setPlatform(event.target.value as DevicePlatform);
                    pairing.reset();
                  }}
                >
                  <option value="windows">Windows (x64)</option>
                </Select>
                <Button variant="primary" loading={pairing.isPending} onClick={() => pairing.mutate()}>
                  Generate pairing code
                </Button>
              </div>
              <ActionError error={pairing.error} />
              {pairing.data && (
                <div className="pairing-result">
                  <p>
                    {"Pairing code: "}
                    <output aria-label="Pairing code" className="t-mono">
                      {pairing.data.code}
                    </output>
                  </p>
                  <p>Expires {new Date(pairing.data.pairing.expires_at).toLocaleString()}. Keep the code private.</p>
                  <Button size="sm" onClick={() => pairing.reset()}>
                    Hide code
                  </Button>
                </div>
              )}
            </details>
          )}
        </div>
      </section>
      <section id="device-settings" className="settings-section" aria-label="Devices">
        <header className="settings-section__heading">
          <div>
            <h2>
              Devices{devices.data ? <span className="settings-count">{devices.data.devices.length}</span> : null}
            </h2>
            <p>Review access and manage the computers available for team tasks.</p>
          </div>
        </header>
        <div className="settings-section__body u-stack">
          <ActionError error={devices.error ?? revoke.error} />
          {devices.isError && (
            <Button size="sm" onClick={() => void devices.refetch()}>
              Reload devices
            </Button>
          )}
          {devices.isLoading && <LoadingView label="Loading devices…" shape="list" />}
          {devices.data?.devices.length === 0 && (
            <EmptyState
              icon={Laptop}
              title="No devices paired yet."
              description="Connect a device above to bring ARTOO to your desktop or phone."
            />
          )}
          {devices.data?.devices.map((device) => (
            <article key={device.id} className="settings-device">
              <div className="settings-device__identity">
                <span className="settings-device__icon">
                  {["ios", "android"].includes(device.platform) ? (
                    <Smartphone size={20} aria-hidden="true" />
                  ) : (
                    <Laptop size={20} aria-hidden="true" />
                  )}
                </span>
                <div>
                  <h3>{device.display_name || device.id}</h3>
                  <p>Last seen: {device.last_seen_at ? new Date(device.last_seen_at).toLocaleString() : "Never"}</p>
                </div>
                <div className="settings-device__badges">
                  <Badge>
                    {device.platform === "macos"
                      ? "macOS"
                      : device.platform === "ios"
                        ? "iOS"
                        : device.platform === "windows"
                          ? "Windows"
                          : device.platform}
                  </Badge>
                  <Badge tone={device.trust === "active" ? "success" : "danger"}>{device.trust}</Badge>
                </div>
              </div>
              {device.computer_id && (
                <p className="t-subtle settings-device__computer-ref">
                  {"Computer: "}
                  {bootstrap.data?.computers.find((computer) => computer.id === device.computer_id)?.display_name ??
                    device.computer_id}
                </p>
              )}
              <div className="settings-device__actions">
                {canManage &&
                  device.trust === "active" &&
                  device.platform === "windows" &&
                  !device.computer_id &&
                  (confirmEnroll === device.id ? (
                    <div className="settings-device__confirm u-stack-sm">
                      <p>
                        Enroll {device.display_name || device.id} as an execution computer? Its owner can then start a
                        worker and allow team tasks in their selected folders.
                      </p>
                      <ActionError error={enroll.error} />
                      <div className="action-row">
                        <Button variant="primary" loading={enroll.isPending} onClick={() => enroll.mutate(device.id)}>
                          Confirm enrollment
                        </Button>
                        <Button
                          disabled={enroll.isPending}
                          onClick={() => {
                            setConfirmEnroll(null);
                            enroll.reset();
                          }}
                        >
                          Cancel enrollment
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      disabled={enroll.isPending || revoke.isPending}
                      onClick={() => {
                        setConfirmEnroll(device.id);
                        setConfirmRevoke(null);
                        enroll.reset();
                      }}
                    >
                      Enroll computer
                    </Button>
                  ))}
                {!canManage && device.trust === "active" && device.platform === "windows" && !device.computer_id && (
                  <p className="t-subtle">
                    An owner or admin must enroll this computer before its local worker can start.
                  </p>
                )}
                {device.trust === "active" &&
                  (confirmRevoke === device.id ? (
                    <div className="settings-device__confirm u-stack-sm">
                      <p>Revoke this device and disconnect its sessions immediately?</p>
                      <div className="action-row">
                        <Button
                          variant="danger"
                          loading={revoke.isPending}
                          disabled={enroll.isPending}
                          onClick={() => revoke.mutate(device.id)}
                        >
                          Confirm revoke
                        </Button>
                        <Button disabled={revoke.isPending} onClick={() => setConfirmRevoke(null)}>
                          Keep device
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={enroll.isPending || revoke.isPending}
                      onClick={() => {
                        setConfirmRevoke(device.id);
                        setConfirmEnroll(null);
                      }}
                    >
                      Revoke device
                    </Button>
                  ))}
              </div>
            </article>
          ))}
        </div>
      </section>
      <div id="privacy-safety-settings" className="settings-group" aria-label="Privacy, safety and data">
        <div className="settings-group__label">
          <span className="t-eyebrow">Privacy, safety &amp; data</span>
        </div>
        <AIDataSharingSettings />
        {!mvpMode && <MyContentReports />}
        {!mvpMode && canManage && <ContentManagementSettings />}
      </div>
      <ConnectNodeDialog
        open={connecting}
        onClose={() => setConnecting(false)}
        onSetupTeam={() => navigate("/agents")}
        onCreateInstance={(id) => navigate(`/computers?create=${encodeURIComponent(id)}`)}
        onViewMachines={() => navigate("/computers")}
      />
    </section>
  );
}

function ProjectForm({
  project,
  onSaved,
  onClose,
}: {
  project?: { id: string; name: string; default_workspace: string | null };
  onSaved: (id: string) => void;
  onClose?: () => void;
}): React.ReactNode {
  const api = useApi();
  const toast = useToast();
  const query = useQueryClient();
  const [name, setName] = useState(project?.name ?? "");
  const [workspace, setWorkspace] = useState(project?.default_workspace ?? "");
  const mutation = useMutation({
    mutationFn: () =>
      project
        ? api.updateProject(
            project.id,
            { name: name.trim(), default_workspace: workspace.trim() || null },
            newIdempotencyKey(),
          )
        : api.createProject({ name: name.trim(), default_workspace: workspace.trim() || null }, newIdempotencyKey()),
    onSuccess: async ({ project: saved }) => {
      toast.push({ tone: "success", message: "Project saved." });
      await query.invalidateQueries({ queryKey: queryKeys.bootstrap });
      onSaved(saved.id);
    },
  });
  const form = (
    <form
      aria-label={project ? "Edit project" : "Create project"}
      className="u-stack settings-project-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!mutation.isPending && name.trim()) mutation.mutate();
      }}
    >
      <Input
        label="Project name"
        value={name}
        required
        maxLength={200}
        disabled={mutation.isPending}
        onChange={(event) => setName(event.target.value)}
      />
      <Input
        label="Default workspace"
        value={workspace}
        disabled={mutation.isPending}
        helperText="Absolute path on the execution computer"
        onChange={(event) => setWorkspace(event.target.value)}
      />
      <ActionError error={mutation.error} />
      <div className="action-row">
        <Button variant="primary" type="submit" loading={mutation.isPending} disabled={!name.trim()}>
          {project ? "Save project" : "Create project"}
        </Button>
        {onClose && (
          <Button disabled={mutation.isPending} onClick={onClose}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
  return onClose ? (
    <Modal
      open
      title="New project"
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      {form}
    </Modal>
  ) : (
    form
  );
}
