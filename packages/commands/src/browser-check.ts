import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import {
  draftPreviewRecordSchema,
  draftPreviewInstructions,
  isPreviewScreenshot,
  type DraftPreviewRecord,
  type BrowserCheckProposal,
  type CommandResult,
} from "@concord/contracts";
import type { CommandArtifactStore } from "./artifact-store.js";
import { and, eq } from "drizzle-orm";
import { storyBrowserChecks, type createDatabase } from "@concord/database";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];
const blockedTransitions: Record<string, string> = {
  source_preparation_failed: "The runner could not prepare the pinned source.",
  verification_denied:
    "The runner could not verify permission to execute the check.",
  cancelled_before_sandbox: "The check was cancelled before it started.",
  source_provenance_invalid: "The runner could not verify the pinned source.",
  authority_rejected: "Permission to run this check changed.",
  stale: "The pinned source changed before the check started.",
  runner_unavailable: "No runner started this check within 15 minutes.",
};
export async function blockBrowserCheckOnTransition(
  tx: Transaction,
  command: { id: string; workspaceId: string },
  action: string,
) {
  const observation = blockedTransitions[action];
  if (!observation) return;
  await tx
    .update(storyBrowserChecks)
    .set({ outcome: "Blocked", observation })
    .where(
      and(
        eq(storyBrowserChecks.id, command.id),
        eq(storyBrowserChecks.workspaceId, command.workspaceId),
        eq(storyBrowserChecks.outcome, "Pending"),
      ),
    );
}

const commandFailures: Record<CommandResult["reason"], string> = {
  process_exited: "The preview command exited with an error.",
  cancelled: "The preview command was cancelled.",
  wall_time_limit: "The preview exceeded its time limit.",
  memory_limit: "The preview exceeded its memory limit.",
  process_limit: "The preview started too many processes.",
  disk_limit: "The preview exceeded its storage limit.",
  stdout_limit: "The preview produced too much output.",
  stderr_limit: "The preview produced too much error output.",
  changed_file_limit: "The preview changed too many files.",
  diff_limit: "The preview produced too many file changes.",
  sandbox_setup_failed: "The runner could not start the sandbox.",
  collection_failed: "The runner could not collect the result.",
  object_upload_failed: "The runner could not store the result.",
  cleanup_failed: "The runner could not clean up the sandbox.",
};
const listObservations = {
  listed: "The submitted draft is listed after reload.",
  empty: "The list is empty after reload.",
  missing: "The submitted draft is missing from the list after reload.",
};

type Evidence = {
  outcome: DraftPreviewRecord["outcome"];
  observation: string;
  screenshot: { bytes: number; checksum: string } | null;
};

async function isViewportScreenshot(
  png: Buffer,
  width: number,
  height: number,
) {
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
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    const start = offset;
    offset += length + 12;
    if (
      (type === "IHDR" && start !== 8) ||
      offset > png.length ||
      crc32(png.subarray(start + 4, offset - 4)) !==
        png.readUInt32BE(offset - 4)
    )
      return false;
    if (type === "IEND") {
      if (length !== 0 || offset !== png.length) return false;
      try {
        const { info } = await sharp(png, {
          limitInputPixels: width * height,
          failOn: "warning",
        })
          .raw()
          .toBuffer({ resolveWithObject: true });
        return info.width === width && info.height === height;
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
  store: Pick<CommandArtifactStore, "get" | "put"> | undefined,
): Promise<Evidence> {
  const blocked = (observation: string): Evidence => ({
    outcome: "Blocked",
    observation,
    screenshot: null,
  });
  const screenshotOnly = isPreviewScreenshot(check.proposal);
  if (
    result.state !== "completed" ||
    result.exitCode !== 0 ||
    result.cleanup !== "completed"
  )
    return blocked(
      result.cleanup !== "completed"
        ? commandFailures.cleanup_failed
        : commandFailures[result.reason],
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
  const listState =
    record.listState ??
    (
      Object.keys(listObservations) as Array<keyof typeof listObservations>
    ).find((state) => listObservations[state] === record.observation);
  const rejected =
    record.submissionStatus !== undefined &&
    (record.submissionStatus < 200 || record.submissionStatus >= 300);
  if (
    record.id !== check.id ||
    record.revision !== check.proposal.application.revision ||
    record.viewport.width !== check.proposal.width ||
    record.viewport.height !== check.proposal.height ||
    (record.mode === "screenshot") !== screenshotOnly ||
    (record.outcome === "Passed" &&
      record.completedSteps !== check.proposal.steps?.length) ||
    (screenshotOnly &&
      (record.outcome === "Failed" ||
        record.listState !== undefined ||
        record.submissionStatus !== undefined ||
        record.draftName !== undefined)) ||
    (!screenshotOnly &&
      record.outcome !== "Blocked" &&
      (!instructions ||
        !listState ||
        instructions.name !==
          (record.draftName ?? "Disposable contributor draft") ||
        (record.outcome === "Passed") !==
          (!rejected && listState === instructions.listState)))
  )
    return blocked(
      "The runner observation does not match the confirmed check.",
    );
  const evidence: Evidence = {
    outcome: record.outcome,
    observation: `${rejected ? `The preview returned HTTP ${record.submissionStatus} for the submission. ` : ""}${record.outcome !== "Blocked" && listState ? listObservations[listState] : record.observation}`,
    screenshot: null,
  };
  if (
    typeof record.screenshot === "string" &&
    (!screenshotOnly || record.outcome === "Passed")
  ) {
    const png = Buffer.from(record.screenshot, "base64");
    if (
      await isViewportScreenshot(
        png,
        check.proposal.width,
        check.proposal.height,
      )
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
        return (requireScreenshot || screenshotOnly) &&
          evidence.outcome !== "Blocked"
          ? blocked("The required screenshot could not be stored.")
          : evidence;
      }
    }
  }
  return (requireScreenshot || screenshotOnly) &&
    !evidence.screenshot &&
    evidence.outcome !== "Blocked"
    ? blocked("The required screenshot is unavailable.")
    : evidence;
}
