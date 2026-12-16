# Web portal publication with GitHub Actions

The **Publish Web portal to Azure** workflow publishes the merged `main` commit
to the existing Singapore Container App. It does not create another VM,
database, registry or public IP. Production credentials are not used in PR jobs.

## Configure the production boundary once

Create the GitHub environment `production` with a deployment branch rule that
allows only `main`. Use a dedicated Entra application/service principal or
user-assigned managed identity with this federated credential:

```json
{
  "name": "artoo-github-production",
  "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:Xiejiayun/artoo:environment:production",
  "audiences": ["api://AzureADTokenExchange"]
}
```

The verified production deployment uses these assignments on individual
resources in `jiaxie_group`:

| Assignment | Exact resource scope | Purpose |
| --- | --- | --- |
| **Container Apps Contributor** | `Microsoft.App/containerApps/artoo` | Update the app and revision mode; read its stored secrets for backup. |
| **AcrPush** | `Microsoft.ContainerRegistry/registries/jiaxie` | Push the versioned image. |
| **Reader** | `Microsoft.ContainerRegistry/registries/jiaxie` | Read registry metadata during `az acr login`, including its actual login server. |
| Custom role containing only `Microsoft.App/managedEnvironments/join/action` | `Microsoft.App/managedEnvironments/jiaxie` | Authorize the existing environment reference in the CLI's full app PUT when changing revision mode. |

All scopes are beneath subscription `a79d7fcd-8b10-426b-82e2-6a1655a9096e`
and resource group `jiaxie_group`; assign each role at the listed resource.
`Container Apps Contributor` includes `containerApps/*/action`, including secret
listing. The join-only role grants no environment read, write or delete actions.
The workflow keeps the existing environment and workload profile. It does not
need resource-group or subscription Contributor/Owner, role-assignment
permissions, or access to `canvas`, the VPN VM or its networking. The existing
app identity continues to pull images; this workflow does not modify that identity.
Review any future linked-resource authorization failure before extending these
specific grants.

Add these **environment variables** in GitHub:

| Variable | Existing production value |
| --- | --- |
| `AZURE_CLIENT_ID` | The new dedicated deployment identity's client ID |
| `AZURE_TENANT_ID` | `f96ee2a9-58b9-488e-9f4c-795a42231294` |
| `AZURE_SUBSCRIPTION_ID` | `a79d7fcd-8b10-426b-82e2-6a1655a9096e` |
| `AZURE_RESOURCE_GROUP` | `jiaxie_group` |
| `AZURE_CONTAINER_APP` | `artoo` |
| `AZURE_CONTAINER_REGISTRY` | `jiaxie` |
| `AZURE_REGISTRY_HOST` | `jiaxie-gub0emb9hub9e4f5.azurecr.io` |
| `ARTOO_ORIGIN` | `https://artoo.jeremyxie.com` |
| `ARTOO_AI_DATA_SHARING_POLICY` | Optional reviewed public policy JSON; use the actual AI recipients and their public privacy URLs |

The optional policy accepts the server's `mode` and `providers` schema from
`apps/server/src/config/ai-data-sharing.ts`. It contains public disclosure
metadata only, never provider credentials. Preparation validates it before
stopping the server; invalid metadata is rejected without logging its contents.
An unset or empty GitHub variable preserves the current Container App policy.
A supplied policy updates only that named environment variable alongside the
image, and Azure configuration is verified before traffic and after Single
revision mode is restored. Users still grant the resulting policy consent in
Web; supplying configuration does not grant consent on their behalf.

Generate a cryptographically random 32-byte key and store its base64 encoding
in the environment **secret** `ARTOO_BACKUP_KEY`. Retain another protected copy
outside GitHub and outside the Supabase project. Do not print it in workflow
output or put it in a shell command argument. Losing it makes the encrypted
backups unusable. Azure OIDC uses no persistent client secret. Database,
Storage, Google and pairing secrets remain on the existing Container App;
the workflow reads them in memory and into a runner-private directory only.

## Release a reviewed version

