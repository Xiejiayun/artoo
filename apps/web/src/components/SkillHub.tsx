import type { SkillRef, SkillRollout, SkillSearchHit, SkillTargetStatus } from "@artoo/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Box, ExternalLink, FileClock, Globe, ListChecks, RefreshCw, Search, SearchX } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { newIdempotencyKey } from "../api/idempotency.js";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { useProject } from "../app/useProject.js";
import { Badge, Button, EmptyState, SearchInput, type Tone } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import { SkillInstallDialog } from "./SkillInstallDialog.js";
import { SoftwareDeliveryDialog, softwareStages } from "./SoftwareDeliveryDialog.js";
import "./skill-hub.css";

const outcomes: Record<SkillTargetStatus, [string, Tone]> = {
  queued: ["Queued", "info"],
  installing: ["Waiting for receipt", "info"],
  installed: ["Installed", "success"],
  unchanged: ["Already identical", "success"],
  conflict: ["Local files differ · not replaced", "warning"],
  not_enabled: ["Installation not enabled", "warning"],
  runtime_unavailable: ["Runtime unavailable", "warning"],
  invalid_bundle: ["Bundle or deadline rejected", "danger"],
  write_failed: ["Check local permissions", "danger"],
  not_authorized: ["Authorization changed", "danger"],
  expired: ["Queue expired", "warning"],
  unconfirmed: ["No receipt · check inventory", "warning"],
  cancelled: ["Cancelled", "neutral"],
};

const inProgress = (status: SkillTargetStatus) => status === "queued" || status === "installing";

function Catalog({ admin, review }: { admin: boolean; review: (ref: SkillRef) => void }) {
  const api = useApi();
  const [term, setTerm] = useState("");
  const search = useMutation({ mutationFn: (query: string) => api.searchOnlineSkills(query) });
  function submit(query: string) {
    setTerm(query);
    if (query.trim().length >= 2) search.mutate(query.trim());
  }
  return (
    <>
      <form
        className="skill-search"
        onSubmit={(event) => {
          event.preventDefault();
          submit(term);
        }}
      >
        <SearchInput
          aria-label="Search online skills"
          value={term}
          minLength={2}
          maxLength={100}
          placeholder="Try React, Playwright or deployment…"
          onChange={(event) => setTerm(event.target.value)}
          onClear={() => {
            setTerm("");
            search.reset();
          }}
        />
        <Button
          type="submit"
          variant="primary"
          iconLeft={Search}
          loading={search.isPending}
          disabled={term.trim().length < 2}
        >
          Search
        </Button>
      </form>
      <section className="skill-stages" aria-label="Software development searches">
        <h2>Software delivery</h2>
        <p>Search by stage, then connect installed skills to a project plan.</p>
        <div>
          {softwareStages.map((stage, index) => (
            <button
              type="button"
              key={stage.label}
              disabled={search.isPending}
              aria-label={`Search ${stage.label} skills`}
              title={`Search for ${stage.query}`}
              onClick={() => submit(stage.query)}
            >
              <span>0{index + 1}</span>
              {stage.label}
            </button>
          ))}
        </div>
      </section>
      {!admin && <p className="resource-muted">Ask an owner or admin to review and install a skill.</p>}
      {search.isPending && <p role="status">Searching skills.sh…</p>}
      <ActionError error={search.error} />
      {search.data &&
        (search.data.skills.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title={`No results for “${search.variables}”`}
            description="Try a framework, tool or task name."
          />
        ) : (
          <section className="skill-results" aria-label="Online results">
            <h2>
              {search.data.skills.length} {search.data.skills.length === 1 ? "result" : "results"} for “
              {search.variables}”
            </h2>
            {search.data.skills.map((hit: SkillSearchHit) => (
              <article className="skill-hit" key={`${hit.source}/${hit.skill_id}`} aria-label={hit.skill_id}>
                <div>
                  <strong>{hit.skill_id}</strong>
                  {hit.name !== hit.skill_id && <p>{hit.name}</p>}
                  <a href={`https://github.com/${hit.source}`} rel="noopener noreferrer" target="_blank">
                    {hit.source} <ExternalLink size={12} aria-hidden />
                  </a>
                </div>
                <span>{hit.installs.toLocaleString()} installs</span>
                {admin && (
                  <Button size="sm" onClick={() => review(hit)}>
                    Review &amp; install
                  </Button>
                )}
              </article>
            ))}
          </section>
        ))}
    </>
  );
}

