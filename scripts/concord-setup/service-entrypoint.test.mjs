import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { startService } from "./service-entrypoint.mjs";

test(
  "the service entrypoint starts a real transport listener after ownership and releases ownership on close",
  { timeout: 10000 },
  async () => {
    const entrypoint = new URL("./service-entrypoint.mjs", import.meta.url)
      .href;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { startService } from ${JSON.stringify(entrypoint)};
    const events = [];
    const server = await startService('command-transport', {
      loadSecrets: async () => events.push('secrets'),
      assertStartup: async () => events.push('startup'),
      acquireOwnership: async () => { events.push('ownership'); return { close: async () => { process.send({ closed: true }); process.disconnect(); } }; },
      port: 0,
      environment: {
        TARGET_RUNNER_URL: 'http://127.0.0.1:1', ACCEPTANCE_PROXY_TOKEN: 'test-token',
        CONCORD_ACCEPTANCE_FIXTURE_ID: '11111111-1111-4111-8111-111111111111',
        CONCORD_ACCEPTANCE_OPERATION_IDS: '["22222222-2222-4222-8222-222222222222"]',
      },
    });
    process.send({ port: server.address().port, events });
    process.on('message', () => { server.close(); server.closeAllConnections(); });
  `,
      ],
      { stdio: ["ignore", "ignore", "pipe", "ipc"] },
    );
    let stderr = "";
    child.stderr.on("data", (bytes) => {
      stderr += bytes;
    });
    const exited = once(child, "exit");
    try {
      const [message] = await Promise.race([
        once(child, "message"),
        exited.then(() => {
          throw Error(stderr || "transport_exited_before_listening");
        }),
      ]);
      assert.deepEqual(message.events, ["secrets", "startup", "ownership"]);
      const response = await fetch(`http://127.0.0.1:${message.port}/_health`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ready: true });
      const closed = once(child, "message");
      child.send("close");
      assert.deepEqual((await closed)[0], { closed: true });
      assert.deepEqual(await exited, [0, null]);
    } finally {
      if (child.exitCode === null) child.kill();
      await exited;
    }
  },
);

test("transport startup stops when maintenance ownership is refused", async () => {
  await assert.rejects(
    startService("command-transport", {
      loadSecrets: async () => {},
      assertStartup: async () => {},
      acquireOwnership: async () => {
        throw Error("maintenance_not_normal");
      },
      environment: {},
      port: 0,
    }),
    /maintenance_not_normal/,
  );
});
