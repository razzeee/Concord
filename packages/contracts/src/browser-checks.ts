import { z } from "zod";
import { commitShaSchema } from "./delivery.js";

export const criterionPassageSchema = z.object({
  offset: z.number().int().nonnegative(),
  text: z.string().min(1),
});

export const browserCheckProposalSchema = z.strictObject({
  storyRevision: commitShaSchema,
  application: z.object({
    connectionId: z.uuid(),
    generation: z.number().int().positive(),
    revision: commitShaSchema,
  }),
  criterion: criterionPassageSchema,
  action: z.string().trim().min(1).max(1000),
  expected: z.string().trim().min(1).max(1000),
  width: z.number().int().min(240).max(2560),
  height: z.number().int().min(240).max(2560),
});

export type BrowserCheckProposal = z.infer<typeof browserCheckProposalSchema>;

export const draftPreviewAction = "Submit a named draft and reload.";
export const draftPreviewExpectation =
  "The submitted draft is listed after reload.";
export const browserPreviewConfigSchema =
  browserCheckProposalSchema.shape.application
    .extend({
      fixture: z.enum(["persistent", "transient", "missing"]),
      requireScreenshot: z.boolean().default(false),
    })
    .strict();
export type BrowserPreviewConfig = z.infer<typeof browserPreviewConfigSchema>;
export const draftPreviewRecordSchema = z.strictObject({
  id: z.uuid(),
  revision: commitShaSchema,
  viewport: z.strictObject({
    width: browserCheckProposalSchema.shape.width,
    height: browserCheckProposalSchema.shape.height,
  }),
  observation: z.string().trim().min(1).max(1000),
  outcome: z.enum(["Passed", "Failed", "Blocked"]),
  screenshot: z.string().nullable(),
});

export const browserCheckSchema = browserCheckProposalSchema.extend({
  id: z.uuid(),
  confirmedBy: z.uuid(),
  confirmedAt: z.string().datetime(),
  observation: z.string(),
  outcome: z.enum(["Pending", "Passed", "Failed", "Blocked"]),
  hasScreenshot: z.boolean(),
});

export const storyChecksSchema = z.object({
  storyRevision: commitShaSchema,
  criteria: z.array(criterionPassageSchema),
  application: browserCheckProposalSchema.shape.application.nullable(),
  previewDefaults: z
    .object({ action: z.string(), expected: z.string() })
    .nullable()
    .optional(),
  attempts: z.array(browserCheckSchema),
});

export type BrowserCheck = z.infer<typeof browserCheckSchema>;
