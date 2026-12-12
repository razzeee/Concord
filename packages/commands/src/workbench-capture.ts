import { createHash } from "node:crypto";
import type { commandRequests } from "@concord/database";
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
  requestedByUserId: string | undefined,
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

export async function matchesRecordedRequest(
  command: typeof commandRequests.$inferSelect,
  request: NormalizedCommandRequest,
) {
  return (
    command.digest ===
    (await recordedRequestDigest(
      request,
      command.workbenchCapture,
      command.requestedByUserId,
    ))
  );
}

export async function matchesWorkbenchReceipt(
  command: typeof commandRequests.$inferSelect,
) {
  return (
    (await matchesRecordedRequest(command, command.request)) ||
    command.digest ===
      (await recordedRequestDigest(
        command.request,
        command.workbenchCapture,
        undefined,
      ))
  );
}