1. Complete the repository checks, review and merge the change to `main`.
   Wait for **Preview gates / shared** and **Azure deployment validation /
   postgres + image** on that exact main SHA. The shared aggregate verifies
   the complete test partitions; optional Apple job outcomes are retained but
   are not substituted for the Web release gates.
2. Drain active runs, assistant turns and autonomous goals. The workflow refuses
   to interrupt them. An autonomous goal explicitly paused by its owner before
   planning began may remain paused during maintenance with its automation still
   `waiting`. This narrow exception requires the same Goal ID and organization,
   null plan/discussion pointers, and no plan or discussion history for that
   Goal ID. Previously planned paused goals remain blocked because ordinary
   Run/turn states cannot establish closure of their dedicated operations.
   Active Runs (including paused Runs), queued/waiting/running assistant turns,
   any held file lease, and disconnected failed Runs without exact recorded
   process-exit confirmation still block maintenance. Only a same-organization,
   same-Run `run.failed` or `run.reconciled` event with JSON boolean
   `process_exit_confirmed: true` confirms a disconnected process has stopped.
   Planning/executing automations, waiting goals in any other state (including
   draft or awaiting approval), and missing, mismatched or unknown automation
   state still block preparation. The workflow does not pause, cancel or rewrite
   goals. Announce/accept a brief maintenance window. Preparation
   requires an explicit minimum of 0 or 1 and a maximum of 1 replica, and
   deployment and recovery preserve those original values. The existing
   production setting is min=0/max=1; public health requests wake a scaled-to-zero
   app during verification. Missing, invalid or multi-replica settings are
   rejected. Old replicas must still stop and release the database's
   single-writer lock before the candidate starts; scaling limits do not permit
   overlapping database writers.
   First dispatch **Verify Web daemon distribution availability** from `main`
   after publishing the Web-pinned daemon version. It reads public GitHub release
   metadata and the exact official npm tarball, comparing byte length, SHA-256
   and SHA-512. This read-only hosted check also works when a local corporate
   network cannot reach npm. It does not install code or establish product
   acceptance. The production workflow repeats it before Azure login and before
   stopping the server; missing or mismatched distribution blocks publication.
3. Dispatch `.github/workflows/azure-release.yml` on `main` with the full
   `source_sha` and `maintenance_confirmed=true`. The source must still be the
   current main commit both before and after the image build.
4. The workflow builds a unique ACR image from that SHA, resolves its immutable
   digest, and records the public build identity at `/artoo-release.json`.
   It preserves the app's domains, secrets, volumes, resource limits and
   registry identity and original min=0-or-1/max=1 scaling while updating the
   image. Azure readback checks the scale before traffic and after Single
   revision mode is restored.
5. Before any new migration, it moves to Multiple revision mode, stops the old
   revision, waits for all replicas and database ownership to drain, and holds
   the advisory lock while backing up. It exports `public` and `artoo_meta`,
   all private bucket objects, and the previous configuration/secrets. The dump
   includes `pg_trgm` when the source has it. If the extension uses a separate
   schema, the backup also contains the SQL to create that namespace. A fresh
   PostgreSQL 17 container with no network or host ports applies the archived
   SQL, restores the dump and checks the ordered migration journal. Preparation
   checks the source PostgreSQL major version and pins both dump and restore to
   the same resolved tool-image digest, recorded with the source server version.
6. The backup is encrypted with AES-256-GCM, then decrypted in a verification
   stream to check exact plaintext bytes. Only the encrypted archive and safe
   envelope are uploaded as `production-backup-<run>-<attempt>` for 30 days.
   The workflow requires a confirmed artifact ID before starting the new image.
   Download important recovery points into independent durable backup storage
   before Actions retention expires.
7. The new revision must serve HTTPS liveness/readiness, Web HTML, reject
   unauthenticated API calls, and expose the exact source SHA. Exactly one
   healthy revision must remain before restoring Single revision mode.
   `production-release-<run>-<attempt>` records these checks and their source.

