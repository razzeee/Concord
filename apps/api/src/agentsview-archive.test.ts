import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, watch } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { reviewTranscript } from "./code-review-passes.js";

it("notifies the watched Pi directory when a published review receives a reply", async () => {
  const root = await mkdtemp(join(tmpdir(), "agentsview-watch-"));
  const workspaceId = randomUUID();
  const runId = randomUUID();
  const name = `${runId}.jsonl`;
  const destination = join(root, "scoped-agentsview", workspaceId);
  vi.stubEnv("CONCORD_WORKTREE_ROOT", root);
  vi.stubEnv("AGENTSVIEW_WORKSPACE_ID", workspaceId);
  try {
    const transcript = reviewTranscript({
      actorId: randomUUID(),
      workspaceId,
      runId,
      reviewId: runId,
      requestedTarget: { repositoryKind: "context" },
      provider: "local",
      model: "fixture",
    });
    await transcript.track(async () => {
      const events = watch(destination, { signal: AbortSignal.timeout(2000) });
      const notified = (async () => {
        for await (const event of events) if (event.filename === name) return;
      })();
      transcript.response("review reply");
      await notified;
      expect(await readFile(join(destination, name), "utf8")).toContain(
        "review reply",
      );
    });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
