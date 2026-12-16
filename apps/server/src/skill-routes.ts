import { CreateSkillRolloutSchema, InstallSkillRequestSchema, SkillRefSchema, SkillSearchSchema } from "@artoo/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { requestContext } from "./auth/auth-routes.js";
import { requireAdministrator } from "./auth/request-auth.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import * as skillService from "./services/skill-service.js";
import { createSkillCatalog, searchOnlineSkills } from "./services/skill-catalog.js";
import {
  cancelQueuedSkillInstalls,
  listSkillMachines,
  listSkillRollouts,
  startSkillRollout,
} from "./services/skill-rollouts.js";
import type { NodeRegistry } from "./ws/node-registry.js";

/** Register skill installs and scoped reads in the existing app scope. */
export function registerSkillRoutes(app: FastifyInstance, ctx: ServerContext, registry: NodeRegistry): void {
  const rc = (req: FastifyRequest): ServerContext => requestContext(ctx, req);
  const catalog = createSkillCatalog();
  app.get("/api/v1/skills/online", async (req, reply) => {
    const query = SkillSearchSchema.safeParse(req.query);
    if (!query.success) throw AppError.validation("Enter a public search term of 2–100 characters.");
    void reply.header("Cache-Control", "no-store");
    return { skills: await searchOnlineSkills(query.data.q) };
  });
  app.get("/api/v1/skills/online/preview", async (req, reply) => {
    const actor = rc(req);
    await requireAdministrator(actor);
    const ref = SkillRefSchema.safeParse(req.query);
    if (!ref.success) throw AppError.validation("Invalid public skill reference.");
    void reply.header("Cache-Control", "no-store");
    return { preview: await catalog.preview(actor.actorUserId, ref.data) };
  });
  app.get("/api/v1/skills/machines", async (req) => {
    const actor = rc(req);
    await requireAdministrator(actor);
    return { machines: await listSkillMachines(actor, registry) };
  });
  app.post("/api/v1/skills/rollouts", async (req, reply) => {
    const actor = rc(req);
    await requireAdministrator(actor);
    const request = CreateSkillRolloutSchema.safeParse(req.body);
    if (!request.success) throw AppError.validation("Review the skill and select one or more distinct machines.");
    const bundle = catalog.bundle(actor.actorUserId, request.data.sha256);
    const id = await startSkillRollout(actor, registry, request.data, bundle);
    void reply.status(202);
    return { rollout_id: id };
  });
  app.get("/api/v1/skills/rollouts", async (req) => {
    const actor = rc(req);
    await requireAdministrator(actor);
    return { rollouts: await listSkillRollouts(actor) };
  });
  app.post("/api/v1/skills/rollouts/:id/cancel", async (req) => ({
    cancelled: await cancelQueuedSkillInstalls(rc(req), (req.params as { id: string }).id),
  }));
  // Skill registry (#24): durable installs/read APIs over the v1alpha1 manifest contract.
  app.post("/api/v1/skills/install", async (req, reply) => {
    const parsed = InstallSkillRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw AppError.validation("invalid skill install payload", { issues: parsed.error.issues });
    }
    const skill = await skillService.installSkill(rc(req), parsed.data);
    void reply.status(201);
    return { skill };
  });

  app.get("/api/v1/skills", async (req) => {
    const q = req.query as { project_id?: string; enabled?: string };
    let enabled: boolean | undefined;
    if (q.enabled !== undefined && q.enabled !== "") {
      if (q.enabled !== "true" && q.enabled !== "false") {
        throw AppError.validation("enabled filter must be 'true' or 'false'", { enabled: q.enabled });
      }
      enabled = q.enabled === "true";
    }
    return {
      skills: await skillService.listSkillInstalls(rc(req), {
        projectId: q.project_id,
        enabled,
      }),
    };
  });

  app.get("/api/v1/skills/:id", async (req) => {
    const { id } = req.params as { id: string };
    return { skill: await skillService.getSkillInstall(rc(req), id) };
  });
}
