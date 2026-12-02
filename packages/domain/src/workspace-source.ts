import { z } from "zod";

const sha256Pattern = /^sha256:[a-f0-9]{64}$/;
const gitShaPattern = /^[a-f0-9]{40}$/;

export const GitRemoteProviderSchema = z.enum(["github", "gitlab", "gitea", "generic"]);
export type GitRemoteProvider = z.infer<typeof GitRemoteProviderSchema>;

export const WorkspaceSourceV1Schema = z.discriminatedUnion("kind", [
  z
    .object({
      version: z.literal(1),
      kind: z.literal("git_remote"),
      url: z.string().min(1).max(2048),
      default_branch: z.string().min(1).max(256).default("main"),
      provider: GitRemoteProviderSchema.default("github"),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      kind: z.literal("local_folder"),
      root_path: z.string().min(1).max(4096),
      sync_mode: z.enum(["single_node", "server_snapshot"]),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      kind: z.literal("vcs_plugin"),
      vcs: z.enum(["svn", "perforce", "hg"]),
      endpoint: z.string().min(1).max(2048),
    })
    .strict(),
]);
export type WorkspaceSourceV1 = z.infer<typeof WorkspaceSourceV1Schema>;

/** v1 supports only git_remote; local_folder and vcs_plugin fail closed until explicitly qualified. */
export function isSupportedWorkspaceSourceV1(
  source: WorkspaceSourceV1,
): source is Extract<WorkspaceSourceV1, { kind: "git_remote" }> {
  return source.kind === "git_remote";
}

export const VersionRefV1Schema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("git_commit"),
      sha: z.string().regex(gitShaPattern, "git commit sha must be 40 lowercase hex chars"),
      ref: z.string().min(1).max(256).optional(),
      tree_sha: z.string().regex(gitShaPattern).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("snapshot_digest"),
      digest: z.string().regex(sha256Pattern),
    })
    .strict(),
  z
    .object({
      kind: z.literal("vcs_revision"),
      vcs: z.enum(["svn", "perforce", "hg"]),
      revision: z.string().min(1).max(256),
    })
    .strict(),
]);
export type VersionRefV1 = z.infer<typeof VersionRefV1Schema>;

export const SealedChangeManifestV1Schema = z
  .object({
    version: z.literal(1),
    run_id: z.string().min(1).max(128),
    workspace_source: WorkspaceSourceV1Schema,
    base_version: VersionRefV1Schema,
    sealed_version: VersionRefV1Schema,
    manifest_digest: z.string().regex(sha256Pattern),
    files_count: z.number().int().min(0).max(50_000),
    total_bytes: z.number().int().min(0),
    closure_confirmed: z.literal(true),
    sealed_at: z.string().datetime(),
  })
  .strict();
export type SealedChangeManifestV1 = z.infer<typeof SealedChangeManifestV1Schema>;

export const StructuredDiffEntryV1Schema = z
  .object({
    path: z.string().min(1).max(1024),
    status: z.enum(["added", "modified", "deleted", "renamed"]),
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    patch_excerpt: z.string().max(16_384).optional(),
  })
  .strict();
export type StructuredDiffEntryV1 = z.infer<typeof StructuredDiffEntryV1Schema>;

export const StructuredDiffV1Schema = z
  .object({
    version: z.literal(1),
    base_version: VersionRefV1Schema,
    target_version: VersionRefV1Schema,
    files: z.array(StructuredDiffEntryV1Schema).max(1000),
    truncated: z.boolean().default(false),
  })
  .strict();
export type StructuredDiffV1 = z.infer<typeof StructuredDiffV1Schema>;

export const MergeOutcomeV1Schema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("merged"),
      merged_version: VersionRefV1Schema,
      manifest_digest: z.string().regex(sha256Pattern),
      parents: z.array(VersionRefV1Schema).min(2),
    })
    .strict(),
  z
    .object({
      status: z.literal("conflict"),
      base_version: VersionRefV1Schema,
      inputs: z.array(VersionRefV1Schema).min(2),
      conflict_paths: z.array(z.string().min(1)).min(1),
      summary: z.string().min(1).max(2000),
    })
    .strict(),
]);
export type MergeOutcomeV1 = z.infer<typeof MergeOutcomeV1Schema>;
