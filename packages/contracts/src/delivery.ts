import { z } from "zod";
import { sharedDisplayNameSchema } from "./shared-identity.js";

export const workbenchProfileRestrictionSchema = z.enum([
  "private",
  "disabled",
]);

export const workbenchThreadStatusSchema = z.enum([
  "active",
  "merged",
  "settled",
]);
export type WorkbenchThreadStatus = z.infer<typeof workbenchThreadStatusSchema>;

export const connectedRepositoryKindSchema = z.enum([
  "context",
  "primary_application",
  "application",
]);

export const gitForgeProviderSchema = z.enum(["forgejo", "gitlab", "github"]);
export const commitShaSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const workbenchStorySelectionSchema = z.object({
  storyArtifactId: z.string().optional(),
  storyPath: z.string().optional(),
  storyRevision: commitShaSchema.optional(),
});
export const commitStatusSchema = z.enum([
  "success",
  "failure",
  "error",
  "pending",
  "warning",
  "unknown",
  "none",
  "unavailable",
]);
export type CommitStatus = z.infer<typeof commitStatusSchema>;

export const mergeReceiptSchema = z.object({
  receiptId: z.number().int().positive().optional(),
  connectionId: z.string().uuid().optional(),
  sourceGeneration: z.number().int().positive().optional(),
  repositoryFullName: z.string().optional(),
  pullRequestUrl: z.string().optional(),
  reviewedHead: commitShaSchema.optional(),
  merged: z.boolean(),
  pullRequestNumber: z.number(),
  mergeCommitSha: z.string().nullable(),
  contextUpdated: z.boolean(),
  updatedStoryPath: z.string().nullable(),
  linkedStoryPath: z.string().nullable(),
  linkedStoryId: z.string().optional(),
  storyOutcome: z.enum([
    "updated",
    "requires_review",
    "story_changed",
    "write_failed",
    "already_recorded",
    "unchanged",
    "not_linked",
  ]),
  storyUpdateRequiresReview: z.boolean().optional(),
});
export type MergeReceipt = z.infer<typeof mergeReceiptSchema>;

export const draftMergeReceiptSchema = mergeReceiptSchema.required({
  receiptId: true,
  connectionId: true,
  sourceGeneration: true,
  repositoryFullName: true,
  pullRequestUrl: true,
  reviewedHead: true,
});

export function followUpStoryPath(receipt: MergeReceipt) {
  return receipt.merged &&
    receipt.linkedStoryPath?.startsWith("context/product/") &&
    ["requires_review", "story_changed", "write_failed", "unchanged"].includes(
      receipt.storyOutcome,
    )
    ? receipt.linkedStoryPath
    : null;
}

export const reviewReadinessSchema = z.enum(["ready", "draft", "unknown"]);
export type ReviewReadiness = z.infer<typeof reviewReadinessSchema>;

export const deliveryPullRequestsSchema = z.object({
  repositoryKind: connectedRepositoryKindSchema.optional(),
  connectionId: z.string().uuid().optional(),
  sourceGeneration: z.number().int().positive().optional(),
  repositoryFullName: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  provider: gitForgeProviderSchema.nullable().optional(),
  pullRequests: z.array(
    z.object({
      number: z.number(),
      title: z.string(),
      body: z.string(),
      state: z.string(),
      readiness: reviewReadinessSchema.optional(),
      headRef: z.string(),
      headSha: z.string().nullable(),
      baseRef: z.string(),
      url: z.string(),
      createdAt: z.string(),
      updatedAt: z.string(),
      mergeSha: commitShaSchema.nullable().optional(),
      mergeReceipt: mergeReceiptSchema.optional(),
      unverifiedMergeReceipt: z.boolean().optional(),
      commitStatus: commitStatusSchema.optional(),
      workbenchThreadId: z.string().nullable().optional(),
      workbenchThreadNumber: z.number().int().positive().nullable().optional(),
      workbenchThreadActive: z.boolean().optional(),
      storyPath: z.string().nullable().optional(),
      storyRevision: commitShaSchema.nullable().optional(),
      storyMatchesCurrent: z.boolean().optional(),
    }),
  ),
  delivery: z.object({ unavailable: z.boolean() }).optional(),
});
export type DeliveryPullRequests = z.infer<typeof deliveryPullRequestsSchema>;

export const workbenchPermissionModeSchema = z.enum([
  "supervised",
  "full_access",
]);
export type WorkbenchPermissionMode = z.infer<
  typeof workbenchPermissionModeSchema
>;

export const workbenchThreadViewerSchema = z.object({
  id: z.string(),
  name: sharedDisplayNameSchema,
  connectedAt: z.string(),
});
export type WorkbenchThreadViewer = z.infer<typeof workbenchThreadViewerSchema>;

export const workbenchThreadPresenceEventSchema = z.object({
  threadId: z.string(),
  viewers: z.array(workbenchThreadViewerSchema),
});

export const workbenchThreadStreamErrorSchema = z.object({
  message: z.string(),
  recoverable: z.boolean(),
});
export type WorkbenchThreadStreamError = z.infer<
  typeof workbenchThreadStreamErrorSchema
>;
export type WorkbenchThreadPresenceEvent = z.infer<
  typeof workbenchThreadPresenceEventSchema
>;

export const patchWorkbenchThreadSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Thread title cannot be empty")
      .max(120)
      .optional(),
    status: workbenchThreadStatusSchema.exclude(["merged"]).optional(),
    permissionMode: workbenchPermissionModeSchema.optional(),
    agentProfileId: z.string().uuid().optional(),
    expectedAgentProfileId: z.string().uuid().optional(),
  })
  .refine((value) => !value.expectedAgentProfileId || !!value.agentProfileId, {
    message: "Choose an agent profile to switch to.",
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.status !== undefined ||
      value.permissionMode !== undefined ||
      value.agentProfileId !== undefined,
    {
      message:
        "Provide a title, status, permission mode, or agent profile to update",
    },
  );
export type PatchWorkbenchThread = z.infer<typeof patchWorkbenchThreadSchema>;
