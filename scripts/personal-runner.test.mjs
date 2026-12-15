import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

for (const key of ["", "provider-fixture-secret"]) {
  test(`read-only turn with ${key ? "provider" : "local"} inference stays on the device`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "runner-turn-"));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    const cli = fileURLToPath(
      new URL("./personal-runner.mjs", import.meta.url),
    );
    const id = randomUUID();
    const connectionId = randomUUID();
    const turn = {
      id: randomUUID(),
      threadId: randomUUID(),
      model: "fixture",
      messages: [{ role: "user", content: "Explain this code" }],
    };
    const pulses = [];
    const calls = [];
    const model = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      calls.push({
        authorization: req.headers.authorization,
        body: JSON.parse(raw),
      });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: `Explanation ${key}` } }],
        }),
      );
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    t.after(() => model.close());
    const server = createServer(async (req, res) => {
      if (req.method !== "POST") return res.writeHead(403).end();
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      pulses.push(body);
      if (body.result || pulses.length > 2) return res.writeHead(403).end();
      res.end(
        JSON.stringify({
          state: "connected",
          connectionId,
          acceptsWorktree: true,
          acceptsTurns: true,
          ...(body.model ? { turn } : {}),
        }),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    const state = join(root, "concord", "runners");
    mkdirSync(state, { recursive: true });
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(
      join(state, id),
      JSON.stringify({
        origin,
        localKey: privateKey.export({ type: "pkcs8", format: "pem" }),
      }),
    );
    await assert.rejects(
      promisify(execFile)(process.execPath, [cli, "connect", id], {
        timeout: 40000,
        env: {
          XDG_STATE_HOME: root,
          HOME: root,
          CONCORD_RUNNER_MODEL: "fixture",
          CONCORD_RUNNER_MODEL_URL: `http://127.0.0.1:${model.address().port}/v1`,
          CONCORD_RUNNER_MODEL_KEY: key,
        },
      }),
      /Connection denied/,
    );
    assert.deepEqual(calls, [
      {
        authorization: key ? `Bearer ${key}` : undefined,
        body: { model: "fixture", messages: turn.messages },
      },
    ]);
    assert.deepEqual(
      pulses.flatMap((pulse) => pulse.result ?? []),
      [{ id: turn.id, text: `Explanation ${key ? "[redacted]" : ""}` }],
    );
    assert.doesNotMatch(JSON.stringify(pulses), /provider-fixture-secret/);
  });
}
