import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requestContext } from "./auth/auth-routes.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import {
  approvePostMergeDeployGate,
  approvePreMergeDeployGate,
  executeDeployOnMerge,
  triggerPostMergeDeploy,
} from "./services/deployment-gate-service.js";
import {
  listProjectLiveDeployments,
  recordExternalLiveProbe,
  rollbackLiveDeployment,
  submitLiveBusinessAcceptance,
} from "./services/live-deployment-service.js";

const ExternalProbeBodySchema = z
  .object({
    observed_url: z.string().url(),
    http_status: z.number().int().min(100).max(599),
    observed_release_id: z.string().min(1).nullable(),
    observed_artifact_digest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .nullable(),
    functional_checks: z
      .array(z.object({ name: z.string().min(1), passed: z.boolean(), detail: z.string().optional() }).strict())
      .min(1),
    probed_at: z.string().optional(),
  })
  .strict();

const BusinessAcceptanceBodySchema = z
  .object({
    outcome: z.enum(["accepted", "rejected"]),
    notes: z.string().max(4000).optional(),
    checklist: z.array(z.object({ item: z.string().min(1), passed: z.boolean() }).strict()),
  })
  .strict();

const LiveRollbackBodySchema = z
  .object({
    automatic: z.boolean().optional(),
    reason: z.string().min(1).max(2000),
    reprobe: ExternalProbeBodySchema,
  })
  .strict();

const PostMergeGateBodySchema = z
  .object({
    merged_commit_sha: z.string().regex(/^[a-f0-9]{40}$/),
    artifact_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    target_environment: z.string().min(1).max(256).optional(),
    decider_kind: z.enum(["user", "decision_maker_agent"]).optional(),
    decider_agent_id: z.string().min(1).max(128).nullable().optional(),
    requires_human_approval: z.boolean().optional(),
    rationale: z.string().max(4000).optional(),
    revision: z.number().int().min(1).optional(),
  })
  .strict();

const TriggerPostMergeDeployBodySchema = z
  .object({
    gate_id: z.string().min(1),
    idempotency_key: z.string().min(1).max(128).optional(),
    pipeline_run_id: z.string().min(1).max(256).optional(),
  })
  .strict();

const PreMergeGateBodySchema = z
  .object({
    base_branch_sha: z.string().regex(/^[a-f0-9]{40}$/),
    candidate_sha: z.string().regex(/^[a-f0-9]{40}$/),
    artifact_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    target_environment: z.string().min(1).max(256).optional(),
    decider_kind: z.enum(["user", "decision_maker_agent"]).optional(),
    decider_agent_id: z.string().min(1).max(128).nullable().optional(),
    requires_human_approval: z.boolean().optional(),
    rationale: z.string().max(4000).optional(),
    revision: z.number().int().min(1).optional(),
  })
  .strict();

const ExecuteDeployOnMergeBodySchema = z
  .object({
    gate_id: z.string().min(1),
    current_base_branch_sha: z.string().regex(/^[a-f0-9]{40}$/),
    observed_merge_commit_sha: z.string().regex(/^[a-f0-9]{40}$/),
    pipeline_run_id: z.string().min(1).max(256).optional(),
    idempotency_key: z.string().min(1).max(128).optional(),
  })
  .strict();

export function registerDeploymentGateRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.post("/api/v1/projects/:id/deliveries/:deliveryId/pre-merge-gate", async (request, reply) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    const parsed = PreMergeGateBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid pre-merge gate payload", parsed.error.flatten());
    const result = await approvePreMergeDeployGate(requestContext(ctx, request), id, deliveryId, parsed.data);
    return reply.status(201).send(result);
  });

  app.post("/api/v1/projects/:id/deliveries/:deliveryId/execute-deploy-on-merge", async (request, reply) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    const parsed = ExecuteDeployOnMergeBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid deploy-on-merge execution payload", parsed.error.flatten());
    const result = await executeDeployOnMerge(requestContext(ctx, request), id, deliveryId, parsed.data);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });

  app.post("/api/v1/projects/:id/deliveries/:deliveryId/post-merge-gate", async (request, reply) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    const parsed = PostMergeGateBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid post-merge gate payload", parsed.error.flatten());
    const result = await approvePostMergeDeployGate(requestContext(ctx, request), id, deliveryId, parsed.data);
    return reply.status(201).send(result);
  });

  app.post("/api/v1/projects/:id/deliveries/:deliveryId/trigger-post-merge-deploy", async (request, reply) => {
    const { id, deliveryId } = request.params as { id: string; deliveryId: string };
    const parsed = TriggerPostMergeDeployBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid post-merge deploy payload", parsed.error.flatten());
    const result = await triggerPostMergeDeploy(requestContext(ctx, request), id, deliveryId, parsed.data);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });

  app.get("/api/v1/projects/:id/live-deployments", async (request) => {
    const { id } = request.params as { id: string };
    return { deployments: await listProjectLiveDeployments(requestContext(ctx, request), id) };
  });

  app.post("/api/v1/projects/:id/live-deployments/:deploymentId/probe", async (request) => {
    const { id, deploymentId } = request.params as { id: string; deploymentId: string };
    const parsed = ExternalProbeBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid external probe payload", parsed.error.flatten());
    return { deployment: await recordExternalLiveProbe(requestContext(ctx, request), id, deploymentId, parsed.data) };
  });

  app.post("/api/v1/projects/:id/live-deployments/:deploymentId/business-acceptance", async (request) => {
    const { id, deploymentId } = request.params as { id: string; deploymentId: string };
    const parsed = BusinessAcceptanceBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid business acceptance payload", parsed.error.flatten());
    return {
      deployment: await submitLiveBusinessAcceptance(requestContext(ctx, request), id, deploymentId, parsed.data),
    };
  });

  app.post("/api/v1/projects/:id/live-deployments/:deploymentId/rollback", async (request) => {
    const { id, deploymentId } = request.params as { id: string; deploymentId: string };
    const parsed = LiveRollbackBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid live rollback payload", parsed.error.flatten());
    return rollbackLiveDeployment(requestContext(ctx, request), id, deploymentId, parsed.data);
  });
}
