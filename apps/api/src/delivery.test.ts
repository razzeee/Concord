import { afterEach, expect, test, vi } from "vitest";
import { forgejoDelivery } from "./delivery.js";

const head = "b".repeat(40);
const forge = forgejoDelivery("https://forge.example", "team/app", "test-token");
const success = { sha: head, state: "success", total_count: 1, statuses: [{ status: "success" }] };
afterEach(() => vi.unstubAllGlobals());

test.each([
  [success, "success"],
  [{ ...success, sha: "a".repeat(40) }, "unknown"],
  [{ ...success, statuses: [{ status: "pending" }] }, "unknown"],
  [{ ...success, statuses: [{ status: "unexpected" }] }, "unknown"],
  [{ ...success, total_count: 2 }, "unknown"],
  [{ sha: "", state: "", total_count: 0, statuses: null }, "none"],
  [{}, "unknown"],
] as const)("reads the combined commit status for the listed head: %j", async (body, expected) => {
  const fetch = vi.fn().mockResolvedValue(Response.json(body));
  vi.stubGlobal("fetch", fetch);
  expect(await forge.commitStatus(head)).toBe(expected);
  expect(fetch).toHaveBeenCalledWith(`https://forge.example/api/v1/repos/team/app/commits/${head}/status?limit=50`, expect.objectContaining({ redirect: "error" }));
});

test("distinguishes a missing head, a failed request and a partial page of successful checks", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(success, { headers: { "x-total-count": "51" } }));
  vi.stubGlobal("fetch", fetch);
  expect(await forge.commitStatus(null)).toBe("unknown");
  expect(fetch).not.toHaveBeenCalled();
  expect(await forge.commitStatus(head)).toBe("unavailable");
  expect(await forge.commitStatus(head)).toBe("unavailable");
  expect(await forge.commitStatus(head)).toBe("unknown");
});

test("resolves a full commit or release tag only when Forgejo returns the requested identity", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ sha: head }))
    .mockResolvedValueOnce(Response.json({ sha: "c".repeat(40) }))
    .mockResolvedValueOnce(Response.json({ name: "v2", commit: { sha: head } }));
  vi.stubGlobal("fetch", fetch);
  expect(await forge.resolveTarget({ commit: head })).toBe(head);
  expect(fetch.mock.calls[0]?.[0]).toBe(`https://forge.example/api/v1/repos/team/app/git/commits/${head}`);
  await expect(forge.resolveTarget({ commit: head })).rejects.toMatchObject({ statusCode: 502 });
  await expect(forge.resolveTarget({ tag: "v1" })).rejects.toMatchObject({ statusCode: 502 });
});

test("loads pull request diff and normalized changed files with bounded diff size", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response("diff --git a/a.ts b/a.ts\n+ok\n", { status: 200 }))
    .mockResolvedValueOnce(Response.json([
      { filename: "a.ts", status: "added", additions: 3, deletions: 0 },
      { filename: "b.ts", status: "removed", additions: 0, deletions: 5 },
      { filename: "c.ts", status: "renamed", additions: 1, deletions: 1 },
      { status: "modified" },
    ]));
  vi.stubGlobal("fetch", fetch);

  const result = await forge.pullRequestDiff(42);
  expect(result).toEqual({
    pullRequestNumber: 42,
    diff: "diff --git a/a.ts b/a.ts\n+ok\n",
    changedFiles: [
      { path: "a.ts", status: "A", additions: 3, deletions: 0 },
      { path: "b.ts", status: "D", additions: 0, deletions: 5 },
      { path: "c.ts", status: "R", additions: 1, deletions: 1 },
    ],
  });
  expect(fetch).toHaveBeenCalledWith(
    "https://forge.example/api/v1/repos/team/app/pulls/42.diff",
    expect.objectContaining({ redirect: "error", headers: { Authorization: "token test-token", Accept: "text/plain" } }),
  );
  expect(fetch).toHaveBeenCalledWith(
    "https://forge.example/api/v1/repos/team/app/pulls/42/files?limit=100",
    expect.objectContaining({ redirect: "error", headers: { Authorization: "token test-token", Accept: "application/json" } }),
  );
});

test("maps pull request diff 404, 502, and caps oversized diffs at 1 MB", async () => {
  const oversized = "x".repeat(1_050_000);
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(oversized, { status: 200 }))
    .mockResolvedValueOnce(new Response("not-json", { status: 503 }));
  vi.stubGlobal("fetch", fetch);

  await expect(forge.pullRequestDiff(99)).rejects.toMatchObject({ statusCode: 404, errorCode: "pull_request_not_found" });
  await expect(forge.pullRequestDiff(99)).rejects.toMatchObject({ statusCode: 502, errorCode: "forgejo_unavailable" });

  const capped = await forge.pullRequestDiff(7);
  expect(capped.diff.length).toBe(1_000_000);
  expect(capped.changedFiles).toEqual([]);
});
