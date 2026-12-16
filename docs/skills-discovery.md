# Skill discovery, installation and software delivery

Skills separates **Inventory**, **Online catalog** and **Install history**. Inventory combines native `SKILL.md` metadata reported by each machine with Artoo's registered manifests. Local search matches every whitespace-separated term across names, descriptions, runtimes, machine/agent names and project names. Installed capabilities also match their display names and common Chinese terms. Filters select source, runtime, project and installation state. The Agent page shows matching native skills and manifests per instance; its search includes their names and descriptions. Inventory search never queries a public registry.

## Online catalog

1. Pair and enroll each computer. On each ordinary node, start the updated daemon with `ARTOO_ALLOW_SKILL_INSTALL=1` in its local environment. See [Windows setup](npm-daemon-setup.zh-CN.md). Installation is off by default, including after a restart without the flag. Older daemons and managed-journal or protected product-source nodes are not installation targets while connected. The public installer is qualified for Windows x64 only.
2. In **Skills → Online catalog**, type a public term and press Enter or Search. A stage button submits its suggested term directly. Members can search and inspect the upstream repository. Do not enter secrets or private project details. The server sends the submitted term to skills.sh, not inventory data, credentials, project context or typed-but-unsubmitted text. Popularity is not a trust signal.
3. An owner or admin chooses **Review & install**. Check the repository, exact revision, `SKILL.md`, file list, links to all pinned files and bundle SHA-256. The preview is text, not executable markup. Review scripts and references too: these instructions can influence future CLI sessions across projects. No registry result is endorsed by Artoo. A preview is held for up to ten minutes in the reviewing user's server process; refresh by reopening the review if it expired, was evicted or the server restarted.
4. Select a runtime and one, several or **All eligible** machines. All is a snapshot of eligible paired computers in the current organization, not a subscription. Disabled, unpaired, incompatible and non-opted-in online machines are excluded. Offline eligibility is provisional; the local flag and runtime must be present on reconnect. Review the count and confirm trust. A batch has at most 256 explicit targets. The server rejects a stale or partly invalid selection rather than quietly changing the scope.
5. **Install history** shows the last 50 batches plus older active ones. A queued job lasts 24 hours. Only `installed` and byte-for-byte `unchanged` receipts count as confirmed. Cancellation stops queued installs only; it cannot recall a command already sent. A dropped acknowledgement can lead to a bounded retry of the same bytes. `unconfirmed` means inspect that machine, not that the files are absent. Reconnect and check **Inventory**; restart the CLI if needed. A heartbeat is discovery, not proof of invocation.

The daemon writes to the current user's `$CODEX_HOME/skills/<id>` (default `~/.codex/skills/<id>`) or `$CLAUDE_CONFIG_DIR/skills/<id>` (default `~/.claude/skills/<id>`). These are the same runtime-specific roots used by native discovery. It does not write project or shared `.agents` directories. The daemon checks the node, deadline, bundle hash, file set and manifest, writes a private staging directory and renames it into place. An existing non-identical directory is a conflict, never an upgrade. No scripts run during installation. To recover, cancel queued work, disable local consent if needed and inspect the exact directory and revision locally. Back up local edits before moving a conflicting skill out of discovery, or restoring a known-good copy. **Review for retry** selects only non-confirmed targets from that batch and requires review again, including when upstream changed. There is no remote overwrite, deletion or automatic update.

### Contract and storage

| Interface | Semantics |
| --- | --- |
| `GET /api/v1/skills/online?q=...` | Authenticated public search (2–100 characters; up to 24 valid hits). Explicit upstream error and empty states are distinct. |
| `GET /api/v1/skills/online/preview?source=owner/repo&skill_id=...` | Admin only. The server fetches a public GitHub archive, identifies the manifest and pins the revision and canonical bundle digest. |
| `GET /api/v1/skills/machines` | Admin only. Current session state and available runtimes, no device tokens. |
| `POST /api/v1/skills/rollouts` | Admin only. `{version:1, sha256, runtime, computer_ids, reviewed:true}` plus `Idempotency-Key`; 202 means queued, not installed. The client cannot supply files, paths, commands or alternative hosts. |
| `GET /api/v1/skills/rollouts` and `POST /api/v1/skills/rollouts/:id/cancel` | Admin history and cancellation of queued targets. No bundle bodies in this view. |
| `node.hello.skill_install` → `skill.install.v1` → `skill.install.result.v1` | Optional v1 negotiation, one command in flight per paired session. The server rechecks the requesting administrator, current device and token, membership and runtime before delivery. A receipt must match the current session, target, attempt, rollout, runtime and digest. |

The catalog uses the public skills.sh CLI search endpoint, not a private registry. The upstream response is validated; an unavailable or incompatible service fails visibly. Download is restricted to HTTPS on fixed hosts, with no redirects or credentials. Limits: 20 MiB ZIP, 20,000 entries, 192 regular files per skill, 512 KiB per file, 1 MiB total. Unsupported names, links, nested manifests, path collisions and malformed metadata fail closed. The digest covers version, source, skill ID, Git revision, source directory and ordered path/base64 pairs. It identifies reviewed bytes, not publisher trust.

Migration `0090_skill_rollouts.sql` appends the organization-scoped batch and device-bound targets. One bundle per batch survives server restarts; terminal batches release it when the last receipt or cancellation is recorded. Later submissions also clear expired and completed payloads. History and audit events retain identifiers, revision, hash, target and outcome, never local file contents. Missing acknowledgements retry on heartbeat or reconnect, up to three sends with 30-second command deadlines. A replaced machine does not inherit another device's pending work. Do not roll back the database by deleting migrations; use the [release recovery runbook](github-actions-production-release.md).

