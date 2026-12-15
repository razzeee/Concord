import { z } from "zod";

const ids = z.array(z.uuid()).max(500);
export const gapScanRequestSchema = z.strictObject({
  documentIds: ids.optional(),
  repositoryIds: ids.optional(),
  designIds: ids.optional(),
  focus: z.string().trim().max(500).optional(),
  includeIdeas: z.boolean().optional(),
});
export const startGapScanSchema = gapScanRequestSchema.extend({
  previewId: z.string().length(64).optional(),
});
export const gapScanSelectionSchema = z.object({
  previewId: z.string(),
  documentIds: z.array(z.uuid()),
  documentCount: z.number().int(),
  focus: z.string(),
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
export const gapScanSchema = z.object({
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
  relatedEvidence: citationSchema.optional(),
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

const gapActivitySchema = z.object({
  kind: z.enum(["found", "draft_created"]),
  actor: z.string(),
  at: z.string(),
});
export type GapActivity = z.infer<typeof gapActivitySchema>;

export const gapSchema = gapAssessmentSchema.extend({
  id: z.uuid(),
  documentType: z.string(),
  feature: z.object({ id: z.string(), title: z.string() }).nullable(),
  assignee: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  activity: z.array(gapActivitySchema),
  status: z.enum(["open", "in_progress"]),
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