These public checks are not complete product acceptance. After publication,
verify a real Google sign-in, a paired computer reconnect, existing-Agent
instance creation, a small authorized task and an application artifact round
trip. Record the deployment URL, image digest, revision and Actions run link.
Do not call a mock task or a successful image build a production acceptance run.

## Failure and recovery

If preparation or publication fails, the recovery step stops candidate
revisions and obtains the database lock. It restores the previous image in a
fresh revision **only if the complete ordered migration journal is unchanged**.
This recovery also restores the policy's original literal bytes or secret
reference, or removes the policy variable when it was previously absent. It
does not replace other environment variables. Unsupported prior policy
representations are rejected during preparation before maintenance begins.
The original deployment stays failed even if this recovery succeeds.

If a new migration completed, automatic image rollback is refused and all
revisions remain stopped. Use a validated forward fix or a separately approved
restore into a separate empty database/bucket. Never point an older image at
the newer schema or restore over production without a reviewed recovery plan.
A cancelled/timed-out runner can leave maintenance active: inspect revision
activity and the database lock before resuming; never terminate an unknown
database session to force deployment.

The encrypted artifact contains `database.dump`, `database-restore-prelude.sql`,
`configuration.json` and `objects.json` plus numbered object files.
`configuration.json` contains production secrets. To recover locally, use a private directory, put the
retained key in the process environment without printing it, and run:

```text
node scripts/azure-release/decrypt-backup.mjs <downloaded-artifact-directory> <new-private-path>/backup.tar.gz
```

The helper verifies ciphertext and authenticated plaintext checksums and will
not overwrite an existing destination. Extract only into a new private
directory. Set the PostgreSQL 17 clients' connection environment to the approved
separate empty target database. From the extracted directory, run the archived
namespace setup followed by the same restore used in the rehearsal.

```sh
psql -X -v ON_ERROR_STOP=1 --dbname="${PGDATABASE:?Set PGDATABASE to the approved empty database}" -f database-restore-prelude.sql && \
  pg_restore --exit-on-error --clean --if-exists --no-owner --no-acl --dbname="$PGDATABASE" database.dump
```

The prelude can be empty. For an older archive without this file, inspect its
schema and extension requirements and verify restoration in an empty database
before switching production. Restore each object under its original key from
`objects.json`, apply the private-schema access prerequisite, and verify
login, ownership, artifacts and a paired node against
the recovered environment before switching production. The workflow's isolated
database rehearsal does not prove a full Supabase/Google disaster recovery.

## Publish the computer installer before presenting it in Web

1. Run **Build and verify cross-platform npm daemon** on the exact current main
   SHA for `1.1.0`. Require the build, `Required package (win32-x64)`
   and `Required Windows aggregate`. The package job performs a real loopback pairing and
   enrollment, managed start/status/stop/restart, workspace-root advertisement
   and identity reuse after the disposable installation is removed. No model is
   invoked by the connection fixture.
2. Dispatch `.github/workflows/daemon-github-release.yml` on that same `main`
   with `source_sha`, the matrix `candidate_run_id` and `version=1.1.0`.
   The workflow checks actual attempt-specific jobs, exact package hashes/size,
   source and platform receipts, and refuses an existing version tag. It renders
   the PowerShell installer with the package version, SHA-256 and length before uploading
   all assets to a draft and making the complete release public. Only versions
   with a prerelease suffix are marked as GitHub prereleases.
3. Confirm the stable release `artood-v1.1.0` exposes `install.ps1`, the exact tgz
   and verification receipts before the matching Web publication. The command
   supplied by Web contains only the server and short-lived pairing code.
   `DAEMON_CONNECT_VERSION` in `ConnectNodeDialog.tsx` must select that published
   version; do not deploy the corresponding Web image until the exact package
   has passed registry verification. Never replace an already published version
   with a new build: use a new version and update the matching pins instead.
4. npm publication is separate: follow
   [staged publishing](../scripts/npm-daemon/STAGED-PUBLISHING.md), then run the
   registry verification workflow. GitHub installer availability alone does not
   establish that the package is published or freshly installable from npm.
