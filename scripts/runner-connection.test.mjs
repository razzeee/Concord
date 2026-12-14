import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocketServer } from "ws";

test(
  "a silent socket falls back to HTTPS and a denied renewal retries only once",
  {
    skip: process.platform !== "linux",
    timeout: 30000,
  },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "runner-connection-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const connectionId = randomUUID();
    const pulses = [];
    const server = createServer(async (req, res) => {
      if (req.url === "/api/runner-devices/pair") {
        res.end(JSON.stringify({ id: randomUUID(), code: "a".repeat(32) }));
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      pulses.push(JSON.parse(body));
      if (pulses.length === 1) {
        res.end(JSON.stringify({ state: "connected", connectionId }));
      } else res.writeHead(403).end();
    });
    const sockets = new WebSocketServer({ server });
    let received = false;
    sockets.on("connection", (socket) => {
      socket.once("message", () => {
        received = true;
        socket.pause();
      });
    });
    t.after(() => {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const cli = spawn(
      process.execPath,
      [
        "scripts/personal-runner.mjs",
        "pair",
        `http://127.0.0.1:${server.address().port}`,
        "Laptop",
      ],
      {
        env: {
          ...process.env,
          XDG_STATE_HOME: home,
          DBUS_SESSION_BUS_ADDRESS: "",
        },
      },
    );
    t.after(() => {
      if (cli.exitCode === null) cli.kill();
    });
    const [code] = await once(cli, "exit");
    assert.equal(code, 1);
    assert.ok(received);
    assert.deepEqual(
      pulses.map((p) => p.connectionId),
      [null, connectionId, null],
    );
    assert.ok(pulses[2].at > pulses[1].at);
  },
);
