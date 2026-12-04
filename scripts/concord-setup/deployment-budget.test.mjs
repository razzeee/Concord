import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { dockerFor } from "./deployment-stage.mjs";

test("the production deployment constructor reserves and completes a real archive load", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-stage-budget-"));
  try {
    const path = join(root, "api.tar");
    await writeFile(path, "test archive");
    const archiveIdentity = async (path) => ({
      bytes: (await stat(path)).size,
      sha256: createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    });
    const archive = { path, ...(await archiveIdentity(path)) },
      image = `sha256:${"a".repeat(64)}`;
    const context = {
      plan: {
        deployment: {
          project: "concord-pilot",
          docker: { endpoint: "unix:///run/fixture.sock", id: "owned" },
        },
      },
      installationId: "11111111-1111-4111-8111-111111111111",
      snapshotRoot: "/snapshot",
      deploymentDir: "/deployment",
    };
    const events = [];
    let deny = false;
    const request = async (kind, data) => {
      if (kind === "space") {
        events.push("reserve");
        if (deny) throw Error("deficit");
        return { reserved: true };
      }
      if (kind === "space-complete") {
        events.push("complete");
        return { completed: true };
      }
      if (kind === "daemon-operation") {
        events.push("intent");
        return { recorded: true };
      }
      if (kind === "daemon-operation-complete") {
        events.push("operation-complete");
        return { completed: true };
      }
      assert.equal(kind, "docker");
      if (data.args.includes("info")) return JSON.stringify({ ID: "owned" });
      if (data.args.includes("load")) {
        events.push("load");
        assert.equal(await readFile(data.args.at(-1), "utf8"), "test archive");
        return "Loaded image";
      }
      if (data.args.includes("inspect")) return JSON.stringify([{ Id: image }]);
      throw Error("unexpected_dispatch");
    };
    const session = dockerFor(context, request, {
      archiveIdentity,
      emergency: async () => 0,
    });
    assert.equal(
      (await session.loadArchives({ api: { id: image, archive } })).api.id,
      image,
    );
    assert.deepEqual(events, [
      "reserve",
      "intent",
      "load",
      "operation-complete",
      "complete",
    ]);
    events.length = 0;
    deny = true;
    await assert.rejects(
      session.loadArchives({ api: { id: image, archive } }),
      /deficit/,
    );
    assert.deepEqual(events, ["reserve"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
