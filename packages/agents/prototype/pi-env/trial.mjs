// Throwaway integration trial. Run npm install && npm run trial in this directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineTool } from "@earendil-works/pi-durable";
import { createEnvConformance } from "@earendil-works/pi-durable/testing";
import { createBashTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { obj, str } from "@earendil-works/pi-schema";

// Stand in for content already fetched and authorized for this review. No host file API.
const evidence = "A refund needs an original payment reference.";
const revision = createHash("sha256").update(evidence).digest("hex");
const snapshot = new Map([["stories/refund.md", evidence]]);
const readEvidence = defineTool({
  name: "read_evidence",
  description: "Read a named excerpt from this review's saved snapshot",
  parameters: obj({ reference: str(), revision: str() }),
  async execute(args) {
    if (args.revision !== revision || !snapshot.has(args.reference)) throw new Error("Evidence unavailable");
    return { structuredOutput: { ...args, text: snapshot.get(args.reference) } };
  },
});

// Drive the tool callbacks directly so the result does not depend on a model or API key.
async function call(tools, name, args, env) {
  const tool = tools.find(entry => entry.name === name);
  if (!tool) throw new Error("Tool unavailable");
  let text = "";
  return tool.execute(args, {
    env, output: chunk => { text += chunk; }, retainedOutput: () => ({ text, truncated: false }),
  }, context);
}
const review = [readEvidence];
const pinned = { reference: "stories/refund.md", revision };
assert.equal((await call(review, "read_evidence", pinned)).structuredOutput.text, evidence);
await assert.rejects(call(review, "read_evidence", { ...pinned, revision: "other" }), /Evidence unavailable/);
await assert.rejects(call(review, "read_evidence", { ...pinned, reference: "/etc/hostname" }), /Evidence unavailable/);
for (const name of ["bash", "write"]) await assert.rejects(call(review, name, {}), /Tool unavailable/);
console.log("Review: pinned evidence readable; unknown references, wrong revision, write and shell denied.");

function podman(...args) {
  return execFileSync("podman", args, { encoding: "utf8", timeout: 30_000 }).trim();
}
assert.equal(podman("info", "--format", "{{.Host.Security.Rootless}}"), "true");
const image = podman("image", "inspect", "--format", "{{.Id}}", "docker.io/library/node:24-alpine");
const directory = mkdtempSync(join(tmpdir(), "pi-env-trial-"));
const daemon = join(directory, "pi-env");
const containers = [];
const connections = [];
function workspace() {
  const id = podman("run", "-d", "--pull=never", "--network=none", "--read-only", "--user=65534:65534",
    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory=128m", "--pids-limit=32", "--cpus=1",
    "--stop-timeout=1", "--tmpfs=/workspace:rw,size=8m,mode=1777", "-v", `${daemon}:/opt/pi-env:ro,z`,
    "--workdir=/workspace", image, "sleep", "180");
  containers.push(id);
  const connection = new Connection({ command: ["podman", "exec", "-i", id, "/opt/pi-env"] });
  connections.push(connection);
  return new RemoteExecutionEnv({ connection, cwd: "/workspace", id, shellPath: "/bin/sh" });
}
try {
  copyFileSync(localDaemon(), daemon);
  chmodSync(daemon, 0o555);
  const first = workspace();
  const second = workspace();
  const tools = [createReadTool(), createWriteTool(), createBashTool()];
  const path = "trial.txt";
  const content = randomUUID();
  await call(tools, "write", { path, content }, first);
  assert.equal((await call(tools, "read", { path }, first)).structuredOutput, content);
  const result = await call(tools, "bash", { command: "cat trial.txt" }, first);
  assert.equal(result.structuredOutput.exitCode, 0);
  assert.equal(result.structuredOutput.output.trim(), content);
  assert.equal((await second.exists(path, context)).value, false);
  const isolation = await call(tools, "bash", { command: "id -u; ls /sys/class/net" }, first);
  assert.deepEqual(isolation.structuredOutput.output.trim().split(/\s+/), ["65534", "lo"]);
  console.log("Implementation: Pi write/read/shell agreed on the file; second workspace did not see it; guest UID 65534, loopback only.");
  podman("rm", "-f", containers.pop());
  const unavailable = await second.exists(path, context);
  assert.equal(unavailable.ok, false);
  assert.equal((await call(tools, "read", { path }, first)).structuredOutput, content);
  console.log("Loss of the second container returned an environment error; the first remained readable.");
  const cases = createEnvConformance({
    listFiles: true,
    assertions: {
      ok: assert.ok, strictEqual: assert.strictEqual, deepEqual: assert.deepStrictEqual,
      partialDeepEqual: assert.partialDeepStrictEqual,
      greaterThan: (actual, minimum) => assert.ok(actual > minimum),
      rejects: (promise, message) => assert.rejects(promise, error => error.message.includes(message)),
    },
    async withEnv(run) {
      const env = workspace();
      try {
        await run(env);
      } finally {
        env.connection.close();
        podman("rm", "-f", "-t", "0", containers.pop());
      }
    },
  });
  const failures = [];
  for (const check of cases) {
    try { await check.run(); }
    catch (error) { failures.push(check.name); console.error(check.name, error); }
  }
  console.log(`Pi environment conformance: ${cases.length - failures.length}/${cases.length} passed`);
  assert.deepEqual(failures, []);
} finally {
  for (const connection of connections) connection.close();
  try { if (containers.length) podman("rm", "-f", ...containers); }
  finally { rmSync(directory, { recursive: true }); }
}
