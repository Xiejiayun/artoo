import {
  CreateProjectIdeaRequestSchema,
  MaterializeIdeaRequestSchema,
  RequirementDraftItemSchema,
  ResolveIdeaDisagreementRequestSchema,
} from "@artoo/domain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requestContext } from "./auth/auth-routes.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import {
  addIdeaDisagreement,
  createProjectIdea,
  escalateToIdea,
  getProjectIdeaDetail,
  listProjectIdeas,
  listProjectRequirements,
  materializeProjectIdea,
  pauseOrConvergeIdea,
  postIdeaMessage,
  resolveIdeaDisagreement,
} from "./services/idea-service.js";

const PostIdeaMessageSchema = z
  .object({
    body: z.string().min(1).max(8000),
    actor_type: z.enum(["user", "agent", "system"]).optional(),
    actor_id: z.string().min(1).max(128).optional(),
    advance_round: z.boolean().optional(),
    split_draft: z.array(RequirementDraftItemSchema).max(32).optional(),
  })
  .strict();

const AddDisagreementSchema = z
  .object({
    question: z.string().min(1).max(1000),
    positions_summary: z.string().max(4000).optional(),
    options: z.array(z.string().min(1).max(500)).min(1).max(10),
  })
  .strict();

const EscalateSchema = z.object({ reason: z.string().min(1).max(4000) }).strict();

export function registerIdeaRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get("/api/v1/projects/:id/ideas", async (request) => {
    const { id } = request.params as { id: string };
    return { ideas: await listProjectIdeas(requestContext(ctx, request), id) };
  });

  app.post("/api/v1/projects/:id/ideas", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = CreateProjectIdeaRequestSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid idea payload", parsed.error.flatten());
    const result = await createProjectIdea(requestContext(ctx, request), id, parsed.data);
    return reply.status(201).send(result);
  });

  app.get("/api/v1/ideas/:id", async (request) => {
    const { id } = request.params as { id: string };
    return getProjectIdeaDetail(requestContext(ctx, request), id);
  });

  app.post("/api/v1/ideas/:id/messages", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = PostIdeaMessageSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid idea message payload", parsed.error.flatten());
    const result = await postIdeaMessage(requestContext(ctx, request), id, parsed.data);
    return reply.status(result.paused_at_max_rounds && !result.message ? 200 : 201).send(result);
  });

  app.post("/api/v1/ideas/:id/pause", async (request) => {
    const { id } = request.params as { id: string };
    return { idea: await pauseOrConvergeIdea(requestContext(ctx, request), id, "pause") };
  });

  app.post("/api/v1/ideas/:id/converge", async (request) => {
    const { id } = request.params as { id: string };
    return { idea: await pauseOrConvergeIdea(requestContext(ctx, request), id, "converge") };
  });

  app.post("/api/v1/ideas/:id/disagreements", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = AddDisagreementSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid disagreement payload", parsed.error.flatten());
    const disagreement = await addIdeaDisagreement(requestContext(ctx, request), id, parsed.data);
    return reply.status(201).send({ disagreement });
  });

  app.post("/api/v1/ideas/:id/disagreements/:disId/resolve", async (request) => {
    const { id, disId } = request.params as { id: string; disId: string };
    const parsed = ResolveIdeaDisagreementRequestSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid resolution payload", parsed.error.flatten());
    return resolveIdeaDisagreement(requestContext(ctx, request), id, disId, parsed.data);
  });

  app.post("/api/v1/ideas/:id/materialize", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = MaterializeIdeaRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw AppError.validation("Invalid materialize payload", parsed.error.flatten());
    const result = await materializeProjectIdea(requestContext(ctx, request), id, parsed.data);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });

  app.get("/api/v1/projects/:id/requirements", async (request) => {
    const { id } = request.params as { id: string };
    return { requirements: await listProjectRequirements(requestContext(ctx, request), id) };
  });

  app.post("/api/v1/tasks/:id/escalate-to-idea", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = EscalateSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid escalation payload", parsed.error.flatten());
    const result = await escalateToIdea(requestContext(ctx, request), { kind: "task", id, reason: parsed.data.reason });
    return reply.status(201).send(result);
  });

  app.post("/api/v1/requirements/:id/escalate-to-idea", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = EscalateSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid escalation payload", parsed.error.flatten());
    const result = await escalateToIdea(requestContext(ctx, request), {
      kind: "requirement",
      id,
      reason: parsed.data.reason,
    });
    return reply.status(201).send(result);
  });
}
