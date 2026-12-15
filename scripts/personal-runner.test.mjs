import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("checkout failures and lost claim responses retry only signed results", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "runner-checkout-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cli = fileURLToPath(new URL("./personal-runner.mjs", import.meta.url));
  const options = { env: { XDG_STATE_HOME: root, HOME: root }, timeout: 40000 };
  const calls = [];
  const id = randomUUID();
  const threadId = randomUUID();
  const lost = randomUUID();
  const noMarker = randomUUID();
  const state = join(root, "concord", "runners");
  let reconnecting = false;
  let retries = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url === "/api/runner-devices/connect")
      return res.writeHead(403).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    calls.push(body);
    if (req.url === "/api/runner-devices/worktrees") {
      if (body.threadId === lost) return res.destroy();
      if (body.threadId === noMarker)
        mkdirSync(join(state, `${id}.${noMarker}.${body.attemptId}.failed`));
      return res.writeHead(204).end();
    }
    if (reconnecting) return res.writeHead(++retries === 1 ? 503 : 204).end();
    res.writeHead(body.threadId === noMarker ? 204 : 503).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { privateKey } = generateKeyPairSync("ed25519");
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, id),
    JSON.stringify({
      origin: `http://127.0.0.1:${server.address().port}`,
      localKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    }),
  );
  for (const ticket of [threadId, lost, noMarker]) {
    const start = calls.length;
    await assert.rejects(
      promisify(execFile)(
        process.execPath,
        [cli, "prepare", id, ticket, cli],
        options,
      ),
    );
    const { attemptId } = calls[start];
    assert.ok(attemptId);
    assert.deepEqual(calls.slice(start + 1), [
      {
        id,
        threadId: ticket,
        attemptId,
        success: false,
        signature: sign(
          null,
          Buffer.from(JSON.stringify(["finish", id, ticket, attemptId, false])),
          privateKey,
        ).toString("base64url"),
      },
    ]);
  }
  assert.equal(existsSync(join(state, "worktrees", id, lost)), false);
  rmSync(join(state, `${id}.${noMarker}.${calls[4].attemptId}.failed`), {
    recursive: true,
  });
  reconnecting = true;
  await assert.rejects(
    promisify(execFile)(process.execPath, [cli, "connect", id], options),
  );
  assert.deepEqual(new Set(calls.slice(6)), new Set([calls[1], calls[3]]));
  assert.equal(retries, 2);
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
      workspaceId: randomUUID(),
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
          usage: key
            ? {
                prompt_tokens: 10,
                completion_tokens: 0,
                prompt_tokens_details: { cached_tokens: 3 },
                cost_usd: 0,
              }
            : undefined,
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
    assert.deepEqual(first.usage, {
      workspaceId: turn.workspaceId,
      revision: 1,
      inputTokens: key ? 10 : null,
      outputTokens: key ? 0 : null,
      cacheReadTokens: key ? 3 : null,
      cacheWriteTokens: null,
      costUsd: key ? 0 : null,
    });
    assert.doesNotMatch(
      JSON.stringify(pulses),
      /provider-fixture-secret|private|fixture-sensitive/,
    );
  });
}
