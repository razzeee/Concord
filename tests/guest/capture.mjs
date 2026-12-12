import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { openCommandGuest } from "../../packages/agents/dist/command-guest.js";

export async function checkCaptureFailure(root, image) {
  const cwd = join(import.meta.dirname, "../isolation");
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  }).trim();
  const archive = execFileSync(
    "git",
    [
      "archive",
      "--format=tar.gz",
      revision,
      "draft-preview.html",
      "draft-preview.mjs",
    ],
    { cwd },
  );
  for (const capture of ["optional", "required"]) {
    const guest = await openCommandGuest(
      root,
      image,
      {
        base: archive,
        worktree: archive,
        reviewDiffChecksum: createHash("sha256")
          .update("(no diff)")
          .digest("hex"),
      },
      AbortSignal.timeout(90000),
    );
    try {
      const result = await guest.execute({
        executable: "node",
        workingDirectory: ".",
        arguments: [
          "/opt/concord/browser-qa/draft-preview-check.mjs",
          "large-capture",
          capture,
          JSON.stringify({
            id: randomUUID(),
            revision,
            width: 2048,
            height: 1536,
            expectedListState: "listed",
          }),
        ],
      });
      assert.equal(result.exitCode, 0, result.stderr.toString());
      const report = JSON.parse(result.stdout);
      assert.equal(report.screenshot, null);
      assert.equal(report.listState, "listed");
      assert.equal(
        report.outcome,
        capture === "required" ? "Blocked" : "Passed",
        report.observation,
      );
      console.log(revision, capture, report.outcome, report.observation);
    } finally {
      await guest.close();
    }
  }
}
