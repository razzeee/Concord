import { recordAudit } from "@concord/audit";
import { ExtensionHttpError } from "./extension-http-error.js";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { loadWorkspaceAccess } from "@concord/auth";
import { decideWorkspaceAction } from "@concord/policy";
import {
  ACTIVE_SCHEDULE_RUN_STATUSES,
  scheduleWebhookChangeSchema,
  type ScheduleWebhookReceipt,
} from "@concord/contracts";
import {
  type createDatabase,
  repositoryConnections,
  users,
  webhookReceipts,
  workspaceAgentProfiles,
  workspaceAvailable,
  workspaceScheduleRuns,
  workspaceSchedules,
} from "@concord/database";
import type { ScheduleRouteDependencies } from "./schedules.js";
import { isUtf8 } from "node:buffer";
import type { FastifyRequest } from "fastify";
import { redactWorkbenchCredentials } from "./workbench-text.js";

type Db = ReturnType<typeof createDatabase>["db"];
type Schedule = typeof workspaceSchedules.$inferSelect;

async function webhookPolicy(db: Pick<Db, "select">, schedule: Schedule) {
  const [profile] = schedule.agentProfileId
    ? await db
        .select({
          disabledTools: workspaceAgentProfiles.disabledTools,
          version: workspaceAgentProfiles.toolVersion,
          capabilities: workspaceAgentProfiles.allowedCapabilities,
          model: workspaceAgentProfiles.model,
        })
        .from(workspaceAgentProfiles)
        .where(
          and(
            eq(workspaceAgentProfiles.workspaceId, schedule.workspaceId),
            eq(workspaceAgentProfiles.id, schedule.agentProfileId),
            eq(workspaceAgentProfiles.scope, "workspace_bot"),
            eq(workspaceAgentProfiles.enabled, true),
          ),
        )
    : [];
  const [repo] = await db
    .select({
      id: repositoryConnections.id,
      generation: repositoryConnections.sourceGeneration,
    })
    .from(repositoryConnections)
    .where(
      and(
        eq(repositoryConnections.workspaceId, schedule.workspaceId),
        eq(repositoryConnections.kind, "primary_application"),
        isNull(repositoryConnections.deletedAt),
      ),
    );
  const approval =
    profile && repo && schedule.webhookSalt && schedule.webhookPreview
      ? createHash("sha256")
          .update(
            JSON.stringify([
              schedule.id,
              schedule.webhookFields,
              schedule.webhookPreview,
              schedule.prompt,
              schedule.agentProfileId,
              schedule.modelOverride,
              schedule.baseBranch,
              schedule.toolAuthorities,
              schedule.disclosureVersion,
              profile,
              repo,
            ]),
          )
          .digest("hex")
      : null;
  return { approval, disabledTools: profile?.disabledTools ?? [] };
}

async function readWebhookSettings(db: Db, schedule: Schedule) {
  const policy = await webhookPolicy(db, schedule);
  const recent = await db
    .select()
    .from(webhookReceipts)
    .where(eq(webhookReceipts.scheduleId, schedule.id))
    .orderBy(desc(webhookReceipts.receivedAt))
    .limit(20);
  const receipts: ScheduleWebhookReceipt[] = recent.map(
    ({ deliveryId, runId, outcome, reason, receivedAt }) => ({
      deliveryId,
      runId,
      outcome,
      reason,
      receivedAt: receivedAt.toISOString(),
    }),
  );
  if (schedule.webhookRejectedAt)
    receipts.push({
      deliveryId: null,
      runId: null,
      outcome: "rejected",
      reason: "Invalid signature or timestamp",
      receivedAt: schedule.webhookRejectedAt.toISOString(),
    });
  return {
    ...policy,
    active: !!policy.approval && policy.approval === schedule.webhookApproval,
    receipts: receipts.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)),
    configured: !!schedule.webhookSalt,
    version: schedule.webhookVersion,
    fields: schedule.webhookFields,
    preview: schedule.webhookPreview,
  };
}

