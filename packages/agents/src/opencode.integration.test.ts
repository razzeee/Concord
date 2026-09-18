import { test, expect } from "vitest";
import { mkdtemp, mkdir, rm, access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { openCodeVersion } from "./opencode.js";

// Explicit executable only. No personal OpenCode config, provider credentials,
// model prompts, repository mounts or external tool execution are used here.
test.skipIf(!process.env.CONCORD_OPENCODE_TEST_BINARY)("installed OpenCode supports the pinned session/metadata API", async () => {
  const managedSettings = await access("/etc/opencode").then(() => true, () => false);
  if (managedSettings) throw new Error("Run this test without inherited system OpenCode settings");
  const root = await mkdtemp("/tmp/opencode/concord-opencode-api-");
  const directory = `${root}/workspace`;
  await mkdir(directory);
  const reservation = createServer(); reservation.listen(0, "127.0.0.1"); await once(reservation, "listening");
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  const port = address.port; await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const password = randomBytes(32).toString("hex");
  const child = spawn(process.env.CONCORD_OPENCODE_TEST_BINARY!, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: directory,
    env: { PATH: "/usr/bin:/bin", HOME: root, XDG_CONFIG_HOME: `${root}/config`, XDG_DATA_HOME: `${root}/data`, XDG_CACHE_HOME: `${root}/cache`, XDG_STATE_HOME: `${root}/state`,
      OPENCODE_SERVER_PASSWORD: password, OPENCODE_DISABLE_PROJECT_CONFIG: "true", OPENCODE_DISABLE_MODELS_FETCH: "true",
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ autoupdate: false, enabled_providers: [], permission: "deny", plugin: [], mcp: {}, share: "disabled", lsp: false, formatter: false }),
    }, stdio: "ignore",
  });
  const exited = once(child, "exit");
  const client = createOpencodeClient({ baseUrl: `http://127.0.0.1:${port}`, headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } });
  try {
    let healthy = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await client.global.health({ signal: AbortSignal.timeout(1000) });
      if (result.data?.healthy) { expect(result.data.version).toBe(openCodeVersion); healthy = true; break; }
      if (child.exitCode !== null) throw new Error("OpenCode exited before readiness");
      await delay(100);
    }
    expect(healthy).toBe(true);
    const metadata = { concordWorkspace: randomUUID(), concordSession: randomUUID(), concordRuntime: randomUUID(), concordOperation: randomUUID() };
    const created = await client.session.create({ directory, title: `Concord ${metadata.concordOperation}`, metadata, permission: [{ permission: "*", pattern: "*", action: "deny" }] });
    expect(created.error).toBeUndefined();
    expect(created.data?.metadata).toEqual(metadata);
    const found = await client.session.list({ directory, search: `Concord ${metadata.concordOperation}`, limit: 100 });
    expect(found.data?.filter(session => session.id === created.data?.id)).toHaveLength(1);
    const reloaded = await client.session.get({ directory, sessionID: created.data!.id });
    expect(reloaded.data?.directory).toBe(directory);
    expect(reloaded.data?.metadata).toEqual(metadata);
    const messages = await client.session.messages({ directory, sessionID: created.data!.id, limit: 100 });
    expect(messages.data).toEqual([]);
    const abort = await client.session.abort({ directory, sessionID: created.data!.id });
    expect(abort.data).toBe(true);
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    const deadline = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 5000);
    try { await exited; } finally { clearTimeout(deadline); await rm(root, { recursive: true, force: true }); }
  }
}, 60_000);
