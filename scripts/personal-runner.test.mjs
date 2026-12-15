import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("a failed checkout releases its slot without exposing local diagnostics", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "runner-checkout-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cli = fileURLToPath(new URL("./personal-runner.mjs", import.meta.url));
  const options = { env: { XDG_STATE_HOME: root, HOME: root }, timeout: 40000 };
  const calls = [];
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url === "/api/runner-devices/connect")
      return res.writeHead(403).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push(JSON.parse(raw));
    res.writeHead(calls.length === 2 ? 503 : 204).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const id = randomUUID(),
    threadId = randomUUID();
  const { privateKey } = generateKeyPairSync("ed25519");
  const state = join(root, "concord", "runners");
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, id),
    JSON.stringify({
      origin: `http://127.0.0.1:${server.address().port}`,
      localKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    }),
  );
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      [cli, "prepare", id, threadId, cli],
      options,
    ),
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].tracked, true);
  assert.deepEqual(calls[1], {
    id,
    threadId,
    success: false,
    signature: sign(
      null,
      Buffer.from(JSON.stringify(["finish", id, threadId, false])),
      privateKey,
    ).toString("base64url"),
  });
  await assert.rejects(
    promisify(execFile)(process.execPath, [cli, "connect", id], options),
  );
  assert.deepEqual(calls.slice(2), [calls[1]]);
});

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
          choices: [
            {
              message: {
                content: `Explanation ${key} /home/device/private TOKEN=fixture-sensitive`,
              },
            },
          ],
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
      const deliveries = pulses.filter((p) => p.result).length;
      if (
        (body.result && deliveries <= 2) ||
        deliveries > 3 ||
        (deliveries === 3 && !body.result) ||
        pulses.length > 8
      )
        return res.writeHead(403).end();
      res.end(
        JSON.stringify({
          state: "connected",
          connectionId,
          acceptsWorktree: true,
          acceptsTurns: true,
          ...(body.model && pulses.length <= 2 ? { turn } : {}),
          ...(body.result ? { acknowledged: turn.id, turn } : {}),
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
    const connect = () =>
      assert.rejects(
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
    await connect();
    const first = pulses.at(-1).result;
    await connect();
    assert.equal(pulses.at(-1).result, undefined);
    assert.deepEqual(calls, [
      {
        authorization: key ? `Bearer ${key}` : undefined,
        body: { model: "fixture", messages: turn.messages },
      },
    ]);
    assert.deepEqual(
      pulses.flatMap((pulse) => pulse.result ?? []),
      [first, first, first],
    );
    assert.equal(first.id, turn.id);
    assert.equal(
      first.text,
      `Explanation ${key ? "[redacted]" : ""} [local path] [redacted]`,
    );
    assert.doesNotMatch(
      JSON.stringify(pulses),
      /provider-fixture-secret|private|fixture-sensitive/,
    );
  });
}
