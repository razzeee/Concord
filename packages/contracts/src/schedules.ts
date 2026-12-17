import { TZDate, tzOffset } from "@date-fns/tz";
import { z } from "zod";
import { workbenchProfileRestrictionSchema } from "./delivery.js";

export function formatScheduleMinute(date: Date, timezone?: string) {
  const local = timezone ? new TZDate(date.getTime(), timezone) : date;
  return Number.isNaN(local.getTime()) ? "" : local.toISOString().slice(0, 16);
}

export function scheduleInstant(
  localDateTime: string,
  timezone: string,
): Date | null {
  const local = new Date(`${localDateTime}Z`);
  if (!localDateTime || formatScheduleMinute(local) !== localDateTime)
    return null;
  const localMs = local.getTime();
  const day = 86_400_000;
  for (const probe of [localMs - day, localMs + day]) {
    const offset = tzOffset(timezone, new Date(probe));
    const candidate = new Date(localMs - offset * 60_000);
    if (tzOffset(timezone, candidate) === offset) return candidate;
  }
  return null;
}

export const scheduleWebhookPreviewSchema = z.object({
  receivedAt: z.iso.datetime(),
  sample: z.string(),
  input: z.string(),
});
export type ScheduleWebhookPreview = z.infer<
  typeof scheduleWebhookPreviewSchema
>;
export const webhookOutcomeSchema = z.enum(["accepted", "skipped", "rejected"]);
export const webhookDeliverySchema = z.object({
  outcome: webhookOutcomeSchema,
  runId: z.uuid().nullable(),
});
export const webhookReceiptSchema = webhookDeliverySchema.extend({
  deliveryId: z.string().nullable(),
  receivedAt: z.iso.datetime(),
  reason: z.string().nullable(),
});
export type ScheduleWebhookReceipt = z.infer<typeof webhookReceiptSchema>;
export const scheduleWebhookSettingsSchema = z.object({
  configured: z.boolean(),
  version: z.int(),
  fields: z.array(z.string()),
  preview: scheduleWebhookPreviewSchema.nullable(),
  active: z.boolean(),
  receipts: z.array(webhookReceiptSchema),
  disabledTools: z.array(z.string()),
  approval: z.string().nullable(),
});
export const scheduleWebhookChangeSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.enum(["rotate", "revoke", "pause"]),
    version: z.int(),
  }),
  z.strictObject({
    action: z.literal("activate"),
    version: z.int(),
    approval: z.string(),
  }),
  z.strictObject({
    action: z.literal("select"),
    version: z.int(),
    fields: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/)).max(8),
  }),
]);

export type ScheduleWebhookChange = z.infer<typeof scheduleWebhookChangeSchema>;
export const scheduleTriggerKindSchema = z.enum([
  "recurring",
  "once",
  "webhook",
]);
export type ScheduleTriggerKind = z.infer<typeof scheduleTriggerKindSchema>;

export const scheduleStatusSchema = z.enum(["active", "paused", "completed"]);
export type ScheduleStatus = z.infer<typeof scheduleStatusSchema>;

export const scheduleRunStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_for_attention",
  "completed",
  "failed",
  "cancelled",
  "skipped",
  "missed",
]);
export type ScheduleRunStatus = z.infer<typeof scheduleRunStatusSchema>;
export type ScheduleRunOutcome = Extract<
  ScheduleRunStatus,
  "completed" | "failed" | "cancelled"
>;

export const ACTIVE_SCHEDULE_RUN_STATUSES: readonly ScheduleRunStatus[] = [
  "queued",
  "running",
  "waiting_for_attention",
];

export const scheduleRunTriggerSourceSchema = z.enum([
  "scheduled",
  "manual",
  "webhook",
]);
export type ScheduleRunTriggerSource = z.infer<
  typeof scheduleRunTriggerSourceSchema
>;

export const scheduleAttentionKindSchema = z.enum([
  "question",
  "approval",
  "failed",
  "missed",
  "auto_paused",
]);
export type ScheduleAttentionKind = z.infer<typeof scheduleAttentionKindSchema>;

export const createScheduleInputSchema = z
  .object({
    runnerId: z.uuid().optional(),
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(32_000),
    triggerKind: scheduleTriggerKindSchema,
    cronExpression: z.string().trim().min(1).max(100).nullable().optional(),
    runAt: z.string().datetime().nullable().optional(),
    timezone: z.string().trim().min(1).max(100),
    agentProfileId: z.string().uuid(),
    modelOverride: z.string().trim().min(1).max(200).nullable().optional(),
    baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .strict();
export type CreateScheduleInput = z.infer<typeof createScheduleInputSchema>;

export const updateScheduleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    prompt: z.string().trim().min(1).max(32_000).optional(),
    triggerKind: scheduleTriggerKindSchema.optional(),
    cronExpression: z.string().trim().min(1).max(100).nullable().optional(),
    runAt: z.string().datetime().nullable().optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
    agentProfileId: z.string().uuid().optional(),
    modelOverride: z.string().trim().min(1).max(200).nullable().optional(),
    baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
    expectedUpdatedAt: z.string().datetime().optional(),
  })
  .strict();