export async function webhookBlock(
  db: Pick<Db, "select" | "execute">,
  schedule: Schedule,
  runId?: string,
) {
  if (schedule.status !== "active" || !schedule.webhookApproval)
    return "Delivery paused";
  if ((await webhookPolicy(db, schedule)).approval !== schedule.webhookApproval)
    return "Schedule settings changed";
  const owner = schedule.createdByUserId;
  if (!owner) return "Owner unavailable";
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, owner), isNull(users.deactivatedAt)));
  const access = await loadWorkspaceAccess(db, owner, schedule.workspaceId);
  if (
    !user ||
    !access ||
    decideWorkspaceAction(
      access.roles,
      access.capabilities,
      "schedules.manage",
      access.archived,
    ).outcome !== "allow"
  )
    return "Owner access unavailable";
  const [active] = await db
    .select({ id: workspaceScheduleRuns.id })
    .from(workspaceScheduleRuns)
    .where(
      and(
        eq(workspaceScheduleRuns.scheduleId, schedule.id),
        inArray(workspaceScheduleRuns.status, ACTIVE_SCHEDULE_RUN_STATUSES),
        runId ? ne(workspaceScheduleRuns.id, runId) : undefined,
      ),
    )
    .limit(1);
  return active ? "Another Run is active" : null;
}

export async function deliverWebhook(
  db: Db,
  request: FastifyRequest,
  workspaceId: string,
  scheduleId: string,
  encryptionKey: string,
  canStartRun: ScheduleRouteDependencies["canStartRun"],
) {
  return db.transaction(async (tx) => {
    const target = and(
      workspaceAvailable(workspaceSchedules.workspaceId),
      eq(workspaceSchedules.workspaceId, workspaceId),
      eq(workspaceSchedules.id, scheduleId),
    );
    const [schedule] = await tx
      .select()
      .from(workspaceSchedules)
      .where(target)
      .for("update");
    if (!schedule?.webhookSalt) return 401;
    const key = signingKey(
      encryptionKey,
      workspaceId,
      scheduleId,
      schedule.webhookSalt,
    );
    if (!signedSample(request, key, "deliver")) {
      await tx
        .update(workspaceSchedules)
        .set({ webhookRejectedAt: new Date() })
        .where(target);
      return 401;
    }
    const deliveryId = String(request.headers["x-concord-delivery"]);
    const digest = createHash("sha256").update(request.rawBody!).digest("hex");
    const [prior] = await tx
      .select()
      .from(webhookReceipts)
      .where(
        and(
          eq(webhookReceipts.scheduleId, scheduleId),
          eq(webhookReceipts.deliveryId, deliveryId),
        ),
      );
    if (prior)
      return prior.digest === digest
        ? { outcome: prior.outcome, runId: prior.runId }
        : 409;
    const preview = webhookPreview(request.body, schedule.webhookFields);
    let reason = preview
      ? await webhookBlock(tx, schedule)
      : "Invalid event fields";
    for (const source of schedule.toolAuthorities) {
      if (!reason && !(await canStartRun(workspaceId, source)))
        reason = "Tool access unavailable";
    }
    const outcome = !preview ? "rejected" : reason ? "skipped" : "accepted";
    let runId = null;
    if (preview && !reason) {
      const [run] = await tx
        .insert(workspaceScheduleRuns)
        .values({
          workspaceId,
          scheduleId,
          triggerSource: "webhook",
          triggeredByUserId: schedule.createdByUserId,
          scheduledFor: new Date(),
          status: "queued",
          webhookInput: preview.input,
          webhookVersion: schedule.webhookVersion,
        })
        .returning({ id: workspaceScheduleRuns.id });
      runId = run!.id;
    }
    await tx
      .insert(webhookReceipts)
      .values({ scheduleId, deliveryId, digest, reason, outcome, runId });
    return { outcome, runId };
  });
}

export function signingKey(
  encryptionKey: string,
  workspaceId: string,
  id: string,
  salt: string,
) {
  return createHmac("sha256", encryptionKey)
    .update(`schedule-webhook:${workspaceId}:${id}:${salt}`)
    .digest("hex");
}

