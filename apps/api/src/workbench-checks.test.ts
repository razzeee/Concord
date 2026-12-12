import { createGitForgeOperations } from "@concord/git";
import { expect, test } from "vitest";
import { callForge, inspectPullRequest } from "./workbench-forge.js";

test("Forgejo waits link root-relative Actions failures to the Git host", async () => {
  const sha = "a".repeat(40);
  const host = "https://forge.test/site";
  const path = "/site/org/repo/actions/runs/1/jobs/0";
  const provider = createGitForgeOperations(
    "forgejo",
    host,
    "org/repo",
    "private",
    async (url) =>
      String(url).includes("/commits/")
        ? Response.json({
            sha,
            total_count: 1,
            statuses: [
              { context: "lint", status: "failure", target_url: path },
            ],
          })
        : Response.json({
            number: 1,
            title: "Test",
            head: { sha },
            state: "open",
            merged: false,
            updated_at: "now",
            html_url: `${host}/org/repo/pulls/1`,
          }),
  );
  expect(
    await inspectPullRequest(
      (name, args) => callForge(name, args, provider, "private"),
      {
        kind: "pull_request",
        connectionId: crypto.randomUUID(),
        sourceGeneration: 1,
        number: 1,
        expectedHeadRevision: sha,
      },
    ),
  ).toBe(`Checks: failure https://forge.test${path}`);
});
