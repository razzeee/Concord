// Run with npm run trial:snapshot after building @concord/contracts and @concord/policy.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { commandLimits, commandRequestSchema, digestWorkbenchCommandRequest } from "../../../contracts/dist/index.js";
import { decideCommand } from "../../../policy/dist/index.js";

const directory = mkdtempSync(join(tmpdir(), "concord-snapshot-"));
const daemon = join(directory, "pi-env");
const containers = [];
const connections = [];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function podman(args, input) {
  return execFileSync("podman", args, { input, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
}

function workspace(image) {
  const id = podman(["run", "-d", "--pull=never", "--network=none", "--read-only",
    "--user=65534:65534", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--memory=128m", "--cpus=1", "--pids-limit=32", "--tmpfs=/workspace:rw,size=8m,mode=1777",
    "-v", `${daemon}:/opt/pi-env:ro,z`, "--workdir=/workspace", image, "sleep", "120"]).toString().trim();
  containers.push(id);
  podman(["exec", id, "mkdir", "/workspace/files"]);
  const connection = new Connection({ command: ["podman", "exec", "-i", id, "/opt/pi-env"] });
  connections.push(connection);
  return { id, env: new RemoteExecutionEnv({ connection, id, cwd: "/workspace/files" }) };
}

function capture(id) {
  // Keep archive bytes outside both the editable workspace and the execution guest.
  // Git metadata is reconstructed from the separately pinned base, never imported.
  return podman(["exec", id, "tar", "-C", "/workspace/files", "--one-file-system", "--exclude=.git", "-cf", "-", "."]);
}

function restore(id, archive, path = "/workspace/files") {
  podman(["exec", "-i", id, "tar", "-C", path, "--no-same-owner", "-xf", "-"], archive);
}

async function exec(env, argv, expected = 0) {
  let output = "";
  const result = await env.exec(argv, { timeout: 15, inheritEnv: false,
    onOutput: text => { output += text; } }, context);
  assert.equal(result.ok, true);
  assert.equal(result.value.exitCode, expected, output);
  return output;
}

try {
  assert.equal(podman(["info", "--format", "{{.Host.Security.Rootless}}"]).toString().trim(), "true");
  const image = podman(["image", "inspect", "--format", "{{.Id}}", "docker.io/library/rust:1-trixie"]).toString().trim();
  copyFileSync(localDaemon(), daemon);
  chmodSync(daemon, 0o555);
  const live = workspace(image);
  const write = async (path, value) => assert.equal((await live.env.writeFile(path, value, context)).ok, true);
  await write("story.txt", "published\n");
  await write(".gitignore", "*.generated\n");
  await write("obsolete.txt", "delete me\n");
  const base = capture(live.id);
  await write("story.txt", "review these edits\n");
  await write("new.txt", "uncommitted\n");
  await write("input.generated", "also used by the command\n");
  await exec(live.env, ["rm", "obsolete.txt"]);
  await exec(live.env, ["chmod", "+x", "new.txt"]);
  await exec(live.env, ["ln", "-s", "story.txt", "link"]);
  const frozen = capture(live.id);
  const reviewer = workspace(image);
  const git = (...args) => exec(reviewer.env, ["git", "-C", "base", ...args]);
  await exec(reviewer.env, ["mkdir", "base", "frozen"]);
  restore(reviewer.id, base, "/workspace/files/base");
  restore(reviewer.id, frozen, "/workspace/files/frozen");
  const reviewDiff = await exec(reviewer.env, ["git", "diff", "--no-index", "--binary", "--no-ext-diff", "--no-textconv", "base", "frozen"], 1);
  for (const change of ["review these edits", "uncommitted", "also used by the command", "deleted file mode", "new file mode 100755", "new file mode 120000"]) {
    assert.ok(reviewDiff.includes(change), change);
  }
  await git("init", "-q");
  await git("add", "-A");
  await git("-c", "user.name=Trial", "-c", "user.email=trial@localhost", "commit", "-qm", "Base");
  const revision = (await git("rev-parse", "HEAD")).trim();
  const baseMetadata = podman(["exec", reviewer.id, "tar", "-C", "/workspace/files/base", "-cf", "-", ".git"]);

  const request = commandRequestSchema.parse({
    version: "command-request-v1", workspaceId: randomUUID(), analysisSessionId: randomUUID(),
    attemptId: randomUUID(), commandRequestId: randomUUID(), generation: 1,
    command: { executable: "git", arguments: ["diff", "--no-ext-diff", "--no-textconv", "--", "story.txt"], workingDirectory: "." },
    sources: [
      { kind: "context", availability: "unavailable", revision: null, connectionId: null, sourceGeneration: null, snapshotId: null },
      { kind: "code", availability: "available", revision, connectionId: randomUUID(), sourceGeneration: 1, snapshotId: randomUUID() },
    ],
    network: "none", secrets: [], limits: commandLimits, resultContractVersion: "command-result-v1",
  });
  assert.equal(decideCommand(request).outcome, "approval_required");
  const threadId = randomUUID();
  const binding = (request, archive) => digestWorkbenchCommandRequest({
    version: "workbench-command-request-v1", threadId, request,
    baseChecksum: sha256(base), worktreeChecksum: sha256(archive), reviewDiffChecksum: sha256(reviewDiff),
  });
  // Fixture for the reviewer's decision. Production must consume this binding in Concord's review transaction.
  const approved = await binding(request, frozen);
  await write("story.txt", "later edits\n");
  const later = capture(live.id);
  assert.notEqual(await binding(request, later), approved);
  assert.notEqual(await binding({ ...request, command: { ...request.command, arguments: ["status"] } }, frozen), approved);

  const execution = workspace(image);
  restore(execution.id, baseMetadata);
  assert.equal((await exec(execution.env, ["git", "rev-parse", "HEAD"])).trim(), revision);
  assert.equal(await binding(request, frozen), approved);
  restore(execution.id, frozen);
  const output = await exec(execution.env, [request.command.executable, ...request.command.arguments]);
  assert.ok(output.includes("+review these edits") && !output.includes("later edits"));
  assert.equal((await execution.env.exists("obsolete.txt", context)).value, false);
  assert.equal((await execution.env.readTextFile("link", context)).value, "review these edits\n");
  console.log("Frozen additions, edits, deletion, executable mode and symlink were reviewed. Changed inputs had a different binding. Pi executed the original argv on the reviewed bytes.");
} finally {
  for (const connection of connections) connection.close();
  try { if (containers.length) podman(["rm", "-f", "-t", "0", ...containers]); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}
