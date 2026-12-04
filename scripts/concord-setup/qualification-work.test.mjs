import { test } from "node:test";
import assert from "node:assert/strict";
import * as work from "./qualification-work.mjs";
import { createServer } from "node:http";
test("operator work is created through normal API and read back after retention", async () => {
  const calls = [];
  const workspace = {
    id: "workspace-1",
    name: "Operator qualification work",
    slug: "qualification-run",
    role: "admin",
    capabilities: ["core"],
    createdAt: "time",
  };
  const request = async (path, method = "GET", body) => {
    calls.push([path, method, body]);
    if (path === "/api/workspaces")
      return method === "POST" ? workspace : [workspace];
    if (path.endsWith("/repositories"))
      return [
        { id: "r1", status: "current", revision: "one" },
        { id: "r2", status: "current", revision: "two" },
      ];
    return { indexStatus: "current" };
  };
  const before = await work.operatorWork("run", null, request);
  assert.equal(calls.filter((c) => c[1] === "POST").length, 1);
  const after = await work.operatorWork("run", before, request);
  assert.deepEqual(after, before);
  assert.equal(calls.filter((c) => c[1] === "POST").length, 1);
  workspace.name = "changed";
  await assert.rejects(
    work.operatorWork("run", before, request),
    /qualification_operator_work_changed/,
  );
});
test("new-workspace polling waits for repositories and handles only pending-index HTTP conflicts", async () => {
  let repoReads = 0,
    codeReads = 0,
    artifactReads = 0;
  const calls = [];
  const workspace = {
    id: "workspace-1",
    name: "Operator qualification work",
    slug: "qualification-run",
    role: "admin",
    capabilities: ["core"],
    createdAt: "time",
  };
  const server = createServer((req, res) => {
    calls.push(req.url);
    res.setHeader("content-type", "application/json");
    let data;
    if (req.url === "/api/workspaces")
      data = req.method === "POST" ? workspace : [workspace];
    else if (req.url.endsWith("/repositories"))
      data =
        ++repoReads === 1
          ? []
          : [
              { id: "a", status: "current", revision: "1" },
              { id: "b", status: "current", revision: "2" },
            ];
    else if (req.url.endsWith("/code")) {
      if (++codeReads === 1) {
        res.statusCode = 409;
        data = { error: { code: "application_not_indexed" } };
      } else data = { indexStatus: "current" };
    } else {
      if (++artifactReads === 1) {
        res.statusCode = 409;
        data = { error: { code: "context_not_indexed" } };
      } else data = { indexStatus: "current" };
    }
    res.end(JSON.stringify(data));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const request = work.createOperatorRequest(
      `http://127.0.0.1:${server.address().port}`,
    );
    const result = await work.operatorWork("run", null, request);
    assert.equal(result.workspaceId, "workspace-1");
    assert.deepEqual(calls.slice(0, 4), [
      "/api/workspaces",
      "/api/workspaces",
      "/api/workspaces/workspace-1/repositories",
      "/api/workspaces/workspace-1/repositories",
    ]);
    assert.equal(codeReads, 2);
    assert.equal(artifactReads, 2);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
for (const [status, code] of [
  [500, "application_not_indexed"],
  [403, "application_not_indexed"],
  [409, "permission_denied"],
])
  test(`operator polling refuses HTTP ${status} ${code} without retry`, async () => {
    let reads = 0;
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      let data;
      if (req.url === "/api/workspaces")
        data =
          req.method === "POST"
            ? { id: "w" }
            : [{ id: "w", slug: "qualification-run", role: "admin" }];
      else if (req.url.endsWith("/repositories"))
        data = [
          { id: "a", status: "current", revision: "1" },
          { id: "b", status: "current", revision: "2" },
        ];
      else if (req.url.endsWith("/code")) {
        reads++;
        res.statusCode = status;
        data = { error: { code } };
      } else data = { indexStatus: "current" };
      res.end(JSON.stringify(data));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      await assert.rejects(
        work.operatorWork(
          "run",
          null,
          work.createOperatorRequest(
            `http://127.0.0.1:${server.address().port}`,
          ),
        ),
        /qualification_operator_api_failed/,
      );
      assert.equal(reads, 1);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
