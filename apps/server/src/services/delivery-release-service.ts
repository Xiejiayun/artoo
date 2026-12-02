import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import {
  appendEvent,
  computers,
  deliveryBatches,
  deliveryBatchRequirements,
  projectRequirements,
  requirementVerifications,
} from "@artoo/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";

const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// Process-scoped Ed25519 signing key pair used when an external PEM isn't injected.
let cachedSigningPair: { keyId: string; privateKeyPem: string; publicKeyPem: string } | undefined;

function getAuditSigningKeyPair(): { keyId: string; privateKeyPem: string; publicKeyPem: string } {
  if (!cachedSigningPair) {
    const pair = generateKeyPairSync("ed25519");
    const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const keyId = `ed25519-${createHash("sha256").update(publicKeyPem).digest("hex").slice(0, 16)}`;
    cachedSigningPair = { keyId, privateKeyPem, publicKeyPem };
  }
  return cachedSigningPair;
}

export interface SignedDeliveryAuditBundleV1 {
  version: 1;
  bundle: {
    delivery_id: string;
    organization_id: string;
    project_id: string;
    executor_kind: string;
    state: string;
    head_branch: string;
    base_branch: string;
    candidate_sha: string;
    merge_commit_sha: string | null;
    candidate_manifest_digest: string;
    release_tag: string | null;
    release_url: string | null;
    checksums_sha256: string | null;
    requirements: Array<{
      id: string;
      code: string;
      title: string;
      stage: string;
      verification_id: string | null;
      verification_state: string | null;
      passed: number | null;
      total: number | null;
      manifest_digest: string | null;
    }>;
    exported_at: string;
  };
  signature: {
    algorithm: "ed25519-v1";
    key_id: string;
    public_key_pem: string;
    payload_sha256: string;
    signature_base64: string;
  };
}

