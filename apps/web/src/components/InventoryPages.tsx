import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Bot, Laptop, Monitor, Plus, RefreshCw, SearchX, Sparkles, type LucideIcon } from "lucide-react";
import {
  isSingleTurnTextRuntime,
  type CliConnectionVerificationOutcomeV1,
  type CliDiscoveryEntryV1,
  type CliDiscoveryInventoryV1,
  type SingleTurnTextRuntimeId,
} from "@artoo/domain";
import { useApi } from "../app/ApiContext.js";
import {
  PRIMARY_CLI_RUNTIMES,
  instanceExecutionConfig,
  runtimeDisplayName,
  workspaceAccessLabel,
} from "../app/agentPresets.js";
import { useMvpMode } from "../app/featureFlags.js";
import { useDaemons } from "../app/useDaemons.js";
import { usePollMs } from "../app/RealtimeContext.js";
import { useProjectSquad } from "../app/useProjectSquad.js";
import { queryKeys } from "../app/queryKeys.js";
import { Badge, Button, EmptyState, ErrorState, Icon, SearchInput, Select, Skeleton, type Tone } from "../ui/index.js";
import { AgentEnabledControl, AgentRegistration } from "./InventorySetup.js";
import { AgentInstanceConfigEditor } from "./AgentInstanceConfigEditor.js";
import { AgentProjectControl } from "./AgentProjectControl.js";
import { AgentWorkspaceAllocation } from "./AgentWorkspaceAllocation.js";
import { AgentSkills, SkillCatalogPage, agentSkillSearchText, useSkillInventory } from "./SkillInventory.js";
import { SkillHub } from "./SkillHub.js";
import { matchesSkillSearch } from "./skill-inventory-model.js";
import { DeleteResource, ResourceLifetime } from "./ResourceLifecycleControls.js";
import { DaemonBadge } from "./DaemonBadge.js";
import { ConnectNodeDialog } from "./ConnectNodeDialog.js";
import { CAPABILITY_LABELS } from "./taskPresentation.js";
import { ComputerAdmissionControl } from "./ComputerAdmissionControl.js";
import { LogicalAgentEditor } from "./LogicalAgentEditor.js";
import { ProjectSquadEditor } from "./ProjectSquadEditor.js";
import { SchedulingPolicyEditor } from "./SchedulingPolicyEditor.js";
import { TeamPresetModal } from "./TeamPresetModal.js";
import "../ui/resource-management.css";
import "./machine-management.css";

const matches = (search: string, ...values: (string | undefined | null)[]): boolean =>
  values.join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
const value = (input: string | null | undefined): string => input || "Not configured";
const list = (values: readonly string[] | undefined): string => (values?.length ? values.join(", ") : "None declared");
const timestamp = (input: string | null | undefined): string =>
  input && !Number.isNaN(Date.parse(input)) ? new Date(input).toLocaleString() : "Not reported";
