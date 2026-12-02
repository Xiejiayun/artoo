import { CiCheckSummaryV1Schema, DeliveryExecutorKindSchema } from "@artoo/domain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requestContext } from "./auth/auth-routes.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import {
  confirmDeliveryMerge,
  createDeliveryBatch,
  listProjectDeliveries,
  syncDeliveryCiStatus,
  withdrawDeliveryBatch,
} from "./services/delivery-service.js";
import { exportSignedDeliveryAuditBundle, publishDeliveryGithubRelease } from "./services/delivery-release-service.js";

const PublishReleaseBodySchema = z
  .object({
    release_tag: z.string().min(1).max(128),
    release_url: z.string().url(),
    checksums_sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict();

const CreateDeliveryBodySchema = z
  .object({
    executor_kind: DeliveryExecutorKindSchema,
    idempotency_key: z.string().min(1).max(128),
    requirement_ids: z.array(z.string().min(1)).min(1).max(64),
    head_branch: z.string().min(1).max(256),
    base_branch: z.string().min(1).max(256).optional(),
    candidate_sha: z.string().regex(/^[a-f0-9]{40}$/),
    candidate_manifest_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    pr_number: z.number().int().min(1).optional(),
    pr_url: z.string().url().optional(),
  })
  .strict();

const ConfirmMergeBodySchema = z
  .object({
    merge_commit_sha: z.string().regex(/^[a-f0-9]{40}$/),
    candidate_sha: z.string().regex(/^[a-f0-9]{40}$/),
  })
  .strict();

export function registerDeliveryRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get("/api/v1/projects/:id/deliveries", async (request) => {
    const { id } = request.params as { id: string };
    return { deliveries: await listProjectDeliveries(requestContext(ctx, request), id) };
  });

  app.post("/api/v1/projects/:id/deliveries", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = CreateDeliveryBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid delivery payload", parsed.error.flatten());
    const result = await createDeliveryBatch(requestContext(ctx, request), id, parsed.data);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });

  app.post("/api/v1/projects/:id/deliveries/:deliveryId/sync-ci", async (request) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    const parsed = CiCheckSummaryV1Schema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid CI check summary", parsed.error.flatten());
    return { delivery: await syncDeliveryCiStatus(requestContext(ctx, request), id, deliveryId, parsed.data) };
  });

  app.post("/api/v1/projects/:id/deliveries/:deliveryId/confirm-merge", async (request) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    const parsed = ConfirmMergeBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid merge confirmation payload", parsed.error.flatten());
    return { delivery: await confirmDeliveryMerge(requestContext(ctx, request), id, deliveryId, parsed.data) };
  });

  app.post("/api/v1/projects/:id/deliveries/:deliveryId/rollback", async (request) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    return withdrawDeliveryBatch(requestContext(ctx, request), id, deliveryId);
  });

  app.post("/api/v1/projects/:id/deliveries/:deliveryId/publish-release", async (request) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    const parsed = PublishReleaseBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid release publication payload", parsed.error.flatten());
    return { release: await publishDeliveryGithubRelease(requestContext(ctx, request), id, deliveryId, parsed.data) };
  });

  app.get("/api/v1/projects/:id/deliveries/:deliveryId/audit-bundle", async (request) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    return exportSignedDeliveryAuditBundle(requestContext(ctx, request), id, deliveryId);
  });
}
