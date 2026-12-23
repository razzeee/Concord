import assert from "node:assert/strict";
import { test } from "node:test";
import { rehearse } from "./pilot-capacity.mjs";

const config = {
  origin: "http://127.0.0.1:4180",
  minutes: 1,
  reserveBytes: 30,
  dataPath: "/data",
  sessions: ["a", "b"].map((letter) => ({
    workspace: crypto.randomUUID(),
    draft: crypto.randomUUID(),
    token: letter.repeat(43),
  })),
};
const disk = () => ({ blocks: 100, bsize: 1, bavail: 50 });
const wait = async () => {};

test("reads and saves each disposable Story with its own session and revision", async () => {
  const result = await rehearse(config, {
    disk,
    wait,
    async request(url, options) {
      const session = config.sessions.find((s) =>
        url.endsWith(`/${s.workspace}/drafts/${s.draft}`),
      );
      assert.equal(options.headers.cookie, `werkli_session=${session.token}`);
      assert.equal(options.redirect, "error");
      const draft = {
        id: session.draft,
        workspaceId: session.workspace,
        status: "draft",
        artifact: {
          title: "[capacity] test",
          type: "story",
          markdown: "Example",
        },
        updatedAt: new Date().toISOString(),
      };
      if (options.method === "PATCH") {
        const body = JSON.parse(options.body);
        assert.ok(body.expectedUpdatedAt);
        assert.notEqual(body.markdown, draft.artifact.markdown);
        draft.artifact.markdown = body.markdown;
      }
      return Response.json(draft);
    },
  });
  assert.equal(result.reads.count, 12);
  assert.equal(result.saves.count, 2);
  assert.equal(result.minimumFreeBytes, 50);
  assert.ok(!JSON.stringify(result).includes(config.sessions[0].token));
});

test("stops on throttling, conflicts, unexpected content and disk pressure", async () => {
  for (const status of [429, 409, 200]) {
    await assert.rejects(
      rehearse(config, {
        disk,
        wait,
        request: async () => Response.json({}, { status }),
      }),
      status === 200 ? /disposable/ : new RegExp(String(status)),
    );
  }
  const request = () => assert.fail("unexpected request");
  await assert.rejects(
    rehearse(
      { ...config, origin: "https://werkli.example.org" },
      { request, disk },
    ),
    /loopback/,
  );
  await assert.rejects(
    rehearse({ ...config, reserveBytes: 50 }, { request, disk }),
    /Insufficient/,
  );
  await assert.rejects(
    rehearse(
      { ...config, reserveBytes: 1 },
      { request, disk: () => ({ ...disk(), bavail: 20 }) },
    ),
    /Insufficient/,
  );
});
