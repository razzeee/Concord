import { loadWorkspaceAccess } from "@concord/auth";
import { idSchema } from "@concord/contracts";
import { workspaceSchedules, type createDatabase } from "@concord/database";
import { decideWorkspaceAction } from "@concord/policy";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ExtensionHttpError } from "./extension-http-error.js";
import { scheduleDisclosures } from "./schedule-disclosures.js";
import type { ScheduleRouteDependencies } from "./schedules.js";
import { workbenchRequestThread } from "./workbench-actions.js";
import {
  signingKey,
  signedSample,
  deliverWebhook,
  scheduleWebhookSettings,
  webhookPreview,
} from "./schedule-webhook.js";

type Access = NonNullable<Awaited<ReturnType<typeof loadWorkspaceAccess>>>;
interface Dependencies extends Pick<
  ScheduleRouteDependencies,
  "encryptionKey" | "canStartRun"
> {
  requireWorkspaceMember(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<
    | { workspaceId: string; user: { id: string }; access: Access }
    | null
    | undefined
  >;
  requireWritableWorkspace(access: Access): void;
}

const webhookParams = z.object({ workspaceId: idSchema, scheduleId: idSchema });

export function registerScheduleExternalRoutes(
  app: FastifyInstance,
  db: ReturnType<typeof createDatabase>["db"],
  {
    encryptionKey,
    canStartRun,
    requireWorkspaceMember,
    requireWritableWorkspace,
  }: Dependencies,
) {
  const disclosuresPath =
    "/api/workspaces/:workspaceId/schedules/:scheduleId/disclosures";
  async function ownedSchedule(request: FastifyRequest, reply: FastifyReply) {
    const ctx = await requireWorkspaceMember(request, reply);
    if (!ctx) return;
    const { workspaceId, access, user } = ctx;
    const id = idSchema.parse(
      (request.params as { scheduleId: string }).scheduleId,
    );
    const target = and(
      eq(workspaceSchedules.workspaceId, workspaceId),
      eq(workspaceSchedules.id, id),
    );
    const [schedule] = await db.select().from(workspaceSchedules).where(target);
    if (
      !schedule ||
      schedule.createdByUserId !== user.id ||
      decideWorkspaceAction(
        access.roles,
        access.capabilities,
        "schedules.manage",
        access.archived,
      ).outcome !== "allow" ||
      workbenchRequestThread(request)
    )
      throw new ExtensionHttpError(
        403,
        "owner_required",
        "Only the Schedule owner can manage external requests.",
      );
    requireWritableWorkspace(access);
    return { schedule, user };
  }

  const webhookPath =
    "/api/workspaces/:workspaceId/schedules/:scheduleId/webhook";
  async function webhookSettings(request: FastifyRequest, reply: FastifyReply) {
    const owner = await ownedSchedule(request, reply);
    if (!owner) return;
    reply.header("Cache-Control", "no-store");
    return scheduleWebhookSettings(
      db,
      owner.schedule,
      owner.user.id,
      request,
      encryptionKey,
    );
  }
  app.get(webhookPath, webhookSettings);
  app.post(webhookPath, webhookSettings);
  app.post(
    "/api/webhooks/schedules/:workspaceId/:scheduleId/deliver",
    { bodyLimit: 65536 },
    async (request) => {
      const { workspaceId, scheduleId } = webhookParams.parse(request.params);
      const delivery = await deliverWebhook(
        db,
        request,
        workspaceId,
        scheduleId,
        encryptionKey,
        canStartRun,
      );
      if (delivery === 401)
        throw new ExtensionHttpError(
          401,
          "invalid_delivery",
          "Check the signing key, timestamp and delivery ID.",
        );
      if (delivery === 409)
        throw new ExtensionHttpError(
          409,
          "delivery_conflict",
          "Delivery ID already used.",
        );
      if (delivery.outcome === "rejected")
        throw new ExtensionHttpError(
          400,
          "invalid_delivery",
          "Send a JSON object with up to 32 simple field names.",
        );
      return delivery;
    },
  );
  app.post(
    "/api/webhooks/schedules/:workspaceId/:scheduleId/preview",
    { bodyLimit: 65536 },
    async (request) => {
      const { workspaceId, scheduleId } = webhookParams.parse(request.params);
      const target = and(
        eq(workspaceSchedules.workspaceId, workspaceId),
        eq(workspaceSchedules.id, scheduleId),
      );
      const [schedule] = await db
        .select()
        .from(workspaceSchedules)
        .where(target);
      const denied = new ExtensionHttpError(
        401,
        "invalid_sample",
        "Check the signing key, timestamp and delivery ID.",
      );
      if (
        !schedule?.webhookSalt ||
        !schedule.createdByUserId ||
        !signedSample(
          request,
          signingKey(
            encryptionKey,
            schedule.workspaceId,
            schedule.id,
            schedule.webhookSalt,
          ),
          "preview",
        )
      )
        throw denied;
      const access = await loadWorkspaceAccess(
        db,
        schedule.createdByUserId,
        workspaceId,
      );
      if (
        !access ||
        access.archived ||
        decideWorkspaceAction(
          access.roles,
          access.capabilities,
          "schedules.manage",
          access.archived,
        ).outcome !== "allow"
      )
        throw denied;
      const preview = webhookPreview(request.body, schedule.webhookFields);
      if (!preview)
        throw new ExtensionHttpError(
          400,
          "invalid_sample",
          "Send a JSON object with up to 32 simple field names.",
        );
      const [updated] = await db
        .update(workspaceSchedules)
        .set({ webhookPreview: preview })
        .where(
          and(
            target,
            eq(workspaceSchedules.webhookVersion, schedule.webhookVersion),
            isNull(workspaceSchedules.webhookApproval),
          ),
        )
        .returning({ id: workspaceSchedules.id });
      if (!updated) throw denied;
      return { accepted: true };
    },
  );

  async function disclosureSettings(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    const owner = await ownedSchedule(request, reply);
    if (!owner) return;
    return scheduleDisclosures(db, owner.schedule, owner.user.id, request);
  }
  app.get(disclosuresPath, disclosureSettings);
  app.post(disclosuresPath, disclosureSettings);
}