export type UpdateScheduleInput = z.infer<typeof updateScheduleInputSchema>;

export const previewScheduleTimingInputSchema = z
  .object({
    agentProfileId: z.uuid().optional(),
    triggerKind: scheduleTriggerKindSchema,
    cronExpression: z.string().trim().max(100).nullable().optional(),
    runAt: z.string().datetime().nullable().optional(),
    timezone: z.string().trim().min(1).max(100),
  })
  .strict();
export type PreviewScheduleTimingInput = z.infer<
  typeof previewScheduleTimingInputSchema
>;

export const previewScheduleTimingResponseSchema = z
  .object({
    agentProfile: z.object({ id: z.uuid(), name: z.string() }).optional(),
    repository: z.string().nullable().optional(),
    timezone: z.string().optional(),
    localRuns: z.array(z.string()).optional(),
    valid: z.boolean(),
    cadenceSummary: z.string().nullable(),
    nextRuns: z.array(z.string()),
    error: z.string().nullable(),
  })
  .strict();
export type PreviewScheduleTimingResponse = z.infer<
  typeof previewScheduleTimingResponseSchema
>;

export const scheduleRunSummarySchema = z
  .object({
    id: z.string().uuid(),
    scheduleId: z.string().uuid(),
    threadId: z.string().uuid().nullable(),
    threadNumber: z.number().int().positive().nullable().optional(),
    profileRestriction: workbenchProfileRestrictionSchema.optional(),
    triggerSource: scheduleRunTriggerSourceSchema,
    triggeredByUserId: z.string().uuid().nullable(),
    triggeredByName: z.string().nullable(),
    scheduledFor: z.string(),
    status: scheduleRunStatusSchema,
    statusReason: z.string().nullable(),
    worktreeCleaned: z.boolean(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    createdAt: z.string(),
    branch: z.string().nullable(),
    changedFilesCount: z.number().int().nonnegative().nullable(),
    pullRequestNumber: z.number().int().nullable(),
    pullRequestUrl: z.string().nullable(),
    pendingQuestionCount: z.number().int().nonnegative(),
    pendingApprovalCount: z.number().int().nonnegative(),
  })
  .strict();
export type ScheduleRunSummary = z.infer<typeof scheduleRunSummarySchema>;

export const scheduleSummarySchema = z
  .object({
    id: z.string().uuid(),
    workspaceId: z.string().uuid(),
    name: z.string(),
    prompt: z.string(),
    triggerKind: scheduleTriggerKindSchema,
    cronExpression: z.string().nullable(),
    runAt: z.string().nullable(),
    timezone: z.string(),
    cadenceSummary: z.string(),
    agentProfileId: z.string().uuid().nullable(),
    agentProfileName: z.string().nullable(),
    agentProfileEnabled: z.boolean(),
    agentProfileModel: z.string().nullable(),
    modelOverride: z.string().nullable(),
    baseBranch: z.string().nullable(),
    status: scheduleStatusSchema,
    pauseReason: z.string().nullable(),
    consecutiveFailures: z.number().int().nonnegative(),
    nextRunAt: z.string().nullable(),
    lastRunAt: z.string().nullable(),
    needsAttention: z.boolean(),
    attentionKind: scheduleAttentionKindSchema.nullable(),
    attentionThreadId: z.string().uuid().nullable(),
    attentionThreadNumber: z.number().int().positive().nullable().optional(),
    attentionProfileRestriction: workbenchProfileRestrictionSchema.optional(),
    latestRun: scheduleRunSummarySchema.nullable(),
    createdByUserId: z.string().uuid().nullable(),
    updatedByUserId: z.string().uuid().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();
export type ScheduleSummary = z.infer<typeof scheduleSummarySchema>;

export const scheduleListResponseSchema = z
  .object({
    schedules: z.array(scheduleSummarySchema),
    attentionCount: z.number().int().nonnegative(),
    hasPrimaryApplicationRepository: z.boolean(),
    primaryDefaultBranch: z.string().nullable(),
  })
  .strict();
export type ScheduleListResponse = z.infer<typeof scheduleListResponseSchema>;

export const scheduleDetailQuerySchema = z.object({
  runId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const scheduleDetailResponseSchema = z
  .object({
    schedule: scheduleSummarySchema,
    nextRuns: z.array(z.string()),
    runs: z.array(scheduleRunSummarySchema),
    totalRuns: z.number().int().nonnegative(),
    hasMore: z.boolean(),
  })
  .strict();
export type ScheduleDetailResponse = z.infer<
  typeof scheduleDetailResponseSchema
>;

export const triggerScheduleRunResponseSchema = z
  .object({
    run: scheduleRunSummarySchema,
    threadId: z.string().uuid().nullable(),
  })
  .strict();
export type TriggerScheduleRunResponse = z.infer<
  typeof triggerScheduleRunResponseSchema
>;
