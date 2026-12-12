import { z } from "zod";
import { commitShaSchema } from "./delivery.js";

export const criterionPassageSchema = z.object({
  offset: z.number().int().nonnegative(),
  text: z.string().min(1),
});

const capturePrefix = "Capture the preview after these steps: ";
const maxActionLength = 1000;
export const previewStepsSchema = z
  .array(
    z.discriminatedUnion("action", [
      z.strictObject({
        action: z.literal("click"),
        text: z.string().trim().min(1).max(100),
      }),
      z.strictObject({
        action: z.literal("fill"),
        label: z.string().trim().min(1).max(100),
        value: z.string().max(120),
      }),
      z.strictObject({
        action: z.literal("select"),
        label: z.string().trim().min(1).max(100),
        value: z.string().max(120),
      }),
      z.strictObject({
        action: z.literal("wait"),
        text: z.string().trim().min(1).max(100),
      }),
      z.strictObject({ action: z.literal("reload") }),
      z.strictObject({
        action: z.literal("appearance"),
        scheme: z.enum(["light", "dark"]),
      }),
    ]),
  )
  .min(1)
  .max(10)
  .refine(
    (steps) =>
      capturePrefix.length + JSON.stringify(steps).length <= maxActionLength,
    "Shorten the preview steps to fit the confirmation.",
  );

export const browserCheckProposalSchema = z.strictObject({
  steps: previewStepsSchema.exactOptional(),
  storyRevision: commitShaSchema,
  application: z.object({
    connectionId: z.uuid(),
    fullName: z.string().exactOptional(),
    generation: z.number().int().positive(),
    revision: commitShaSchema,
  }),
  criterion: criterionPassageSchema,
  action: z.string().trim().min(1).max(maxActionLength),
  expected: z.string().trim().min(1).max(1000),
  width: z.number().int().min(240).max(2560),
  height: z.number().int().min(240).max(2560),
});

export type BrowserCheckProposal = z.infer<typeof browserCheckProposalSchema>;

export const browserCheckConfirmationSchema = browserCheckProposalSchema.extend(
  {
    confirmationId: z.uuid(),
    expectedActorId: z.uuid(),
  },
);
export type BrowserCheckConfirmation = z.infer<
  typeof browserCheckConfirmationSchema
>;
export const legacyBrowserCheckIdSchema = z.uuid({ version: "v5" });
export const ambiguousBrowserCheckMessage =
  "This older proposal cannot be matched to your check history. Review the history and use Retry check to start another attempt.";

export function matchesCheckApplication(
  application: BrowserCheckProposal["application"] | null,
  pin: BrowserCheckProposal["application"],
) {
  return (
    application !== null &&
    application.connectionId === pin.connectionId &&
    application.generation === pin.generation &&
    application.revision === pin.revision
  );
}

export function matchesCheckCriterion(
  revision: string,
  criteria: BrowserCheckProposal["criterion"][],
  proposal: BrowserCheckProposal,
) {
  return (
    revision === proposal.storyRevision &&
    criteria.some(
      (item) =>
        item.offset === proposal.criterion.offset &&
        item.text === proposal.criterion.text,
    )
  );
}

export function matchesCheckProposal(
  recorded: BrowserCheckProposal,
  submitted: BrowserCheckProposal,
) {
  return (
    matchesCheckApplication(recorded.application, submitted.application) &&
    matchesCheckCriterion(
      recorded.storyRevision,
      [recorded.criterion],
      submitted,
    ) &&
    recorded.action === submitted.action &&
    (recorded.steps && submitted.steps
      ? previewStepsAction(recorded.steps) ===
        previewStepsAction(submitted.steps)
      : recorded.steps === submitted.steps) &&
    recorded.expected === submitted.expected &&
    recorded.width === submitted.width &&
    recorded.height === submitted.height
  );
}

export const draftPreviewAction = "Submit a named draft and reload.";
export const draftPreviewExpectation =
  "The submitted draft is listed after reload.";
export const previewScreenshotAction =
  "Open the disposable preview and capture the viewport.";
export const previewScreenshotExpectation =
  "The preview viewport is captured as a PNG.";

export function previewStepsAction(steps: z.infer<typeof previewStepsSchema>) {
  return capturePrefix + JSON.stringify(previewStepsSchema.parse(steps));
}

export function isPreviewScreenshot(
  proposal: Pick<BrowserCheckProposal, "action" | "expected" | "steps">,
) {
  return (
    proposal.action ===
      (proposal.steps
        ? previewStepsAction(proposal.steps)
        : previewScreenshotAction) &&
    proposal.expected === previewScreenshotExpectation
  );
}

export function draftPreviewInstructions(action: string, expected: string) {
  const command =
    /^submit (?:a named draft|a draft named "([^"\r\n]{1,200})")(?: and |[.]\s+)reload(?: the page)?[.]?$/i.exec(
      action,
    );
  if (!command || command[1]?.trim() === "") return null;
  const expectation = expected.trim().replace(/\.$/, "").toLowerCase();
  const listed = [
    "the submitted draft is listed after reload",
    "my named draft remains in the list",
    "the submitted draft persists after reload",
  ].includes(expectation);
  if (!listed && expectation !== "the list is empty after reload") return null;
  return {
    name: command[1] ?? "Disposable contributor draft",
    listState: listed ? ("listed" as const) : ("empty" as const),
    expected: listed
      ? draftPreviewExpectation
      : "The list is empty after reload.",
  };
}
export const browserPreviewConfigSchema = z.strictObject({
  fixture: z.enum(["persistent", "transient", "missing"]),
  requireScreenshot: z.boolean().default(false),
});
export type BrowserPreviewConfig = z.infer<typeof browserPreviewConfigSchema>;
export const draftPreviewRecordSchema = z.strictObject({
  completedSteps: z.int().min(0).max(10).optional(),
  mode: z.literal("screenshot").optional(),
  id: z.uuid(),
  revision: commitShaSchema,
  viewport: z.strictObject({
    width: browserCheckProposalSchema.shape.width,
    height: browserCheckProposalSchema.shape.height,
  }),
  observation: z.string().trim().min(1).max(1000),
  listState: z.enum(["listed", "empty", "missing"]).optional(),
  submissionStatus: z.number().int().min(100).max(599).optional(),
  outcome: z.enum(["Passed", "Failed", "Blocked"]),
  screenshot: z.string().nullable(),
  draftName: z.string().max(200).optional(),
});
export type DraftPreviewRecord = z.infer<typeof draftPreviewRecordSchema>;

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
  storyCurrent: z.boolean(),
  criteria: z.array(criterionPassageSchema),
  application: browserCheckProposalSchema.shape.application.nullable(),
  previewDefaults: z
    .object({ action: z.string(), expected: z.string() })
    .nullable()
    .optional(),
  attempts: z.array(
    browserCheckSchema.extend({ confirmationId: z.uuid().optional() }),
  ),
});

export type BrowserCheck = z.infer<typeof browserCheckSchema>;
