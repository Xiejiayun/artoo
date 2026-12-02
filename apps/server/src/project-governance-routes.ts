import { RecordProjectDecisionRequestSchema, UpdateProjectAuthorizationRequestSchema } from "@artoo/domain";
import type { FastifyInstance } from "fastify";
import { requestContext } from "./auth/auth-routes.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import {
  getProjectAuthorization,
  listProjectDecisions,
  recordProjectDecision,
  revokeProjectAuthorization,
  updateProjectAuthorization,
} from "./services/project-governance-service.js";

export function registerProjectGovernanceRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get("/api/v1/projects/:id/authorization", async (request) => {
    const { id } = request.params as { id: string };
    const authorization = await getProjectAuthorization(requestContext(ctx, request), id);
    return { authorization };
  });

  app.put("/api/v1/projects/:id/authorization", async (request) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateProjectAuthorizationRequestSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid project authorization payload", parsed.error.flatten());
    const authorization = await updateProjectAuthorization(requestContext(ctx, request), id, parsed.data);
    return { authorization };
  });

  app.post("/api/v1/projects/:id/authorization/revoke", async (request) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { expected_version?: unknown };
    if (typeof body.expected_version !== "number" || !Number.isInteger(body.expected_version)) {
      throw AppError.validation("expected_version integer is required to revoke authorization");
    }
    const authorization = await revokeProjectAuthorization(requestContext(ctx, request), id, body.expected_version);
    return { authorization };
  });

  app.get("/api/v1/projects/:id/decisions", async (request) => {
    const { id } = request.params as { id: string };
    const decisions = await listProjectDecisions(requestContext(ctx, request), id);
    return { decisions };
  });

  app.post("/api/v1/projects/:id/decisions", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = RecordProjectDecisionRequestSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid project decision payload", parsed.error.flatten());
    const result = await recordProjectDecision(requestContext(ctx, request), id, parsed.data);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });
}