## Software delivery as the first workflow

**Plan software delivery** creates a manual Goal and proposes a dependency chain for review. Select a project, give a concrete objective and list observable acceptance checks. Optionally attach references from confirmed installs, by stage. The proposal stores source, skill ID, immutable revision and runtime as advisory text, not third-party instructions or scheduler grants. Verify the chosen agent and machine in Inventory. If the proposal fails after creating a goal, retry in the same dialog or follow the link to that goal. Accepting the plan creates ordinary tasks; the goal and tasks still follow normal authorization, assignment and review.

On the team board, mark the first task ready, assign it, inspect the result and accept or request changes. Each acceptance unlocks the next task. These are human-reviewed phases, not Agent Team `development_stage` requests for protected product verification. The template does not configure a verifier, approve its own results or publish the target product. Five accepted tasks mean the release plan is ready for handoff, not that it has been deployed.

| Stage | Output and gate |
| --- | --- |
| Requirements | User journeys, scope, exclusions and measurable acceptance checks. |
| Design | User states, API and data contracts, permissions, migration and failure handling. |
| Implementation | Reviewable change, build, tests and exact revision. |
| Validation | End-to-end evidence against the entered checks, separated by fixture vs live run. |
| Deployment | Release plan for an immutable version, environment, approvals, health and recovery. Execute only through a separately authorized release process. |

The template is the extension point, not a new execution engine. A future workflow, image, video or 3D template can reuse discovery, review, receipts and Goal dependencies, but must define its own inputs, permissions, tools, resource/cost limits, artifact checks and publication policy. Installing a skill alone provisions none of these.

### Acceptance

On Windows, artifact handoffs require a private NTFS temporary directory outside the workspace. If the system temp directory grants access to other users, point `TEMP`, `TMP` and `TMPDIR` in the test process to a fresh private directory. For a managed daemon, use [`temporary_directory`](npm-daemon-setup.zh-CN.md) instead. Do not relax the snapshot checks or change the system directory's permissions.

Run `npm run test:e2e --workspace @artoo/web -- skill-hub.spec.ts` for the controlled public-index and archive fixture. It drops the first successful rollout response and verifies that the single network retry uses the same key and recovers the same batch. The browser, REST requests, database, paired WebSockets, native installation in two isolated temporary homes, offline reconnect, inventory heartbeat, plan review and board are real. Five controlled subprocesses (not models) on the first paired node produce test reports. The test checks context delivery, artifact bytes and handoffs, dependency gates, explicit reviews, completion after reload and the absence of a product release. Set `ARTOO_LIVE_SKILL_CATALOG=1` to use skills.sh and GitHub (`obra/superpowers`, `writing-plans`) without the simulated network fault. This opt-in run downloads public data but never runs the skill or writes the operator's CLI folders. Neither run is evidence of a live model, signed distribution, or production release.

## Native inventory

The updated daemon reports the optional, versioned `native_skills` observation in each runtime's heartbeat. It reads:

- Codex: `$CODEX_HOME/skills` (default `~/.codex/skills`), `~/.agents/skills`, and `.agents/skills` / `.codex/skills` beneath explicitly allowed workspace roots.
- Claude Code: `$CLAUDE_CONFIG_DIR/skills` (default `~/.claude/skills`) and `.claude/skills` beneath explicitly allowed workspace roots.
- Each skill directory's `SKILL.md`, including Codex's `.system` group. YAML frontmatter supplies the name and description.

Discovery reads at most 32 KiB of a manifest header, visits at most 1,024 entries and returns at most 128 skills per runtime, covering at most 32 configured workspace roots. It refreshes once per minute; the UI polls observations every ten seconds and exposes the observation time. No skill body, script or supporting file is uploaded or executed. Malformed metadata, unsupported links and inaccessible files are reported as incomplete discovery. Symbolic links/junctions are not traversed. Arbitrary workspace subdirectories and plugin caches are not searched; configure the actual project root in the node's allowlist to observe its workspace skills.

Native metadata is stored in the existing runtime JSON metadata and exposed by the authenticated computer runtime API. A missing optional inventory means discovery was not reported; an explicit empty inventory means a scan found no supported manifests. Older daemons must be restarted with the updated version. Offline/missing runtime observations retain their last known metadata and are labelled accordingly.

Native entries are matched to an instance by computer and runtime, with workspace skills restricted to their recorded root and descendants. This describes discovered files, not proof that CLI configuration has enabled them, that a task has loaded them or that tool access has been granted. Native discovery adds no scheduler capabilities and changes no execution policy.

## Artoo installations

An installed manifest is shown for an instance only when its runtime is compatible and the install is organization-wide or scoped to the instance's assigned project. Unknown/unassigned project membership does not expose another project's skills as matching. Legacy servers that do not report instance project membership show only organization-wide manifests as instance matches; project installs remain searchable under their project in the Skills page. The optional read-model field does not create membership or change assignment rules. Disabled installations remain visible with their disabled state. Registering a manifest retains the existing scheduler behavior; it does not install scripts, inject instructions or configure runtime tools.

The public catalog installs native files only. It never converts them into Artoo manifests. Private registries, plugin-cache discovery and automatic instruction delivery remain out of scope.
