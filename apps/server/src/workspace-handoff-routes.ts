import { SealedChangeManifestV1Schema } from "@artoo/domain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requestContext } from "./auth/auth-routes.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import {
  getProjectWorkspaceSource,
  listVersionHandoffs,
  recordVersionHandoff,
  setProjectWorkspaceSource,
  verifyVersionHandoffDigest,
} from "./services/workspace-handoff-service.js";

const RecordHandoffBodySchema = z
  .object({
    manifest: SealedChangeManifestV1Schema,
    task_id: z.string().min(1).nullable().optional(),
    requirement_id: z.string().min(1).nullable().optional(),
    computer_id: z.string().min(1).nullable().optional(),
  })
  .strict();

const VerifyHandoffBodySchema = z
  .object({
    observed_manifest_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict();

export function registerWorkspaceHandoffRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get("/api/v1/projects/:id/workspace-source", async (request) => {
    const { id } = request.params as { id: string };
    return { workspace_source: await getProjectWorkspaceSource(requestContext(ctx, request), id) };
  });

  app.put("/api/v1/projects/:id/workspace-source", async (request) => {
    const { id } = request.params as { id: string };
    const workspace_source = await setProjectWorkspaceSource(requestContext(ctx, request), id, request.body);
    return { workspace_source };
  });

  app.get("/api/v1/projects/:id/handoffs", async (request) => {
    const { id } = request.params as { id: string };
    return { handoffs: await listVersionHandoffs(requestContext(ctx, request), id) };
  });

  app.post("/api/v1/projects/:id/handoffs", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = RecordHandoffBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid version handoff payload", parsed.error.flatten());
    const handoff = await recordVersionHandoff(requestContext(ctx, request), id, parsed.data);
    return reply.status(201).send({ handoff });
  });

  app.post("/api/v1/projects/:id/handoffs/:handoffId/verify", async (request) => {
    const { id, handoffId } = request.params as { id: string; handoffId: string };
    const parsed = VerifyHandoffBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid digest verification payload", parsed.error.flatten());
    return verifyVersionHandoffDigest(
      requestContext(ctx, request),
      id,
      handoffId,
      parsed.data.observed_manifest_digest,
    );
  });
}
