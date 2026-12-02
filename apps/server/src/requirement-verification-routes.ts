import { RequirementVerificationStateSchema, VersionRefV1Schema } from "@artoo/domain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requestContext } from "./auth/auth-routes.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import {
  acceptRequirement,
  getRequirementWithVerification,
  getUnifiedInbox,
  listProjectRequirementsProgress,
  recordRequirementVerification,
} from "./services/requirement-verification-service.js";
import {
  recordIndependentRequirementReview,
  triggerBoundedAutoRepair,
} from "./services/requirement-review-repair-service.js";

const RecordIndependentReviewSchema = z
  .object({
    author_agent_id: z.string().min(1).max(128),
    reviewer_agent_id: z.string().min(1).max(128),
    manifest_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    outcome: z.enum(["approved", "changes_requested"]),
    findings_summary: z.string().min(1).max(4000),
    criteria_coverage: z
      .array(z.object({ criterion: z.string().min(1), covered: z.boolean(), note: z.string().optional() }).strict())
      .optional(),
  })
  .strict();

const AutoRepairBodySchema = z.object({ reason: z.string().max(4000).optional() }).strict();

const RecordVerificationBodySchema = z
  .object({
    version_ref: VersionRefV1Schema,
    manifest_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    profile_id: z.string().min(1).max(128),
    state: RequirementVerificationStateSchema,
    passed: z.number().int().min(0),
    total: z.number().int().min(0),
    repair_attempt: z.number().int().min(0).optional(),
    failing_log_excerpt: z.string().max(8000).nullable().optional(),
    recorded_by_computer_id: z.string().min(1).nullable().optional(),
  })
  .strict();

export function registerRequirementVerificationRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get("/api/v1/inbox", async (request) => {
    return getUnifiedInbox(requestContext(ctx, request));
  });

  app.get("/api/v1/projects/:id/requirements/progress", async (request) => {
    const { id } = request.params as { id: string };
    return listProjectRequirementsProgress(requestContext(ctx, request), id);
  });

  app.get("/api/v1/requirements/:id", async (request) => {
    const { id } = request.params as { id: string };
    return { requirement: await getRequirementWithVerification(requestContext(ctx, request), id) };
  });

  app.post("/api/v1/requirements/:id/verifications", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = RecordVerificationBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid verification receipt payload", parsed.error.flatten());
    const requirement = await recordRequirementVerification(requestContext(ctx, request), id, parsed.data);
    return reply.status(201).send({ requirement });
  });

  app.post("/api/v1/requirements/:id/accept", async (request) => {
    const { id } = request.params as { id: string };
    const requirement = await acceptRequirement(requestContext(ctx, request), id);
    return { requirement };
  });

  app.post("/api/v1/requirements/:id/independent-reviews", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = RecordIndependentReviewSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid independent review payload", parsed.error.flatten());
    const review = await recordIndependentRequirementReview(requestContext(ctx, request), id, parsed.data);
    return reply.status(201).send({ review });
  });

  app.post("/api/v1/requirements/:id/auto-repair", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = AutoRepairBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) throw AppError.validation("Invalid auto-repair payload", parsed.error.flatten());
    const result = await triggerBoundedAutoRepair(requestContext(ctx, request), id, parsed.data);
    return reply.status(201).send(result);
  });
}
