import { z } from "zod";
import { commandLimits } from "./commands.js";

const archive = z.base64().max(4 * Math.ceil(commandLimits.diffBytes / 3));
export const previewCaptureSchema = z.strictObject({
  base: archive,
  worktree: archive,
  reviewDiffChecksum: z.string().regex(/^[a-f0-9]{64}$/),
});
const appearance = {
  viewport: z.strictObject({
    width: z.int().min(240).max(1920),
    height: z.int().min(240).max(1080),
  }),
  theme: z.enum(["light", "dark"]),
};
const session = z.strictObject({ id: z.uuid() });
const target = session.extend({
  snapshotId: z.uuid(),
  ref: z.string().regex(/^(?:f\d{1,10})?e\d{1,10}$/),
});
export const previewRoles = z.enum([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "switch",
  "tab",
  "menuitem",
  "slider",
  "spinbutton",
]);
export const previewStepSchema = z.discriminatedUnion("action", [
  session.extend({ action: z.literal("reload") }),
  session.extend({ action: z.literal("appearance"), ...appearance }),
  target.extend({ action: z.literal("click") }),
  target.extend({ action: z.literal("type"), value: z.string().max(2000) }),
  target.extend({
    action: z.literal("select"),
    value: z.string().min(1).max(256),
  }),
  session.extend({
    action: z.literal("wait"),
    role: previewRoles,
    name: z.string().trim().min(1).max(256),
  }),
]);
export type PreviewStep = z.infer<typeof previewStepSchema>;
export const previewFrameSchema = z.strictObject({
  ...appearance,
  snapshot: z.string().max(65536),
  snapshotId: z.uuid(),
  error: z.enum(["stale", "timeout", "unavailable"]).optional(),
  title: z.string().max(256),
  screenshot: z
    .base64()
    .max(10 * 1024 ** 2)
    .startsWith("iVBOR"),
});
export const runnerPreviewSchema = previewFrameSchema.extend({
  id: z.uuid(),
  expiresAt: z.iso.datetime(),
  remaining: z.int().nonnegative(),
});
export const workbenchPreviewSchema = runnerPreviewSchema.extend({
  capture: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
});
export type WorkbenchPreview = z.infer<typeof workbenchPreviewSchema>;

export const previewEvidenceRequestSchema = z.strictObject({
  id: z.uuid(),
  action: z.enum(["screenshot", "start", "discard", "finish"]),
});
export type PreviewEvidenceRequest = z.infer<
  typeof previewEvidenceRequestSchema
>;
export const recordingLimits = { durationMs: 15000, bytes: 12 * 1024 ** 2 };
export const exploratoryEvidenceSchema = workbenchPreviewSchema
  .pick({
    capture: true,
    revision: true,
    viewport: true,
    theme: true,
  })
  .extend({
    id: z.uuid(),
    author: z.string(),
    createdAt: z.iso.datetime(),
    kind: z.enum(["screenshot", "recording"]),
  });
export const evidenceFramesSchema = z
  .array(
    previewFrameSchema
      .pick({ screenshot: true, viewport: true, theme: true })
      .extend({
        offsetMs: z.int().nonnegative().max(recordingLimits.durationMs),
      }),
  )
  .min(1)
  .max(61);

export async function* previewFrames(response: Response) {
  if (!response.ok || !response.body) throw Error("preview_unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 11 * 1024 ** 2) throw Error("preview_frame_limit");
      let end;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line) yield JSON.parse(line) as unknown;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
