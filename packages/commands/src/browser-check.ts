import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import {
  draftPreviewRecordSchema,
  draftPreviewInstructions,
  type DraftPreviewRecord,
  type BrowserCheckProposal,
  type CommandResult,
} from "@concord/contracts";
import type { CommandArtifactStore } from "./artifact-store.js";

type Evidence = {
  outcome: DraftPreviewRecord["outcome"];
  observation: string;
  screenshot: { bytes: number; checksum: string } | null;
};

function isViewportScreenshot(png: Buffer, width: number, height: number) {
  if (
    png.length < 45 ||
    png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
    png.readUInt32BE(8) !== 13 ||
    png.toString("latin1", 12, 16) !== "IHDR" ||
    png.readUInt32BE(16) !== width ||
    png.readUInt32BE(20) !== height ||
    png[28] !== 0
  )
    return false;
  for (let offset = 33; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    offset += length + 12;
    if (type === "IHDR" || offset > png.length) return false;
    if (type === "IEND") {
      if (length !== 0 || offset !== png.length) return false;
      try {
        PNG.sync.read(png, { checkCRC: true });
        return true;
      } catch {
        return false;
      }
    }
  }
  return false;
}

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
  const instructions = draftPreviewInstructions(
    check.proposal.action,
    check.proposal.expected,
  );
  if (
    record.id !== check.id ||
    record.revision !== check.proposal.application.revision ||
    record.viewport.width !== check.proposal.width ||
    record.viewport.height !== check.proposal.height ||
    (record.outcome !== "Blocked" &&
      (!instructions ||
        ![
          "The submitted draft is listed after reload.",
          "The list is empty after reload.",
          "The submitted draft is missing from the list after reload.",
        ].includes(record.observation) ||
        instructions.name !==
          (record.draftName ?? "Disposable contributor draft") ||
        (record.outcome === "Passed") !==
          (record.observation === instructions.expected)))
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
      isViewportScreenshot(png, check.proposal.width, check.proposal.height)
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
        return requireScreenshot && evidence.outcome !== "Blocked"
          ? blocked("The required screenshot could not be stored.")
          : evidence;
      }
    }
  }
  return requireScreenshot &&
    !evidence.screenshot &&
    evidence.outcome !== "Blocked"
    ? blocked("The required screenshot is unavailable.")
    : evidence;
}
