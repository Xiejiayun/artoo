import type { SkillMachine, SkillPreview, SkillRef, SkillRollout, SkillRuntime } from "@artoo/domain";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { useState } from "react";
import { ApiClientError } from "../api/client.js";
import { newIdempotencyKey } from "../api/idempotency.js";
import { useApi } from "../app/ApiContext.js";
import { Button, Modal, Select } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

interface DialogProps {
  selection: { ref: SkillRef; retry?: SkillRollout };
  scope: (string | undefined)[];
  close: () => void;
  submitted: () => void;
}

const states = {
  ready: "Ready",
  offline: "Offline · check on reconnect",
  disabled: "Disabled",
  not_paired: "Not paired",
  not_enabled: "Not enabled locally",
  unsupported: "Update daemon",
};

export function SkillInstallDialog(props: DialogProps) {
  const api = useApi();
  const { source, skill_id } = props.selection.ref;
  const preview = useQuery({
    queryKey: ["skill-preview", ...props.scope, source, skill_id],
    queryFn: () => api.previewSkill({ source, skill_id }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (preview.data) return <Review {...props} key={preview.data.preview.sha256} preview={preview.data.preview} />;
  return (
    <Modal open title="Review skill" onClose={props.close}>
      <div className="skill-dialog">
        <strong>
          {source} / {skill_id}
        </strong>
        {preview.isFetching ? (
          <p role="status">Fetching and checking the public repository…</p>
        ) : (
          <>
            <ActionError error={preview.error} />
            <Button onClick={() => void preview.refetch()}>Retry preview</Button>
          </>
        )}
      </div>
    </Modal>
  );
}

function Review({ preview, selection: { retry }, scope, close, submitted }: DialogProps & { preview: SkillPreview }) {
  const api = useApi();
  const machines = useQuery({
    queryKey: ["skill-machines", ...scope],
    queryFn: () => api.skillMachines(),
    retry: false,
    gcTime: 0,
  });
  const [runtime, setRuntime] = useState<SkillRuntime>(retry?.runtime ?? "codex");
  const [ids, setIds] = useState<string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const install = useMutation({
    mutationFn: () =>
      api.installOnlineSkill({ version: 1, runtime, sha256: preview.sha256, reviewed: true, computer_ids: ids }, key),
    retry: (count, error) => count < 1 && error instanceof ApiClientError && error.code === "network_error",
    onSuccess: submitted,
  });
  const available = machines.data?.machines ?? [];
  const confirmed = retry?.targets
    .filter(({ status }) => status === "installed" || status === "unchanged")
    .map(({ computer_id }) => computer_id);
  const eligible = (machine: SkillMachine) =>
    (machine.state === "offline" || (machine.state === "ready" && machine.runtimes.includes(runtime))) &&
    (!retry ||
      (retry.targets.some((target) => target.computer_id === machine.computer_id) &&
        !confirmed?.includes(machine.computer_id)));
  const all = available.filter(eligible).map((machine) => machine.computer_id);
  const stale = ids.some((id) => !all.includes(id));
  const bytes = preview.files.reduce((total, file) => total + file.bytes, 0);
  const repository = `https://github.com/${preview.source}`;
  const path = [preview.revision, preview.directory].filter(Boolean).join("/");
  function select(next: string[]) {
    setIds(next);
    setKey(newIdempotencyKey());
    setReviewed(false);
    install.reset();
  }
  return (
    <Modal
      open
      title="Review & install"
      onClose={() => {
        if (!install.isPending) close();
      }}
      footer={
        <>
          <Button disabled={install.isPending} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            iconLeft={Download}
            disabled={!reviewed || !ids.length || ids.length > 256 || stale || machines.isFetching || machines.isError}
            loading={install.isPending}
            onClick={() => install.mutate()}
          >
            Install on {ids.length} {ids.length === 1 ? "machine" : "machines"}
          </Button>
        </>
      }
    >
      <div className="skill-dialog">
        <div>
          <h2>{preview.skill_id}</h2>
          <a href={`${repository}/tree/${path}`} target="_blank" rel="noopener noreferrer">
            {preview.source} @ {preview.revision.slice(0, 8)} <ExternalLink aria-hidden size={12} />
          </a>
        </div>
        {retry && retry.sha256 !== preview.sha256 && (
          <p role="alert">The source has changed since your last install. Review this new revision before retrying.</p>
        )}
        <p>{preview.description}</p>
        <details>
          <summary>Read SKILL.md</summary>
          <pre>{preview.manifest}</pre>
        </details>
        <details>
          <summary>
            {preview.files.length} files · {bytes.toLocaleString()} bytes · SHA-256
          </summary>
          <code>{preview.sha256}</code>
          <ul>
            {preview.files.map((file) => (
              <li key={file.path}>
                <a
                  href={`${repository}/blob/${path}/${file.path.split("/").map(encodeURIComponent).join("/")}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {file.path}
                </a>{" "}
                · {file.bytes.toLocaleString()} B
              </li>
            ))}
          </ul>
        </details>
        <Select
          label="Runtime"
          value={runtime}
          disabled={!!retry || install.isPending}
          onChange={(event) => {
            setRuntime(event.target.value as SkillRuntime);
            select([]);
          }}
        >
          <option value="codex">Codex</option>
          <option value="claude-code">Claude Code</option>
        </Select>
        <div className="skill-targets">
          <h2>{retry ? "Retry targets" : "Machines"}</h2>
          <Button
            size="sm"
            variant="ghost"
            loading={machines.isFetching}
            disabled={install.isPending}
            iconLeft={RefreshCw}
            onClick={() => void machines.refetch()}
          >
            Refresh
          </Button>
          <Button size="sm" disabled={!all.length || install.isPending} onClick={() => select(all)}>
            All eligible ({all.length})
          </Button>
        </div>
        <ActionError error={machines.error} />
        {!machines.isFetching && !machines.error && available.length === 0 && <p>Connect a machine first.</p>}
        <div className="skill-machines">
          {available.map((machine) => {
            const checked = ids.includes(machine.computer_id);
            const eligibleNow = eligible(machine);
            const status =
              retry &&
              (!retry.targets.some((item) => item.computer_id === machine.computer_id) ||
                confirmed?.includes(machine.computer_id))
                ? "Not a retry target"
                : machine.state === "ready" && !eligibleNow
                  ? "Runtime unavailable"
                  : states[machine.state];
            return (
              <label key={machine.computer_id} className="skill-check" title={machine.computer_id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={install.isPending || (!eligibleNow && !checked)}
                  onChange={() =>
                    select(checked ? ids.filter((id) => id !== machine.computer_id) : [...ids, machine.computer_id])
                  }
                />
                <span>{machine.name}</span>
                <small>{status}</small>
              </label>
            );
          })}
        </div>
        {stale && (
          <p role="alert">
            Machine availability changed.{" "}
            <Button size="sm" onClick={() => select([])}>
              Clear selection
            </Button>
          </p>
        )}
        {ids.length > 256 && <p role="alert">Select at most 256 machines per batch.</p>}
        <p>
          Start the updated daemon locally with <code>ARTOO_ALLOW_SKILL_INSTALL=1</code>. Offline targets wait up to 24
          hours. Different local files are never replaced.
        </p>
        <label className="skill-check skill-consent">
          <input
            type="checkbox"
            checked={reviewed}
            disabled={install.isPending || !ids.length}
            onChange={(event) => setReviewed(event.target.checked)}
          />
          <span>
            I reviewed this source and trust its files for the selected users. Third-party instructions and scripts may
            affect future CLI sessions across projects.
          </span>
        </label>
        <ActionError error={install.error} />
      </div>
    </Modal>
  );
}