function RolloutCard({ rollout, refresh, retry }: { rollout: SkillRollout; refresh: () => void; retry: () => void }) {
  const api = useApi();
  const [key] = useState(newIdempotencyKey);
  const cancel = useMutation({ mutationFn: () => api.cancelSkillRollout(rollout.id, key), onSettled: refresh });
  const confirmed = rollout.targets.filter(({ status }) => outcomes[status][1] === "success").length;
  const pending = rollout.targets.some(({ status }) => inProgress(status));
  const queued = rollout.targets.some(({ status }) => status === "queued");
  return (
    <article className="skill-rollout" aria-label={rollout.skill_id}>
      <header>
        <div>
          <h2>{rollout.skill_id}</h2>
          <a
            href={`https://github.com/${rollout.source}/tree/${rollout.revision}`}
            rel="noopener noreferrer"
            target="_blank"
          >
            {rollout.source} @ {rollout.revision.slice(0, 8)}
          </a>
        </div>
        <Badge tone={pending ? "info" : confirmed === rollout.targets.length ? "success" : "neutral"}>
          {confirmed} / {rollout.targets.length} confirmed
        </Badge>
      </header>
      <p>
        {rollout.runtime} · {new Date(rollout.created_at).toLocaleString()}{" "}
        {pending && `· Expires ${new Date(rollout.expires_at).toLocaleString()}`}
      </p>
      <ul>
        {rollout.targets.map((target) => (
          <li key={target.computer_id}>
            <span title={target.computer_id}>{target.name}</span>
            <Badge tone={outcomes[target.status][1]}>{outcomes[target.status][0]}</Badge>
          </li>
        ))}
      </ul>
      <details>
        <summary>Installation details</summary>
        <p>Requested by {rollout.requested_by}</p>
        <code>SHA-256 {rollout.sha256}</code>
      </details>
      {queued && (
        <Button size="sm" loading={cancel.isPending} onClick={() => cancel.mutate()}>
          Cancel queued installs
        </Button>
      )}
      {!pending && confirmed < rollout.targets.length && (
        <Button size="sm" onClick={retry}>
          Review for retry
        </Button>
      )}
      <ActionError error={cancel.error} />
    </article>
  );
}

export function SkillHub({ children }: { children: ReactNode }) {
  const { bootstrap } = useProject();
  const data = bootstrap.data;
  const admin = data?.user.role === "owner" || data?.user.role === "admin";
  const [params, setParams] = useSearchParams();
  const view = params.get("view");
  const history = view === "history" && admin;
  const online = view === "online";
  const api = useApi();
  const client = useQueryClient();
  const [review, setReview] = useState<{ ref: SkillRef; retry?: SkillRollout }>();
  const [planning, setPlanning] = useState(false);
  const scope = [data?.organization.id, data?.user.id];
  const historyKey = ["skill-rollouts", ...scope];
  const installs = useQuery({
    queryKey: historyKey,
    queryFn: () => api.skillRollouts(),
    enabled: admin && (history || planning),
    refetchInterval: (query) =>
      query.state.data?.rollouts.some((job) => job.targets.some(({ status }) => inProgress(status))) ? 3000 : false,
  });
  const refresh = () => void client.invalidateQueries({ queryKey: historyKey });
  return (
    <div className="skill-hub">
      <nav className="skill-nav" aria-label="Skill views">
        <Link aria-current={!online && !history ? "page" : undefined} to="/skills">
          <Box size={15} aria-hidden />
          Inventory
        </Link>
        <Link aria-current={online ? "page" : undefined} to="/skills?view=online">
          <Globe size={15} aria-hidden />
          Online catalog
        </Link>
        {admin && (
          <Link aria-current={history ? "page" : undefined} to="/skills?view=history">
            <FileClock size={15} aria-hidden />
            Install history
          </Link>
        )}
      </nav>
      {!online && !history ? (
        children
      ) : (
        <section className="inventory-page resources-page" aria-label="Skill management">
          <header className="resources-header">
            <div className="resources-header__identity">
              <span className="resources-icon">{history ? <FileClock aria-hidden /> : <Globe aria-hidden />}</span>
              <div>
                <p className="resources-eyebrow">Skills</p>
                <h1>{history ? "Install history" : "Online catalog"}</h1>
                <p>
                  {history
                    ? "Only machine receipts confirm files. Check Inventory after the next heartbeat and restart the CLI if needed."
                    : "Search public skills on skills.sh. Only submitted search terms are shared. Never include secrets."}
                </p>
              </div>
            </div>
            <div className="resources-header__actions">
              {history && (
                <Button iconLeft={RefreshCw} loading={installs.isFetching} onClick={refresh}>
                  Refresh
                </Button>
              )}
              {admin && data?.projects.length && !data.goal_entry ? (
                <Button iconLeft={ListChecks} onClick={() => setPlanning(true)}>
                  Plan software delivery
                </Button>
              ) : null}
            </div>
          </header>
          {online ? (
            <Catalog admin={admin} review={(ref) => setReview({ ref })} />
          ) : (
            <>
              {installs.isLoading && <p role="status">Loading installs…</p>}
              <ActionError error={installs.error} />
              {installs.data?.rollouts.length === 0 && (
                <EmptyState
                  title="No installs yet"
                  action={<Link to="/skills?view=online">Browse online skills</Link>}
                />
              )}
              {installs.data?.rollouts.map((rollout) => (
                <RolloutCard
                  key={rollout.id}
                  rollout={rollout}
                  refresh={refresh}
                  retry={() => setReview({ ref: rollout, retry: rollout })}
                />
              ))}
            </>
          )}
        </section>
      )}
      {review && admin && (
        <SkillInstallDialog
          selection={review}
          scope={scope}
          close={() => setReview(undefined)}
          submitted={() => {
            setReview(undefined);
            refresh();
            void client.invalidateQueries({ queryKey: queryKeys.allComputerRuntimes });
            setParams({ view: "history" });
          }}
        />
      )}
      {planning && admin && !data?.goal_entry && (
        <SoftwareDeliveryDialog
          close={() => setPlanning(false)}
          rollouts={installs.data?.rollouts}
          error={installs.error}
        />
      )}
    </div>
  );
}
