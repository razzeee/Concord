import { createHash } from "node:crypto";
import {
  digestCommandRequest,
  digestWorkbenchCommandRequest,
  workbenchCaptureSchema,
  type NormalizedCommandRequest,
  type WorkbenchCapture,
} from "@concord/contracts";

export async function recordedRequestDigest(
  request: NormalizedCommandRequest,
  capture: WorkbenchCapture | null,
  requestedByUserId?: string,
) {
  if (!capture) return digestCommandRequest(request);
  const parsed = workbenchCaptureSchema.safeParse(capture);
  if (
    !parsed.success ||
    createHash("sha256").update(capture.reviewDiff).digest("hex") !==
      capture.reviewDiffChecksum
  )
    return null;
  const { threadId, baseChecksum, worktreeChecksum, reviewDiffChecksum } =
    parsed.data;
  return digestWorkbenchCommandRequest({
    version: "workbench-command-request-v1",
    requestedByUserId,
    request,
    threadId,
    baseChecksum,
    worktreeChecksum,
    reviewDiffChecksum,
  });
}