/** Deterministic offline verifier for ed25519-v1 signed delivery audit bundles. */
export function verifySignedDeliveryAuditBundle(signed: SignedDeliveryAuditBundleV1): boolean {
  if (signed.version !== 1 || signed.signature.algorithm !== "ed25519-v1") return false;
  const canonical = JSON.stringify(signed.bundle);
  const digest = `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
  if (digest !== signed.signature.payload_sha256) return false;
  const pubKey = createPublicKey(signed.signature.public_key_pem);
  return verify(null, Buffer.from(canonical, "utf8"), pubKey, Buffer.from(signed.signature.signature_base64, "base64"));
}

export async function publishDeliveryGithubRelease(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
  input: {
    release_tag: string;
    release_url: string;
    checksums_sha256: string;
  },
) {
  if (!SAFE_TAG_RE.test(input.release_tag)) throw AppError.validation("Invalid release_tag");
  if (!/^sha256:[a-f0-9]{64}$/.test(input.checksums_sha256)) {
    throw AppError.validation("checksums_sha256 must be a sha256:<64-hex> digest");
  }
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deliveryBatches)
      .where(
        and(
          eq(deliveryBatches.id, deliveryId),
          eq(deliveryBatches.projectId, projectId),
          eq(deliveryBatches.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!row) throw AppError.notFound("delivery batch not found");
    if (row.state !== "merged" || !row.mergeCommitSha) {
      throw AppError.conflict(
        `RELEASE_REQUIRES_MERGED_COMMIT: delivery batch ${deliveryId} must be merged with confirmed merge_commit_sha before publishing a GitHub Release`,
        { code: "RELEASE_REQUIRES_MERGED_COMMIT", state: row.state },
      );
    }

    const onlineComputers = await tx
      .select()
      .from(computers)
      .where(
        and(
          eq(computers.organizationId, ctx.organizationId),
          eq(computers.status, "online"),
          isNull(computers.deletedAt),
        ),
      );
    const hasReleaseNode = onlineComputers.some(
      (c) => Array.isArray(c.capabilities) && (c.capabilities as string[]).includes("delivery.github_release"),
    );
    if (!hasReleaseNode) {
      throw AppError.conflict(
        "NO_AUTHORIZED_DELIVERY_NODE: no online node advertises 'delivery.github_release' permission",
        { code: "NO_AUTHORIZED_DELIVERY_NODE", required_capability: "delivery.github_release" },
      );
    }

    const now = ctx.clock.nowIso();
    const [updated] = await tx
      .update(deliveryBatches)
      .set({
        state: "released",
        releaseTag: input.release_tag,
        releaseUrl: input.release_url,
        checksumsSha256: input.checksums_sha256,
        updatedAt: now,
      })
      .where(eq(deliveryBatches.id, deliveryId))
      .returning();

    const links = await tx
      .select({ requirementId: deliveryBatchRequirements.requirementId })
      .from(deliveryBatchRequirements)
      .where(eq(deliveryBatchRequirements.deliveryBatchId, deliveryId));
    const reqIds = links.map((l) => l.requirementId);
    if (reqIds.length) {
      await tx
        .update(projectRequirements)
        .set({ stage: "released", deliveryRef: input.release_url, updatedAt: now })
        .where(inArray(projectRequirements.id, reqIds));
    }

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.delivery.released",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: deliveryId,
        projectId,
        payload: {
          delivery_id: deliveryId,
          release_tag: input.release_tag,
          release_url: input.release_url,
          checksums_sha256: input.checksums_sha256,
          merge_commit_sha: row.mergeCommitSha,
          requirement_ids: reqIds,
        },
      }),
    );

    return {
      delivery_id: updated!.id,
      state: updated!.state,
      release_tag: updated!.releaseTag,
      release_url: updated!.releaseUrl,
      checksums_sha256: updated!.checksumsSha256,
      merge_commit_sha: updated!.mergeCommitSha,
    };
  });
}

export async function exportSignedDeliveryAuditBundle(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
): Promise<SignedDeliveryAuditBundleV1> {
  const db = ctx.db.db;
  const [row] = await db
    .select()
    .from(deliveryBatches)
    .where(
      and(
        eq(deliveryBatches.id, deliveryId),
        eq(deliveryBatches.projectId, projectId),
        eq(deliveryBatches.organizationId, ctx.organizationId),
      ),
    );
  if (!row) throw AppError.notFound("delivery batch not found");

  const links = await db
    .select({ requirementId: deliveryBatchRequirements.requirementId })
    .from(deliveryBatchRequirements)
    .where(eq(deliveryBatchRequirements.deliveryBatchId, deliveryId));
  const reqIds = links.map((l) => l.requirementId);
  const reqRows = reqIds.length
    ? await db
        .select()
        .from(projectRequirements)
        .where(and(eq(projectRequirements.organizationId, ctx.organizationId), inArray(projectRequirements.id, reqIds)))
    : [];
  const verIds = reqRows.map((r) => r.latestVerificationId).filter((v): v is string => Boolean(v));
  const verRows = verIds.length
    ? await db
        .select()
        .from(requirementVerifications)
        .where(
          and(
            eq(requirementVerifications.organizationId, ctx.organizationId),
            inArray(requirementVerifications.id, verIds),
          ),
        )
    : [];
  const verById = new Map(verRows.map((v) => [v.id, v]));

  const bundle: SignedDeliveryAuditBundleV1["bundle"] = {
    delivery_id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    executor_kind: row.executorKind,
    state: row.state,
    head_branch: row.headBranch,
    base_branch: row.baseBranch,
    candidate_sha: row.candidateSha,
    merge_commit_sha: row.mergeCommitSha,
    candidate_manifest_digest: row.candidateManifestDigest,
    release_tag: row.releaseTag,
    release_url: row.releaseUrl,
    checksums_sha256: row.checksumsSha256,
    requirements: reqRows
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((r) => {
        const ver = r.latestVerificationId ? verById.get(r.latestVerificationId) : undefined;
        return {
          id: r.id,
          code: r.code,
          title: r.title,
          stage: r.stage,
          verification_id: ver?.id ?? null,
          verification_state: ver?.state ?? null,
          passed: ver?.passedCount ?? null,
          total: ver?.totalCount ?? null,
          manifest_digest: ver?.manifestDigest ?? null,
        };
      }),
    exported_at: ctx.clock.nowIso(),
  };

  const canonical = JSON.stringify(bundle);
  const payloadSha256 = `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
  const keyPair = getAuditSigningKeyPair();
  const signatureBase64 = sign(null, Buffer.from(canonical, "utf8"), keyPair.privateKeyPem).toString("base64");

  return {
    version: 1,
    bundle,
    signature: {
      algorithm: "ed25519-v1",
      key_id: keyPair.keyId,
      public_key_pem: keyPair.publicKeyPem,
      payload_sha256: payloadSha256,
      signature_base64: signatureBase64,
    },
  };
}