export function signedSample(
  request: FastifyRequest,
  key: string,
  purpose: "deliver" | "preview",
) {
  const timestamp = request.headers["x-concord-timestamp"];
  const delivery = request.headers["x-concord-delivery"];
  const signature = request.headers["x-concord-signature"];
  if (
    !request.rawBody ||
    !isUtf8(request.rawBody) ||
    typeof timestamp !== "string" ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
    typeof delivery !== "string" ||
    !/^[\w-]{1,128}$/.test(delivery) ||
    typeof signature !== "string" ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return false;
  const expected = createHmac("sha256", key)
    .update(`${purpose}.${timestamp}.${delivery}.`)
    .update(request.rawBody)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

const excluded =
  /password|passwd|passphrase|pwd|secret|token|key|cookie|auth|session|credential|prompt|profile|repo|tool|model|branch|instruction|capabilit|restriction|constructor|prototype/i;
export function webhookPreview(body: unknown, fields: string[]) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const entries = Object.entries(body);
  if (
    entries.length > 32 ||
    entries.some(([name]) => !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name))
  )
    return;
  const input: Record<string, string | number | boolean> = {};
  const sample = Object.fromEntries(
    entries.map(([name, value]) => {
      if (fields.includes(name) && !excluded.test(name)) {
        if (typeof value === "string")
          input[name] = redactWorkbenchCredentials(value, "log").slice(0, 256);
        if (
          typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value))
        )
          input[name] = value;
      }
      return [name, Object.hasOwn(input, name) ? input[name] : "[REDACTED]"];
    }),
  );
  return {
    receivedAt: new Date().toISOString(),
    sample: JSON.stringify(sample, null, 2),
    input: JSON.stringify(input, null, 2),
  };
}

export async function scheduleWebhookSettings(
  db: Db,
  schedule: typeof workspaceSchedules.$inferSelect,
  actorId: string,
  request: FastifyRequest,
  encryptionKey: string,
) {
  const { id, workspaceId } = schedule;
  const target = and(
    eq(workspaceSchedules.workspaceId, workspaceId),
    eq(workspaceSchedules.id, id),
  );

  if (request.method === "GET") return readWebhookSettings(db, schedule);
  const input = scheduleWebhookChangeSchema.parse(request.body);
  const stale = new ExtensionHttpError(
    409,
    "webhook_changed",
    "Review the current webhook settings.",
  );
  if (input.version !== schedule.webhookVersion) throw stale;
  const version = input.version + 1;
  const salt =
    input.action === "rotate"
      ? randomBytes(32).toString("hex")
      : input.action === "revoke"
        ? null
        : schedule.webhookSalt;
  const fields =
    input.action === "select"
      ? [...new Set(input.fields)]
      : input.action === "revoke"
        ? []
        : schedule.webhookFields;
  const saved = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(workspaceSchedules)
      .where(target)
      .for("update");
    if (!current || current.webhookVersion !== input.version) throw stale;
    if (
      input.action === "activate" &&
      (current.status !== "active" ||
        input.approval !== (await webhookPolicy(tx, current)).approval)
    )
      throw stale;
    const [updated] = await tx
      .update(workspaceSchedules)
      .set({
        webhookSalt: salt,
        webhookVersion: version,
        webhookFields: fields,
        webhookApproval: input.action === "activate" ? input.approval : null,
        webhookPreview:
          input.action === "activate" || input.action === "pause"
            ? current.webhookPreview
            : null,
      })
      .where(and(target, eq(workspaceSchedules.webhookVersion, input.version)))
      .returning();
    if (!updated) throw stale;
    await recordAudit(tx, {
      workspaceId,
      actorId,
      action: `schedule.webhook_${input.action}`,
      targetType: "schedule",
      targetId: id,
      requestId: request.id,
      outcome: "succeeded",
      metadata: { version },
    });
    return updated;
  });
  return {
    ...(await readWebhookSettings(db, saved)),
    ...(salt && input.action === "rotate"
      ? {
          signingKey: signingKey(
            encryptionKey,
            schedule.workspaceId,
            schedule.id,
            salt,
          ),
        }
      : {}),
  };
}
