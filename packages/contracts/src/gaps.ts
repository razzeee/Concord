import { z } from "zod";
import { penpotObjectSchema } from "./penpot.js";

const ids = z.array(z.uuid()).max(500);
export const gapScanRequestSchema = z.strictObject({
  fullScan: z.boolean().optional(),
  documentIds: ids.optional(),
  repositoryIds: ids.optional(),
  designIds: ids.optional(),
  focus: z.string().trim().max(500).optional(),
  includeDelivery: z.boolean().optional(),
  includeIdeas: z.boolean().optional(),
});
export const startGapScanSchema = gapScanRequestSchema.extend({
  previewId: z.string().length(64).optional(),
});
export const gapScanSelectionSchema = z.object({
  fullScan: z.boolean().optional(),
  previewId: z.string(),
  documentIds: z.array(z.uuid()),
  documentCount: z.number().int(),
  focus: z.string(),
  includeDelivery: z.boolean().optional(),
  includeIdeas: z.boolean().optional(),
  repositories: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      revision: z.string(),
      generation: z.number().int(),
    }),
  ),
  designs: z.array(
    z.object({ id: z.uuid(), name: z.string(), snapshotId: z.uuid() }),
  ),
});
export type GapScanSelection = z.infer<typeof gapScanSelectionSchema>;
export const gapScanJobSchema = z.object({ scanId: z.uuid() });
const ideaSchema = z.strictObject({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(1500),
});
export const productIdeaResponseSchema = z.strictObject({
  ideas: z
    .array(
      ideaSchema.extend({
        sourceId: z.uuid(),
        quote: z.string().trim().min(1).max(500),
      }),
    )
    .max(4),
});
const productIdeaSchema = ideaSchema.extend({ sourceTitle: z.string() });
export type ProductIdea = z.infer<typeof productIdeaSchema>;
const comparisonSchema = z.object({
  baselineId: z.uuid().nullable(),
  checked: z.number().int().nonnegative(),
});
export type GapComparison = z.infer<typeof comparisonSchema>;
export const gapScanSchema = z.object({
  comparison: comparisonSchema.nullish(),
  id: z.uuid(),
  scope: z.literal("published"),
  selection: gapScanSelectionSchema.nullable(),
  ideas: z.array(productIdeaSchema),
  ideasUnavailable: z.boolean().optional(),
  revision: z.string(),
  status: z.enum([
    "queued",
    "running",
    "completed",
    "partial",
    "failed",
    "cancelled",
  ]),
  storyCount: z.number().int().nullable(),
  errorCode: z.string().nullable(),
});
export const gapScanHistorySchema = gapScanSchema
  .omit({ selection: true, ideas: true, ideasUnavailable: true })
  .extend({
    includeIdeas: z.boolean(),
    retryId: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable(),
  })
  .array();

const citationSchema = z.object({
  stableId: z.string(),
  title: z.string(),
  path: z.string(),
  quote: z.string(),
  revision: z.string(),
});

export const gapAssessmentSchema = z.object({
  kind: z.enum(["missing", "unlinked", "incomplete", "inconsistent"]),
  relatedEvidence: citationSchema
    .extend({
      code: z
        .object({
          generation: z.number().int().positive(),
          line: z.number().int().positive(),
        })
        .optional(),
    })
    .optional(),
  designEvidence: z
    .object({
      match: z.literal("suggested"),
      sourceId: z.uuid(),
      snapshotId: z.uuid(),
      revision: z.string(),
      object: penpotObjectSchema,
    })
    .optional(),
  deliveryEvidence: z
    .array(
      z.object({
        receiptId: z.number().int(),
        repositoryId: z.uuid(),
        generation: z.number().int(),
        repository: z.string(),
        pullRequestNumber: z.number().int(),
        revision: z.string(),
        mergedRevision: z.boolean(),
      }),
    )
    .optional(),
  impact: z.enum(["High", "Medium", "Low"]),
  impactReason: z.string(),
  uncertainty: z.string(),
  actions: z.array(z.string()),
});
export type GapAssessment = z.infer<typeof gapAssessmentSchema>;

export const missingStoryAssessment: GapAssessment = {
  kind: "missing",
  impact: "Medium",
  impactReason: "Delivery planning may overlook the required outcome.",
  uncertainty: "A story may describe the outcome in other words.",
  actions: ["Draft a story", "Link an existing story"],
};

const explanation = z.string().trim().min(1).max(2000);
export const reportGapSchema = z
  .strictObject({
    artifactId: z.uuid(),
    quote: explanation,
    reason: explanation,
    kind: gapAssessmentSchema.shape.kind,
    impact: gapAssessmentSchema.shape.impact,
    impactReason: explanation,
  })
  .or(
    z.strictObject({
      path: z.string().min(1).max(1024),
      revision: z.string().min(1).max(64),
    }),
  );
export const gapReceiptSchema = z.object({ id: z.uuid() });
export const gapMemberSchema = z.object({ id: z.uuid(), name: z.string() });
export const gapMembersSchema = z.array(gapMemberSchema);
const decisions = [
  z.strictObject({ type: z.literal("comment"), text: explanation }),
  z.strictObject({
    type: z.literal("impact"),
    impact: gapAssessmentSchema.shape.impact,
    reason: explanation,
  }),
  z.strictObject({
    type: z.literal("dismiss"),
    reason: explanation.optional(),
  }),
  z.strictObject({ type: z.literal("resolve") }),
  z.strictObject({ type: z.literal("reopen") }),
] as const;
export const gapActionSchema = z.strictObject({
  version: z.string().length(64),
  action: z.discriminatedUnion("type", [
    ...decisions,
    z.strictObject({ type: z.literal("assign"), userId: z.uuid().nullable() }),
  ]),
});
const gapActivitySchema = z.object({
  actor: gapMemberSchema.extend({ id: z.uuid().nullable() }),
  at: z.iso.datetime(),
  action: z.discriminatedUnion("type", [
    ...decisions,
    z.object({ type: z.literal("found") }),
    z.object({
      type: z.literal("draft_discarded"),
      draftNumber: z.number().int().positive(),
    }),
    z.object({
      type: z.literal("draft_created"),
      draftNumber: z.number().int().positive().optional(),
    }),
    z.object({ type: z.literal("evidence_changed"), reason: z.string() }),
    z.object({ type: z.literal("report") }),
    z.object({ type: z.literal("assign"), member: gapMemberSchema.nullable() }),
  ]),
});
export type GapActivity = z.infer<typeof gapActivitySchema>;

export const gapSchema = gapAssessmentSchema.extend({
  verification: z
    .object({ revision: z.string(), confirmed: z.boolean() })
    .optional(),
  missingId: z.string().optional(),
  id: z.uuid(),
  documentType: z.string(),
  feature: z.object({ id: z.string(), title: z.string() }).nullable(),
  activity: z.array(gapActivitySchema),
  version: z.string(),
  assignee: gapMemberSchema.nullable(),
  status: z.enum(["open", "in_progress", "resolved", "dismissed"]),
  proposal: z
    .object({
      kind: z.enum(["draft", "review"]),
      draftNumber: z.number().int().positive(),
      href: z.string(),
      revision: z.string(),
    })
    .optional(),
  scope: z.literal("published"),
  storyCount: z.number().int(),
  reason: z.string(),
  evidence: citationSchema,
});

export const gapCollectionSchema = z.object({
  items: z.array(gapSchema),
  openCount: z.number().int(),
});
