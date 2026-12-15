import { z } from "zod";

const ids = z.array(z.uuid()).max(500);
export const gapScanRequestSchema = z.strictObject({
  documentIds: ids.optional(),
  repositoryIds: ids.optional(),
  designIds: ids.optional(),
  focus: z.string().trim().max(500).optional(),
});
export const startGapScanSchema = gapScanRequestSchema.extend({
  previewId: z.string().length(64).optional(),
});
export const gapScanSelectionSchema = z.object({
  previewId: z.string(),
  documentIds: z.array(z.uuid()),
  documentCount: z.number().int(),
  focus: z.string(),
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
export const gapScanSchema = z.object({
  id: z.uuid(),
  scope: z.literal("published"),
  selection: gapScanSelectionSchema.nullable(),
  revision: z.string(),
  status: z.enum(["queued", "completed", "failed"]),
  storyCount: z.number().int().nullable(),
  errorCode: z.string().nullable(),
});

export const gapSchema = z.object({
  id: z.uuid(),
  kind: z.literal("missing"),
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
  evidence: z.object({
    stableId: z.string(),
    title: z.string(),
    path: z.string(),
    quote: z.string(),
    revision: z.string(),
  }),
});

export const gapCollectionSchema = z.object({
  items: z.array(gapSchema),
  openCount: z.number().int(),
});
