import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { watch } from "node:fs";
import { mkdtemp, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  protectionWorkload,
  protectionRelease,
} from "../tests/isolation/protection-fixture.mjs";
import { createRunnerTransport } from "../tests/fixtures/command-runner-proxy.mjs";
import { createServer } from "node:http";

test(
  "acceptance transport holds exact signed execution bytes while forwarding cancellation",
  { timeout: 10000 },
  async () => {
    const received = [];
    const target = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      received.push({
        path: req.url,
        body,
        signature: req.headers["x-concord-signature"],
      });
      res.setHeader("content-type", "application/json");
      res.end('{"accepted":true}');
    });
    target.listen(0, "127.0.0.1");
    await once(target, "listening");
    const id = crypto.randomUUID();
    const fixtureId = crypto.randomUUID();
    const proxy = createRunnerTransport({
      target: `http://127.0.0.1:${target.address().port}`,
      token: "test-control",
      fixtureId,
      operationIds: [id],
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const url = `http://127.0.0.1:${proxy.address().port}`;
    const headers = {
      "x-acceptance-token": "test-control",
      "content-type": "application/json",
    };
    try {
      const foreign = crypto.randomUUID();
      assert.equal(
        (
          await fetch(`${url}/_control/arm`, {
            method: "POST",
            headers,
            body: JSON.stringify({ fixtureId, commandId: foreign }),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await fetch(`${url}/_control/arm`, {
            method: "POST",
            headers,
            body: JSON.stringify({ fixtureId, commandId: id }),
          })
        ).status,
        200,
      );
      const held = once(proxy, "held");
      const body = `{ "command" : { "commandRequestId" : "${id}" }, "executionOperationId" : "${id}" }`;
      const execution = fetch(`${url}/commands/executions`, {
        method: "POST",
        headers: {
          "x-concord-signature": "unchanged-execution",
          "x-concord-body-sha256": "hash",
        },
        body,
      });
      await held;
      assert.equal(received.length, 0);
      assert.equal(
        (
          await fetch(`${url}/commands/executions/${foreign}/cancel`, {
            method: "POST",
            headers: {
              "x-concord-signature": "foreign",
              "x-concord-body-sha256": "hash",
            },
            body: "{}",
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${url}/commands/executions/${id}/cancel`, {
            method: "POST",
            headers: {
              "x-concord-signature": "unchanged-cancel",
              "x-concord-body-sha256": "hash",
            },
            body: "{}",
          })
        ).status,
        200,
      );
      assert.equal(received[0].signature, "unchanged-cancel");
      assert.equal(
        (await fetch(`${url}/_control/release`, { method: "POST", headers }))
          .status,
        200,
      );
      assert.equal((await execution).status, 200);
      assert.equal(received[1].body, body);
      assert.equal(received[1].signature, "unchanged-execution");
      const state = await (
        await fetch(`${url}/_control/state`, { headers })
      ).json();
      assert.deepEqual(state.cancellations, [
        { operationId: id, signed: true, status: 200 },
      ]);
    } finally {
      proxy.closeAllConnections();
      target.closeAllConnections();
      await Promise.all([
        new Promise((resolve) => proxy.close(resolve)),
        new Promise((resolve) => target.close(resolve)),
      ]);
    }
  },
);

test(
  "protection workload remains alive until explicit release after collector shutdown",
  { timeout: 10000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "protection-barrier-"));
    const barrier = `concord-protection-${crypto.randomUUID()}`;
    const child = spawn(process.execPath, ["-e", protectionWorkload(barrier)], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    let stdout = "";
    child.stdout.on("data", (bytes) => {
      stdout += bytes;
    });
    child.stderr.on("data", () => {});
    const watcher = watch(root);
    try {
      await new Promise((resolve, reject) => {
        const check = () => {
          access(join(root, "protection-ready")).then(resolve, () => {});
        };
        watcher.on("change", check);
        child.once("error", reject);
        child.once("exit", () =>
          reject(Error("workload exited before release")),
        );
        check();
      });
      assert.equal(child.exitCode, null);
      assert.equal(stdout, "");
      // The production test closes the collector here. Release is causally after
      // that step; elapsed time is not used as evidence of ordering.
      const release = spawn(process.execPath, [
        "-e",
        protectionRelease(barrier),
      ]);
      assert.equal((await once(release, "exit"))[0], 0);
      assert.equal((await exited)[0], 0);
      assert.equal(stdout, "authentic output\n");
    } finally {
      watcher.close();
      if (child.exitCode === null) child.kill("SIGKILL");
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "workspace-scoped transport persists admission before forwarding and leaves unrelated traffic alone",
  { timeout: 10000 },
  async () => {
    const fixtureId = crypto.randomUUID(),
      workspaceId = crypto.randomUUID(),
      operationId = crypto.randomUUID(),
      commandId = crypto.randomUUID();
    const received = [],
      admissions = [];
    let persisted, observed;
    const gate = new Promise((resolve) => {
      persisted = resolve;
    });
    const recording = new Promise((resolve) => {
      observed = resolve;
    });
    const target = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      received.push({ path: request.url, body });
      response.end("{}");
    });
    target.listen(0, "127.0.0.1");
    await once(target, "listening");
    const proxy = createRunnerTransport({
      target: `http://127.0.0.1:${target.address().port}`,
      token: "private-control",
      fixtureId,
      operationIds: [fixtureId],
      workspaceIds: [workspaceId],
      recordAdmission: async (value) => {
        admissions.push(value);
        observed();
        await gate;
      },
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const origin = `http://127.0.0.1:${proxy.address().port}`;
    try {
      const body = JSON.stringify({
        executionOperationId: operationId,
        command: { workspaceId, commandRequestId: commandId },
      });
      const execution = fetch(`${origin}/commands/executions`, {
        method: "POST",
        body,
      });
      await recording;
      assert.equal(received.length, 0);
      persisted();
      assert.equal((await execution).status, 200);
      assert.equal(received[0].body, body);
      assert.deepEqual(
        {
          fixtureId: admissions[0].fixtureId,
          workspaceId: admissions[0].workspaceId,
          operationId: admissions[0].operationId,
        },
        { fixtureId, workspaceId, operationId },
      );
      const foreign = crypto.randomUUID();
      assert.equal(
        (
          await fetch(`${origin}/commands/executions`, {
            method: "POST",
            body: JSON.stringify({
              executionOperationId: foreign,
              command: { workspaceId: foreign, commandRequestId: foreign },
            }),
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await fetch(`${origin}/commands/executions/${foreign}/cancel`, {
            method: "POST",
            body: "{}",
          })
        ).status,
        200,
      );
      assert.equal(admissions.length, 1);
      assert.equal(received.length, 3);
    } finally {
      persisted();
      proxy.closeAllConnections();
      target.closeAllConnections();
      await Promise.all([
        new Promise((resolve) => proxy.close(resolve)),
        new Promise((resolve) => target.close(resolve)),
      ]);
    }
  },
);
