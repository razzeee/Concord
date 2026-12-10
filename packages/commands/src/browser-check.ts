import { createHash } from "node:crypto";
import {
  draftPreviewRecordSchema,
  type BrowserCheckProposal,
  type CommandResult,
} from "@concord/contracts";
import type { CommandArtifactStore } from "./artifact-store.js";

type Evidence = {
  outcome: "Passed" | "Failed" | "Blocked";
  observation: string;
  screenshot: { bytes: number; checksum: string } | null;
};

export async function collectBrowserCheck(
  check: { id: string; workspaceId: string; proposal: BrowserCheckProposal },
  result: Pick<
    CommandResult,
    "state" | "exitCode" | "cleanup" | "reason" | "stdout"
  >,
  requireScreenshot: boolean,
  store: CommandArtifactStore | undefined,
): Promise<Evidence> {
  const blocked = (observation: string): Evidence => ({
    outcome: "Blocked",
    observation,
    screenshot: null,
  });
  if (
    result.state !== "completed" ||
    result.exitCode !== 0 ||
    result.cleanup !== "completed"
  )
    return blocked(
      `The preview command did not complete successfully (${result.reason}).`,
    );
  if (!store || !result.stdout.artifact)
    return blocked("The runner observation is unavailable.");
  let record;
  try {
    record = draftPreviewRecordSchema.parse(
      JSON.parse((await store.get(result.stdout.artifact)).toString("utf8")),
    );
  } catch {
    return blocked("The runner observation could not be read.");
  }
  if (
    record.id !== check.id ||
    record.revision !== check.proposal.application.revision ||
    record.viewport.width !== check.proposal.width ||
    record.viewport.height !== check.proposal.height ||
    (record.outcome !== "Blocked" &&
      (record.outcome === "Passed") !==
        (record.observation === check.proposal.expected))
  )
    return blocked(
      "The runner observation does not match the confirmed check.",
    );
  const evidence: Evidence = {
    outcome: record.outcome,
    observation: record.observation,
    screenshot: null,
  };
  if (typeof record.screenshot === "string") {
    const png = Buffer.from(record.screenshot, "base64");
    if (
      png.length >= 33 &&
      png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
      png.toString("ascii", 12, 16) === "IHDR" &&
      png.readUInt32BE(16) === check.proposal.width &&
      png.readUInt32BE(20) === check.proposal.height
    ) {
      const checksum = createHash("sha256").update(png).digest("hex");
      try {
        await store.put(
          `workspaces/${check.workspaceId}/browser-checks/${check.id}/screenshot.png`,
          png,
          checksum,
        );
        evidence.screenshot = { checksum, bytes: png.length };
      } catch {
        return requireScreenshot
          ? blocked("The required screenshot could not be stored.")
          : evidence;
      }
    }
  }
  return requireScreenshot && !evidence.screenshot
    ? blocked("The required screenshot is unavailable.")
    : evidence;
}