function invTone(status: string): Tone {
  if (
    [
      "online",
      "available",
      "enabled",
      "active",
      "ready",
      "ready_single_turn",
      "existing_runtime",
      "completed",
      "low",
    ].includes(status)
  )
    return "success";
  if (
    [
      "stale",
      "degraded",
      "awaiting_input",
      "paused",
      "pending",
      "installed_unverified",
      "medium",
      "queued",
      "stopping",
    ].includes(status)
  )
    return "warning";
  if (["error", "failed", "revoked", "blocked", "high"].includes(status)) return "danger";
  if (["busy", "running", "starting"].includes(status)) return "info";
  return "neutral";
}
function Row({ label, children }: { label: string; children: React.ReactNode }): React.ReactNode {
  return (
    <div className="inv-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
function ResourceHeader({
  title,
  description,
  icon,
  children,
}: {
  title: string;
  description: string;
  icon: LucideIcon;
  children?: React.ReactNode;
}): React.ReactNode {
  return (
    <header className="resources-header">
      <div className="resources-header__identity">
        <span className="resources-icon">
          <Icon icon={icon} size={23} />
        </span>
        <div>
          <p className="resources-eyebrow">Workspace resources</p>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
      </div>
      <div className="resources-header__actions">{children}</div>
    </header>
  );
}
function ResourceSearch({
  title,
  search,
  onSearch,
  count,
  children,
}: {
  title: string;
  search: string;
  onSearch: (value: string) => void;
  count: number;
  children?: React.ReactNode;
}): React.ReactNode {
  return (
    <div className="resources-toolbar">
      <SearchInput
        aria-label={`Search ${title}`}
        placeholder={`Search ${title}…`}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        onClear={() => onSearch("")}
      />
      {children}
      <span className="resources-count" role="status">
        {count} {count === 1 ? "result" : "results"}
      </span>
    </div>
  );
}
function NoMatches({ onClear }: { onClear: () => void }): React.ReactNode {
  return (
    <EmptyState
      icon={SearchX}
      title="No matching resources"
      description="Try a different name, runtime or capability."
      action={<Button onClick={onClear}>Clear filters</Button>}
    />
  );
}
function InventoryLoading({ label }: { label: string }): React.ReactNode {
  return (
    <section className="inventory-page resources-page">
      <p className="inventory-loading-label" role="status" aria-label={label}>
        {label}
      </p>
      <Skeleton height={80} />
      <div className="resources-grid" aria-hidden="true">
        {[0, 1].map((i) => (
          <div key={i} className="resource-card">
            <Skeleton height={22} width="55%" />
            <Skeleton height={96} />
          </div>
        ))}
      </div>
    </section>
  );
}
function cliInstallLabel(status: CliDiscoveryEntryV1["install_status"]): string {
  switch (status) {
    case "installed":
      return "Installed";
    case "unverified_entrypoint":
      return "Unverified entrypoint";
    case "missing":
      return "Not installed";
  }
}

function runtimeTierLabel(tier?: CliDiscoveryEntryV1["runtime_tier"]): string | null {
  switch (tier) {
    case "tier1_readonly":
      return "Tier 1 · Read-only / Single-turn";
    case "tier2_workspace_rw":
      return "Tier 2 · Workspace RW";
    case "tier3_protected_executor":
      return "Tier 3 · Protected executor";
    default:
      return null;
  }
}

function cliExecutionLabel(status: CliDiscoveryEntryV1["execution_status"]): string {
  switch (status) {
    case "existing_runtime":
      return "Workspace runtime";
    case "ready_single_turn":
      return "Ready · Manual single-turn";
    case "installed_unverified":
      return "Installed, unverified";
    case "unsupported":
      return "Execution unsupported";
    case "disabled":
      return "Disabled";
    case "unavailable":
      return "Unavailable";
  }
}

function CliDiscoveryPanel({
  computerId,
  computerName,
  cliDiscovery,
  isLoading,
  isAdmin,
}: {
  computerId: string;
  computerName: string;
  cliDiscovery: CliDiscoveryInventoryV1 | null | undefined;
  isLoading?: boolean;
  isAdmin: boolean;
}): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const [lastOutcome, setLastOutcome] = useState<CliConnectionVerificationOutcomeV1 | null>(null);
  const [pendingVerify, setPendingVerify] = useState<SingleTurnTextRuntimeId | null>(null);
  const refreshMutation = useMutation({
    mutationFn: () => api.refreshComputerCliDiscovery(computerId),
    onSuccess: async (data) => {
      query.setQueryData(queryKeys.computerRuntimes(computerId), (prev: unknown) => {
        if (!prev || typeof prev !== "object") return { runtimes: [], cli_discovery: data.cli_discovery };
        return { ...(prev as Record<string, unknown>), cli_discovery: data.cli_discovery };
      });
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.computerRuntimes(computerId) }),
        query.invalidateQueries({ queryKey: queryKeys.daemons }),
      ]);
    },
  });
  const verifyMutation = useMutation({
    mutationFn: (runtime: SingleTurnTextRuntimeId) => api.verifyComputerCliConnection(computerId, runtime),
    onSuccess: async (data) => {
      setLastOutcome(data.outcome);
      if (data.cli_discovery) {
        query.setQueryData(queryKeys.computerRuntimes(computerId), (prev: unknown) => {
          if (!prev || typeof prev !== "object") return { runtimes: [], cli_discovery: data.cli_discovery };
          return { ...(prev as Record<string, unknown>), cli_discovery: data.cli_discovery };
        });
      }
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.computerRuntimes(computerId) }),
        query.invalidateQueries({ queryKey: queryKeys.daemons }),
      ]);
    },
  });

  const actionError =
    refreshMutation.error instanceof Error
      ? refreshMutation.error.message
      : verifyMutation.error instanceof Error
        ? verifyMutation.error.message
        : null;
  const pendingEntry = pendingVerify ? cliDiscovery?.entries.find((entry) => entry.id === pendingVerify) : undefined;

  return (
    <section className="resource-runtimes" aria-label={`${computerName} CLI discovery`}>
      <div className="resource-section-heading">
        <h3>Discovered local CLIs</h3>
        {cliDiscovery && <span>{cliDiscovery.entries.length}</span>}
        {isAdmin && (
          <Button
            size="sm"
            iconLeft={RefreshCw}
            loading={refreshMutation.isPending}
            onClick={() => {
              setPendingVerify(null);
              refreshMutation.mutate();
            }}
          >
            Refresh discovery
          </Button>
        )}
      </div>
      {actionError && (
        <p className="resource-inline-error" role="alert">
          {actionError}
        </p>
      )}
      {lastOutcome && (
        <p className="resource-muted" role="status">
          {lastOutcome.runtime} verification result: {lastOutcome.message}
        </p>
      )}
      {isAdmin && pendingVerify && (
        <div
          className="agent-selection"
          style={{ flex: "1 0 100%" }}
          role="region"
          aria-label="Confirm connection verification"
        >
          <p>
            About to verify <strong>{pendingEntry?.display_name ?? pendingVerify}</strong>: this sends a fixed probe
            request without project data to the provider and may incur usage cost. Verification does not grant workspace
            write access.
          </p>
          <div className="action-row">
            <Button
              size="sm"
              variant="primary"
              disabled={verifyMutation.isPending}
              onClick={() => {
                const runtime = pendingVerify;
                setPendingVerify(null);
                verifyMutation.mutate(runtime);
              }}
            >
              Confirm verification
            </Button>
            <Button size="sm" onClick={() => setPendingVerify(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {!isLoading && !cliDiscovery ? (
        <p className="resource-muted">
          Local CLI discovery not reported yet (older node or no heartbeat received in this session).
        </p>
      ) : null}
      {cliDiscovery && (
        <ul className="resource-runtime-list">
          {cliDiscovery.entries.map((entry) => (
            <li key={entry.id}>
              <div>
                <strong>{entry.display_name}</strong>
                <span>
                  {cliInstallLabel(entry.install_status)} · {entry.version || "Version not reported"} · {entry.reason}
                  {entry.reason_code === "auth_required"
                    ? " (Sign in via your local terminal, then click Re-verify.)"
                    : ""}
                </span>
              </div>
              <div className="action-row">
                {runtimeTierLabel(entry.runtime_tier) && <Badge>{runtimeTierLabel(entry.runtime_tier)}</Badge>}
                <Badge tone={invTone(entry.execution_status)}>{cliExecutionLabel(entry.execution_status)}</Badge>
                {isAdmin && entry.can_verify && isSingleTurnTextRuntime(entry.id) && (
                  <Button
                    size="sm"
                    loading={verifyMutation.isPending && verifyMutation.variables === entry.id}
                    disabled={verifyMutation.isPending}
                    onClick={() => setPendingVerify(entry.id as SingleTurnTextRuntimeId)}
                  >
                    {entry.execution_status === "ready_single_turn" ? "Re-verify" : "Verify connection"}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ComputersPage(): React.ReactNode {
  const api = useApi();
  const mvpMode = useMvpMode();
  const [params, setParams] = useSearchParams();
  const connectOpen = params.get("connect") === "1";
  const [createOnMachine, setCreateOnMachine] = useState<string | null>(null);
  const [teamSetupComputerId, setTeamSetupComputerId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const poll10s = usePollMs(10000);
  const bootstrap = useQuery({
    queryKey: queryKeys.bootstrap,
    queryFn: () => api.bootstrap(),
    refetchInterval: poll10s,
  });
  const presence = useDaemons();
  const computers = bootstrap.data?.computers ?? [];
  const runtimeQueries = useQueries({
    queries: computers.map((computer) => ({
      queryKey: queryKeys.computerRuntimes(computer.id),
      queryFn: () => api.listComputerRuntimes(computer.id),
      enabled: bootstrap.data !== undefined,
      refetchInterval: poll10s,
    })),
  });
  if (bootstrap.isLoading) return <InventoryLoading label="Loading computers" />;
  if (bootstrap.isError || !bootstrap.data)
    return (
      <section className="inventory-page resources-page" aria-label="Computers">
        <ErrorState
          title="Failed to load computers"
          action={<Button onClick={() => void bootstrap.refetch()}>Try again</Button>}
        />
      </section>
    );
  const filtered = computers
    .map((computer, index) => ({ computer, runtimes: runtimeQueries[index] }))
    .filter(({ computer, runtimes }) =>
      matches(
        search,
        computer.display_name,
        computer.hostname,
        computer.os,
        computer.arch,
        ...computer.capabilities,
        ...(runtimes?.data?.runtimes.map((runtime) => runtime.runtime) ?? []),
      ),
    );
  const openConnect = (): void => {
    const next = new URLSearchParams(params);
    next.set("connect", "1");
    setParams(next);
  };
  const closeConnect = (): void => {
    const next = new URLSearchParams(params);
    next.delete("connect");
    setParams(next, { replace: true });
  };
  const onlineCount = presence.data?.daemons.filter(
    (machine) => machine.status === "online" && machine.connected,
  ).length;
  return (
    <section className="inventory-page resources-page machines-page" aria-label="Computers">
      <ResourceHeader
        title="Machines & agents"
        description="Connect your computers. Give your agents a place to work."
        icon={Laptop}
      >
        <Button variant="primary" iconLeft={Plus} onClick={openConnect}>
          Connect Local Node
        </Button>
      </ResourceHeader>
      <div className="machines-overview">
        <div className="machines-summary">
          <span>
            {computers.length} {computers.length === 1 ? "machine" : "machines"}
          </span>
          <span>{onlineCount === undefined ? "Checking connections…" : `${onlineCount} online`}</span>
          <span>
            {bootstrap.data.agent_instances.length}{" "}
            {bootstrap.data.agent_instances.length === 1 ? "instance" : "instances"}
          </span>
        </div>
        <div className="machines-runtime-summary" aria-label="Installed runtimes by machine">
          {PRIMARY_CLI_RUNTIMES.map((kind) => (
            <span key={kind}>
              <span className="runtime-dot" aria-hidden="true" />
              {runtimeDisplayName(kind)}
              <strong>
                {runtimeQueries.some((result) => !result.data || result.isError)
                  ? "—"
                  : runtimeQueries.filter((result) =>
                      result.data?.runtimes.some(
                        (runtime) => runtime.runtime === kind && runtime.status === "available",
                      ),
                    ).length}
              </strong>
              <small>machines</small>
            </span>
          ))}
        </div>
      </div>
      <ResourceSearch title="computers" search={search} onSearch={setSearch} count={filtered.length} />
      {computers.length === 0 ? (
        <EmptyState
          icon={Laptop}
          title="Bring your first machine online"
          description="Run one command locally, then choose an Agent to create its first instance."
          action={
            <Button variant="primary" onClick={openConnect}>
              Connect Local Node
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <NoMatches onClear={() => setSearch("")} />
      ) : (
        <div className="machines-list">
          {filtered.map(({ computer, runtimes: runtimeQuery }) => {
            const runtimes = runtimeQuery?.data?.runtimes ?? [];
            const instances = bootstrap.data!.agent_instances.filter(
              (instance) => instance.computer_id === computer.id,
            );
            const folders =
              presence.data?.daemons.find((machine) => machine.computer_id === computer.id)?.workspace_roots?.paths ??
              [];
            return (
              <article key={computer.id} aria-label={computer.display_name} className="resource-card machine-card">
                <header className="resource-card__header">
                  <span className="resource-avatar resource-avatar--computer">
                    <Monitor size={20} aria-hidden="true" />
                  </span>
                  <div>
                    <h2>{computer.display_name}</h2>
                    <div className="machine-card__host-chips">
                      <code className="ui-code-chip">{computer.hostname}</code>
                      <span className="ui-code-chip">
                        {computer.os} / {computer.arch}
                      </span>
                    </div>
                  </div>
                  <DaemonBadge computerId={computer.id} compact />
                </header>
                {computer.lifecycle?.state === "expired" && (
                  <p className="machine-expiry-notice">
                    <Badge tone="warning">Expired</Badge>Reconnect this computer and its runtime to restore
                    availability.
                  </p>
                )}
                <ComputerAdmissionControl computerId={computer.id} role={bootstrap.data!.user.role} />
                {!mvpMode && <SchedulingPolicyEditor kind="computer" id={computer.id} bootstrap={bootstrap.data!} />}
                <section className="resource-runtimes" aria-label={`${computer.display_name} runtimes`}>
                  <div className="resource-section-heading">
                    <h3>Installed runtimes</h3>
                    <span>{runtimes.length}</span>
                  </div>
                  {runtimeQuery?.isLoading && <p role="status">Loading runtimes...</p>}
                  {runtimeQuery?.isError && (
                    <div className="resource-inline-error" role="alert">
                      <span>Failed to load runtimes.</span>
                      <Button size="sm" onClick={() => void runtimeQuery.refetch()}>
                        Retry runtimes
                      </Button>
                    </div>
                  )}
                  {!runtimeQuery?.isLoading && !runtimeQuery?.isError && runtimes.length === 0 && (
                    <p className="resource-muted">
                      No runtimes reported yet. Start the worker on this computer to discover them.
                    </p>
                  )}
                  <ul className="resource-runtime-list">
                    {runtimes.map((runtime) => (
                      <li key={runtime.id}>
                        <div>
                          <strong>{runtime.runtime}</strong>
                          <span>{runtime.version || "Version not reported"}</span>
                        </div>
                        <Badge tone={invTone(runtime.status)}>{runtime.status}</Badge>
                      </li>
                    ))}
                  </ul>
                </section>
                <CliDiscoveryPanel
                  computerId={computer.id}
                  computerName={computer.display_name}
                  cliDiscovery={runtimeQuery?.data?.cli_discovery}
                  isLoading={runtimeQuery?.isLoading}
                  isAdmin={["owner", "admin"].includes(bootstrap.data!.user.role)}
                />
                <section className="machine-instances" aria-label={`${computer.display_name} instances`}>
                  <div className="resource-section-heading">
                    <h3>Agent instances</h3>
                    <span>{instances.length}</span>
                    <div className="machine-instance-actions">
                      <AgentRegistration
                        computerId={computer.id}
                        computerName={computer.display_name}
                        runtimes={runtimes}
                        cliDiscovery={runtimeQuery?.data?.cli_discovery}
                        allowedRoots={folders}
                        preferredAgentId={params.get("agent") ?? undefined}
                        openRequest={createOnMachine === computer.id || params.get("create") === computer.id}
                        onOpened={() => {
                          setCreateOnMachine(null);
                          if (params.has("create")) {
                            const next = new URLSearchParams(params);
                            next.delete("create");
                            setParams(next, { replace: true });
                          }
                        }}
                      />
                    </div>
                  </div>
                  {instances.length === 0 ? (
                    <p className="resource-muted">No instances yet. Create one to give an Agent a workspace here.</p>
                  ) : (
                    <ul>
                      {instances.map((instance) => {
                        const agent = bootstrap.data!.agents.find((item) => item.id === instance.agent_id);
                        return (
                          <li key={instance.id}>
                            <span className="machine-instance-avatar">
                              <Bot size={16} aria-hidden="true" />
                            </span>
                            <div>
                              <Link to={`/agents?instance=${encodeURIComponent(instance.id)}`}>
                                {agent?.display_name ?? "Agent"}
                              </Link>
                              <span>{instance.runtime}</span>
                            </div>
                            <Badge tone={invTone(instance.status)}>{instance.status}</Badge>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
                <details className="resource-details machine-details">
                  <summary>Computer details</summary>
                  <div className="machine-details__content">
                    <ResourceLifetime lifecycle={computer.lifecycle} />
                    <dl className="inv-meta">
                      <Row label="Computer ID">
                        <code className="ui-code-chip">{computer.id}</code>
                      </Row>
                      <Row label="Capabilities">{list(computer.capabilities)}</Row>
                      {runtimes.map((runtime) => (
                        <Row key={runtime.id} label={`${runtime.runtime} last seen`}>
                          <time dateTime={runtime.last_seen_at ?? undefined}>{timestamp(runtime.last_seen_at)}</time>
                          <p>{list(runtime.capabilities)}</p>
                        </Row>
                      ))}
                      {instances.map((instance) => (
                        <Row
                          key={instance.id}
                          label={`${bootstrap.data!.agents.find((agent) => agent.id === instance.agent_id)?.display_name ?? "Agent"} workspace`}
                        >
                          <code className="ui-code-chip">{instance.workspace_root || "Workspace not set"}</code>
                        </Row>
                      ))}
                    </dl>
                    <div className="machine-details__actions">
                      <DeleteResource
                        kind="computer"
                        id={computer.id}
                        name={computer.display_name}
                        role={bootstrap.data!.user.role}
                      />
                    </div>
                  </div>
                </details>
              </article>
            );
          })}
        </div>
      )}
      <ConnectNodeDialog
        open={connectOpen}
        onClose={closeConnect}
        onSetupTeam={(id) => setTeamSetupComputerId(id)}
        onCreateInstance={(id) => {
          setSearch("");
          setCreateOnMachine(id);
        }}
      />
      {bootstrap.data && (
        <TeamPresetModal
          open={teamSetupComputerId !== null}
          onClose={() => setTeamSetupComputerId(null)}
          bootstrap={bootstrap.data}
          defaultComputerId={teamSetupComputerId ?? undefined}
        />
      )}
    </section>
  );
}
export function AgentsPage(): React.ReactNode {
  const api = useApi();
  const mvpMode = useMvpMode();
  const [params, setParams] = useSearchParams();
  const selectedInstance = params.get("instance");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [presetOpen, setPresetOpen] = useState(false);
  const bootstrap = useQuery({
    queryKey: queryKeys.bootstrap,
    queryFn: () => api.bootstrap(),
    refetchInterval: usePollMs(10000),
  });
  const squadProjectId = bootstrap.data?.projects.find((project) => project.id === params.get("project"))?.id;
  const squad = useProjectSquad(squadProjectId, bootstrap.data);
  const skillInventory = useSkillInventory(bootstrap.data);
  if (bootstrap.isLoading) return <InventoryLoading label="Loading agents" />;
  if (!bootstrap.data)
    return (
      <section className="inventory-page resources-page" aria-label="Agents">
        <ErrorState
          title="Failed to load agents"
          action={<Button onClick={() => void bootstrap.refetch()}>Try again</Button>}
        />
      </section>
    );
  const role = bootstrap.data.user.role;
  const agents = new Map(bootstrap.data.agents.map((agent) => [agent.id, agent]));
  const computers = new Map(bootstrap.data.computers.map((computer) => [computer.id, computer]));
  const models = new Map(bootstrap.data.model_profiles.map((profile) => [profile.id, profile]));
  const efforts = new Map(bootstrap.data.effort_profiles.map((profile) => [profile.id, profile]));
  const instances = bootstrap.data.agent_instances;
  const selected = instances.find((instance) => instance.id === selectedInstance);
  const clearInstanceFilters = (): void => {
    setSearch("");
    setFilter("all");
    const next = new URLSearchParams(params);
    next.delete("instance");
    next.delete("project");
    setParams(next, { replace: true });
  };
  const disabled = (instance: (typeof instances)[number]): boolean =>
    instance.config.enabled === false || instance.status === "disabled";
  const projectScope = params.get("project") ?? "all";
  const emptySquad = !!squadProjectId && squad.squad?.agent_ids.length === 0;
  const filtered = instances.filter(
    (instance) =>
      (projectScope === "all" ||
        (projectScope === "unassigned"
          ? !instance.project_id
          : squad.instances.some((member) => member.id === instance.id))) &&
      (!selectedInstance || instance.id === selectedInstance) &&
      (filter === "all" ||
        (filter === "expired"
          ? instance.lifecycle?.state === "expired"
          : filter === "disabled"
            ? disabled(instance)
            : filter === "enabled"
              ? !disabled(instance)
              : ["running", "queued", "stopping"].includes(instance.status))) &&
      matchesSkillSearch(
        search,
        agents.get(instance.agent_id)?.display_name,
        computers.get(instance.computer_id)?.display_name,
        instance.id,
        instance.runtime,
        instance.workspace_root,
        agentSkillSearchText(skillInventory, instance),
        ...(agents.get(instance.agent_id)?.capabilities ?? []),
      ),
  );
  return (
    <section className="inventory-page resources-page agents-page" aria-label="Agents">
      <ResourceHeader title="Agents" description="Reusable teammates, with an instance wherever they work." icon={Bot}>
        <LogicalAgentEditor role={role} />
        {["owner", "admin"].includes(role) && (
          <Button variant="secondary" iconLeft={Sparkles} onClick={() => setPresetOpen(true)}>
            Recommended Team Preset
          </Button>
        )}
        {["owner", "admin"].includes(role) && (
          <Link className="ui-btn ui-btn--secondary ui-btn--md" to="/computers">
            <Plus size={16} aria-hidden="true" />
            Create an instance
          </Link>
        )}
      </ResourceHeader>
      {squadProjectId && (
        <ProjectSquadEditor key={squadProjectId} projectId={squadProjectId} bootstrap={bootstrap.data} />
      )}
      {bootstrap.isError && (
        <div className="resource-inline-error" role="alert">
          <span>Agent settings could not be refreshed. Showing the last loaded settings.</span>
          <Button size="sm" onClick={() => void bootstrap.refetch()}>
            Retry agent settings
          </Button>
        </div>
      )}
      <div className="resources-stats">
        <div>
          <strong>{instances.length}</strong>
          <span>Agent workspaces</span>
        </div>
        <div>
          <strong>
            {instances.filter((instance) => !disabled(instance) && instance.lifecycle?.state !== "expired").length}
          </strong>
          <span>Enabled for work</span>
        </div>
        <div>
          <strong>
            {instances.filter((instance) => ["running", "queued", "stopping"].includes(instance.status)).length}
          </strong>
          <span>Work in progress</span>
        </div>
      </div>
      <section className="agent-library" aria-label="Agent library">
        <div className="resource-section-heading">
          <h2>Agent library</h2>
          <span>{agents.size} identities</span>
        </div>
        <p className="resource-muted">Choose an Agent to create an instance on a machine or workspace.</p>
        <div className="agent-library__list">
          {[...agents.values()].map((agent) => (
            <div key={agent.id} className="agent-library__card">
              <div className="agent-library__identity">
                <span className="machine-instance-avatar">
                  <Bot size={17} aria-hidden="true" />
                </span>
                <div>
                  <strong>{agent.display_name}</strong>
                  <span>
                    {instances.filter((instance) => instance.agent_id === agent.id).length} instances · {agent.kind}
                  </span>
                </div>
                {agent.lifecycle?.state === "expired" && <Badge tone="warning">Expired</Badge>}
              </div>
              <div className="agent-library__actions">
                {["owner", "admin"].includes(role) && (
                  <Link
                    className="ui-btn ui-btn--secondary ui-btn--sm"
                    to={`/computers?agent=${encodeURIComponent(agent.id)}`}
                  >
                    Create instance
                  </Link>
                )}
                <Link
                  className="ui-btn ui-btn--secondary ui-btn--sm"
                  to={`/agents/${encodeURIComponent(agent.id)}/history`}
                >
                  View history
                </Link>
                <LogicalAgentEditor agentId={agent.id} role={role} />
              </div>
              {!mvpMode && <SchedulingPolicyEditor kind="agent" id={agent.id} bootstrap={bootstrap.data!} />}
              {(agent.lifecycle || ["owner", "admin"].includes(role)) && (
                <details className="resource-details agent-library__details">
                  <summary>Agent details</summary>
                  <ResourceLifetime lifecycle={agent.lifecycle} />
                  <DeleteResource kind="agent" id={agent.id} name={agent.display_name} role={role} />
                </details>
              )}
            </div>
          ))}
        </div>
      </section>
      <section className="agent-instances" aria-label="Agent instances">
        <div className="resource-section-heading">
          <h2>Instances</h2>
          <span>Workspaces and runtime settings</span>
        </div>
        {squadProjectId && (
          <>
            <p className="resource-muted">
              Showing this project's Squad instances, including eligible shared instances. Project-bound instances from
              other projects are excluded.
            </p>
            {squad.isError && (
              <p role="alert">Squad membership is unavailable. Reload the project Squad to see its scoped instances.</p>
            )}
          </>
        )}
        <ResourceSearch title="agents" search={search} onSearch={setSearch} count={filtered.length}>
          <Select
            label="Project scope"
            value={projectScope}
            onChange={(event) => {
              const next = new URLSearchParams(params);
              next.set("project", event.target.value);
              next.delete("instance");
              setParams(next);
            }}
          >
            <option value="all">All projects</option>
            <option value="unassigned">Unassigned</option>
            {bootstrap.data.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
          <Select label="Agent state" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">All states</option>
            <option value="enabled">Enabled</option>
            <option value="disabled">Disabled</option>
            <option value="working">Working</option>
            <option value="expired">Expired</option>
          </Select>
        </ResourceSearch>
        {selected && (
          <div className="agent-selection">
            <p>
              Selected instance: <strong>{agents.get(selected.agent_id)?.display_name ?? selected.id}</strong>
            </p>
            <Button size="sm" onClick={clearInstanceFilters}>
              Show all instances
            </Button>
          </div>
        )}
        {selectedInstance && !selected ? (
          <EmptyState
            icon={Bot}
            title="This instance is no longer available"
            description="It may have been removed. Choose another instance from the list."
            action={<Button onClick={clearInstanceFilters}>Show all instances</Button>}
          />
        ) : emptySquad ? (
          <EmptyState
            icon={Bot}
            title="This project's squad is empty"
            description="Create an instance for this project, or choose an existing instance and set its Project squad."
            action={<Button onClick={clearInstanceFilters}>Choose an existing instance</Button>}
          />
        ) : instances.length === 0 ? (
          <EmptyState
            icon={Bot}
            title="No agent instances registered."
            description="Open Machines to create an instance for your first Agent."
          />
        ) : filtered.length === 0 ? (
          <NoMatches onClear={clearInstanceFilters} />
        ) : (
          <div className="resources-grid">
            {filtered.map((instance) => {
              const agent = agents.get(instance.agent_id),
                computer = computers.get(instance.computer_id),
                model = models.get(instance.model_profile_id ?? ""),
                effort = efforts.get(instance.effort_profile_id ?? ""),
                execConfig = instanceExecutionConfig(instance);
              const resolvedModel = execConfig?.model ?? model?.name ?? "CLI default";
              const resolvedEffort =
                execConfig?.thinking_effort ??
                (effort ? `${effort.effort} · ${effort.max_runtime_minutes}m limit` : "CLI default");
              return (
                <article key={instance.id} aria-label={agent?.display_name ?? instance.id} className="resource-card">
                  <header className="resource-card__header">
                    <span className="resource-avatar">
                      <Bot size={22} aria-hidden="true" />
                    </span>
                    <div>
                      <h2>{agent?.display_name ?? instance.id}</h2>
                      <p>
                        <span className="ui-code-chip">{instance.runtime}</span>
                        <span>{computer?.display_name ?? instance.computer_id}</span>
                      </p>
                    </div>
                    <Badge tone={disabled(instance) ? "neutral" : "success"}>
                      {disabled(instance) ? "Disabled" : "Enabled"}
                    </Badge>
                  </header>
                  <div className="resource-work-state">
                    <span>Work state</span>
                    <Badge tone={invTone(instance.status)} pulse={["running", "starting"].includes(instance.status)}>
                      {instance.status.replaceAll("_", " ")}
                    </Badge>
                    <span>
                      {disabled(instance)
                        ? "New assignments paused"
                        : instance.status === "idle"
                          ? "No active assignment"
                          : instance.status === "failed"
                            ? "Last execution failed"
                            : "Execution in progress"}
                    </span>
                  </div>
                  <DaemonBadge computerId={instance.computer_id} />
                  <dl className="resource-highlights">
                    <div>
                      <dt>Model</dt>
                      <dd>{resolvedModel}</dd>
                    </div>
                    <div>
                      <dt>Effort</dt>
                      <dd>{resolvedEffort}</dd>
                    </div>
                    <div>
                      <dt>Workspace access</dt>
                      <dd>{workspaceAccessLabel(execConfig?.workspace_access)}</dd>
                    </div>
                  </dl>
                  <ul className="resource-chips" aria-label="Agent capabilities">
                    {agent?.capabilities.map((capability) => (
                      <li key={capability} title={capability}>
                        {CAPABILITY_LABELS[capability] ?? capability}
                      </li>
                    ))}
                  </ul>
                  <AgentSkills inventory={skillInventory} instance={instance} />
                  <details className="resource-details">
                    <summary>Workspace & configuration</summary>
                    <dl className="inv-meta">
                      <Row label="Instance">
                        <code className="ui-code-chip">{instance.id}</code>
                      </Row>
                      <Row label="Workspace root">
                        <code className="ui-code-chip">{value(instance.workspace_root)}</code>
                      </Row>
                      <Row label="Model profile">
                        {model ? `${model.name} (${model.provider}/${model.model})` : "Not configured"}
                      </Row>
                      <Row label="Effort profile">{effort?.name ?? "Not configured"}</Row>
                    </dl>
                    <AgentWorkspaceAllocation
                      instance={instance}
                      role={role}
                      computerOs={computer?.os}
                      executionFeatures={computer?.execution_features}
                    />
                  </details>
                  <AgentProjectControl
                    key={`${instance.id}:${instance.project_id ?? ""}`}
                    instance={instance}
                    projects={bootstrap.data!.projects}
                    role={role}
                  />
                  <ResourceLifetime lifecycle={instance.lifecycle} />
                  <footer className="resource-card__footer">
                    <AgentInstanceConfigEditor instance={instance} agentName={agent?.display_name} role={role} />
                    <Link
                      className="ui-btn ui-btn--secondary ui-btn--sm"
                      to={`/agents/${encodeURIComponent(instance.agent_id)}/history?instance_id=${encodeURIComponent(instance.id)}`}
                    >
                      Instance history
                    </Link>
                    <AgentEnabledControl instance={instance} />
                    <DeleteResource
                      kind="instance"
                      id={instance.id}
                      name={agent?.display_name ?? instance.id}
                      role={role}
                    />
                  </footer>
                </article>
              );
            })}
          </div>
        )}
      </section>
      <TeamPresetModal
        open={presetOpen}
        onClose={() => setPresetOpen(false)}
        bootstrap={bootstrap.data}
        defaultProjectId={squadProjectId}
      />
    </section>
  );
}
export function SkillsPage(): React.ReactNode {
  return (
    <SkillHub>
      <SkillCatalogPage />
    </SkillHub>
  );
}
