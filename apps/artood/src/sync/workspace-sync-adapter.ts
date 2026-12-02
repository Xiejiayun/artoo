import type {
  MergeOutcomeV1,
  SealedChangeManifestV1,
  StructuredDiffV1,
  VersionRefV1,
  WorkspaceSourceV1,
} from "@artoo/domain";

export class UnsupportedWorkspaceSourceError extends Error {
  readonly code = "UNSUPPORTED_WORKSPACE_SOURCE" as const;
  constructor(kind: string) {
    super(`UNSUPPORTED_WORKSPACE_SOURCE: workspace source kind '${kind}' is not enabled in this runtime`);
    this.name = "UnsupportedWorkspaceSourceError";
  }
}

export interface PreparedIsolatedWorkspace {
  readonly runId: string;
  readonly worktreePath: string;
  readonly baseVersion: VersionRefV1;
  readonly branchName: string;
}

export interface RunClosureProof {
  readonly runId: string;
  readonly closedAt: string;
  readonly processTreeGone: true;
}

export interface WorkspaceSyncAdapter<TSource extends WorkspaceSourceV1 = WorkspaceSourceV1> {
  readonly kind: TSource["kind"];
  prepareIsolatedWorkspace(
    source: TSource,
    baseVersion: VersionRefV1,
    runId: string,
    branchName?: string,
  ): Promise<PreparedIsolatedWorkspace>;
  sealAndPublishChange(
    source: TSource,
    workspace: PreparedIsolatedWorkspace,
    closureProof: RunClosureProof,
  ): Promise<SealedChangeManifestV1>;
  fetchAndVerifyVersion(
    source: TSource,
    version: VersionRefV1,
    expectedManifestDigest: string,
    runId: string,
  ): Promise<PreparedIsolatedWorkspace>;
  mergeVersions(
    source: TSource,
    baseVersion: VersionRefV1,
    inputs: readonly VersionRefV1[],
    integrationBranch: string,
  ): Promise<MergeOutcomeV1>;
  generateDiff(source: TSource, baseVersion: VersionRefV1, targetVersion: VersionRefV1): Promise<StructuredDiffV1>;
}

/** Fail-closed registry for WorkspaceSyncAdapters. Unregistered kinds (e.g. local_folder, vcs_plugin) throw UNSUPPORTED_WORKSPACE_SOURCE. */
export class WorkspaceSyncRegistry {
  readonly #adapters = new Map<WorkspaceSourceV1["kind"], WorkspaceSyncAdapter>();

  register(adapter: WorkspaceSyncAdapter): this {
    this.#adapters.set(adapter.kind, adapter);
    return this;
  }

  resolve(source: WorkspaceSourceV1): WorkspaceSyncAdapter {
    const adapter = this.#adapters.get(source.kind);
    if (!adapter) {
      throw new UnsupportedWorkspaceSourceError(source.kind);
    }
    return adapter;
  }

  supports(kind: WorkspaceSourceV1["kind"]): boolean {
    return this.#adapters.has(kind);
  }
}
