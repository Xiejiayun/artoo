import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requestContext } from "./auth/auth-routes.js";
import { requireAdministrator } from "./auth/request-auth.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import {
  confirmProcessClosureAndRelease,
  failoverTaskToInstance,
  heartbeatRunEpoch,
  issueRunEpochLease,
  markLeaseExpiredUncertain,
  requestEmergencyStop,
} from "./services/run-epoch-recovery-service.js";

const EpochNumberSchema = z.object({ epoch: z.number().int().min(1) }).strict();
const ConfirmClosureSchema = z
  .object({
    epoch: z.number().int().min(1),
    process_tree_gone: z.boolean(),
    remaining_pids: z.number().int().min(0),
  })
  .strict();
const FailoverBodySchema = z.object({ target_agent_instance_id: z.string().min(1).max(128) }).strict();

export function registerRunEpochRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.post("/api/v1/runs/:id/epoch-lease", async (request, reply) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { ttl_ms?: number };
    const lease = await issueRunEpochLease(c, { runId: id, ttlMs: body.ttl_ms });
    return reply.status(201).send({ lease });
  });

  app.post("/api/v1/runs/:id/epoch-heartbeat", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const parsed = EpochNumberSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("epoch integer is required");
    const lease = await heartbeatRunEpoch(c, { runId: id, epoch: parsed.data.epoch });
    return { lease };
  });

  app.post("/api/v1/runs/:id/epoch-expire", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const lease = await markLeaseExpiredUncertain(c, { runId: id });
    return { lease };
  });

  app.post("/api/v1/runs/:id/emergency-stop", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const lease = await requestEmergencyStop(c, id);
    return { lease };
  });

  app.post("/api/v1/runs/:id/confirm-closure", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const parsed = ConfirmClosureSchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("Invalid closure confirmation payload");
    const lease = await confirmProcessClosureAndRelease(c, {
      runId: id,
      ...parsed.data,
    });
    return { lease };
  });

  app.post("/api/v1/tasks/:id/failover", async (request, reply) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const parsed = FailoverBodySchema.safeParse(request.body);
    if (!parsed.success) throw AppError.validation("target_agent_instance_id is required");
    const result = await failoverTaskToInstance(c, {
      taskId: id,
      targetAgentInstanceId: parsed.data.target_agent_instance_id,
    });
    return reply.status(201).send(result);
  });
}
