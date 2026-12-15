import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncReviewTranscripts } from "./agentsview-archive.js";
import {
  citedPassage,
  recheckResults,
  reviewTranscript,
  verificationResults,
} from "./code-review-passes.js";

describe("AgentsView review transcripts", () => {
  const identity = {
    actorId: randomUUID(),
    workspaceId: randomUUID(),
    runId: randomUUID(),
    reviewId: randomUUID(),
    requestedTarget: {
      repositoryKind: "context" as const,
      pullRequestNumber: 14,
      expectedHeadRevision: "a".repeat(40),
      expectedPullRequestUrl:
        "https://user:secret@example.test/pr/14?key=hidden",
    },
    provider: "openai",
    model: "review-model",
  };
  let root: string;
  let destination: string;
  let path: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "review-transcript-"));
    destination = join(root, "scoped-agentsview", identity.workspaceId);
    path = join(destination, `${identity.runId}.jsonl`);
    vi.stubEnv("CONCORD_WORKTREE_ROOT", root);
    vi.stubEnv("AGENTSVIEW_WORKSPACE_ID", identity.workspaceId);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it("publishes the requested target before dispatch, and retries an incomplete run without duplicating its later outcome", async () => {
    const transcript = reviewTranscript(identity, () => "private-key");
    await transcript.track(async () => {
      const initial = await readFile(path, "utf8");
      expect(initial).toContain(identity.reviewId);
      expect(initial).toContain(identity.requestedTarget.expectedHeadRevision);
      expect(initial).toContain("https://example.test/pr/14");
      expect(initial).not.toMatch(/secret|hidden|Observed evidence/);
      expect(initial).toContain("Outcome: incomplete");
      transcript.begin("Recheck", "inspect private-key");
      const report = {
        callId: randomUUID(),
        revision: 1,
        cacheReadTokens: 2,
        cacheWriteTokens: null,
        provider: identity.provider,
        model: identity.model,
        inputTokens: 25,
        outputTokens: null,
        costUsd: null,
      };
      transcript.usage(report);
      transcript.usage({ ...report, revision: 3, outputTokens: 6 });
      transcript.usage({ ...report, revision: 3, outputTokens: 99 });
      transcript.usage({ ...report, revision: 2, outputTokens: 88 });
      await rm(path);
      expect(syncReviewTranscripts(root, identity.workspaceId)).toBe(1);
      expect(await readFile(path, "utf8")).toContain("usage checkpoint");
      transcript.response("Bearer abcdefghijkl");
      transcript.begin("Verification", "Verify the reply");
      transcript.usage(report);
    });
    const complete = await readFile(path, "utf8");
    expect(complete).toContain("Outcome: completed");
    expect(complete).not.toMatch(/private-key|abcdefghijkl/);
    const entries = complete
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const reports = entries.flatMap((entry) => entry.message?.usage ?? []);
    expect(reports).toEqual([
      {
        input: 23,
        output: 6,
        cacheRead: 2,
        cacheWrite: null,
        cost: { total: null },
      },
    ]);
    const original = reviewTranscript({
      ...identity,
      runId: identity.reviewId,
    });
    await original.track(async () => original.response("original review"));
    await rm(destination, { recursive: true });
    expect(syncReviewTranscripts(root, identity.workspaceId)).toBe(2);
    expect(
      await readFile(join(destination, `${identity.reviewId}.jsonl`), "utf8"),
    ).toContain("original review");
    expect(await readFile(path, "utf8")).toBe(complete);
  });

  it("captures pass validation failures after a model returns", async () => {
    const transcript = reviewTranscript(identity);
    await expect(
      transcript.track(async () => {
        transcript.begin("Review", "Review the change");
        transcript.response("candidate");
        transcript.begin("Verification", "Verify the candidate");
        transcript.response('{"assessments":[]}');
        verificationResults({ assessments: [] }, ["candidate"]);
      }),
    ).rejects.toThrow("exactly once");
    const output = await readFile(path, "utf8");
    expect(output).toContain(
      "Verification: response captured; usage unavailable",
    );
    expect(output).toContain("Outcome: failed");
    expect(output).toContain("exactly once");
    expect(output).not.toContain("Outcome: completed");
  });

  it("recovers final publication without rerunning a committed review", async () => {
    const transcript = reviewTranscript(identity);
    const commit = vi.fn(async () => {
      await rm(destination, { recursive: true });
      await writeFile(destination, "unavailable");
      return identity.reviewId;
    });
    await expect(transcript.track(commit)).resolves.toBe(identity.reviewId);
    await rm(destination);
    expect(syncReviewTranscripts(root, identity.workspaceId)).toBe(1);
    const recovered = await readFile(path, "utf8");
    expect(recovered).toContain("Outcome: completed");
    expect(recovered).not.toContain("Outcome: failed");
    expect(commit).toHaveBeenCalledOnce();
  });

  it("does not archive another workspace's review", async () => {
    const transcript = reviewTranscript({
      ...identity,
      workspaceId: randomUUID(),
    });
    await transcript.track(async () => transcript.begin("Review", "private"));
    expect(await readdir(root)).toEqual([]);
  });

  it("recovers a failed publication from the private run archive", async () => {
    const mirror = join(root, "scoped-agentsview");
    await writeFile(mirror, "unavailable");
    const execute = vi.fn(async () => {});
    await expect(reviewTranscript(identity).track(execute)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    await rm(mirror);
    expect(syncReviewTranscripts(root, identity.workspaceId)).toBe(1);
    const output = await readFile(path, "utf8");
    expect(output).toContain("Outcome: failed");
    expect(output).toContain("assistant transcript unavailable");
  });
});

describe("review evidence", () => {
  it("only anchors a complete range in the exact file at head", () => {
    const files = [
      { path: "rules/refunds.md", content: "First line\r\nSecond line\r\n" },
    ];
    const finding = { filePath: files[0]!.path, startLine: 1, endLine: 2 };
    expect(citedPassage(finding, files)).toBe("First line\nSecond line");
    const longPassage = "Long line ".repeat(600) + "\nFinal line";
    expect(
      citedPassage(finding, [{ path: finding.filePath, content: longPassage }]),
    ).toBe(longPassage);
    expect(citedPassage({ ...finding, endLine: 3 }, files)).toBeNull();
    expect(
      citedPassage({ ...finding, startLine: 2, endLine: 1 }, files),
    ).toBeNull();
    expect(
      citedPassage({ ...finding, filePath: "refunds.md" }, files),
    ).toBeNull();
  });

  it("matches verifier answers by candidate ID and rejects ambiguous or missing answers", () => {
    const first = {
      id: "1",
      verdict: "confirmed",
      reason: "The cited rule applies.",
    };
    const second = {
      id: "2",
      verdict: "rejected",
      reason: "The caller already checks.",
    };
    const ids = ["1", "2"];
    expect(verificationResults({ assessments: [second, first] }, ids)).toEqual([
      first,
      second,
    ]);
    for (const bad of [
      [first],
      [first, first],
      [first, { ...second, id: "3" }],
    ]) {
      expect(() => verificationResults({ assessments: bad }, ids)).toThrow();
    }
    expect(() =>
      recheckResults(
        { assessments: [{ id: "1", verdict: "fixed", reason: "" }] },
        ["1"],
      ),
    ).toThrow();
  });
});
