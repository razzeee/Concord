import { z } from "zod";

export const startGapScanSchema = z.strictObject({});
export const gapScanJobSchema = z.object({ scanId: z.uuid() });
export const gapScanSchema = z.object({
  id: z.uuid(),
  scope: z.literal("published"),
  revision: z.string(),
  status: z.enum(["queued", "completed", "failed"]),
  storyCount: z.number().int().nullable(),
  errorCode: z.string().nullable(),
});

export const gapSchema = z.object({
  id: z.uuid(),
  kind: z.literal("missing"),
  status: z.literal("open"),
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
