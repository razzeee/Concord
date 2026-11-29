// Run npm run trial:snapshot with a built CONCORD_ROOT, disposable migrated DATABASE_URL,
// S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY and a running API/web
// at WEB_ORIGIN. Use the API's RUNNER_VERIFICATION_TOKEN and a disposable RUNNER_TOKEN.
// Leave queue consumers stopped: the drill deliberately disconnects and redelivers the job.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
const directory = mkdtempSync(join(tmpdir(), "concord-snapshot-"));
const daemon = join(directory, "pi-env");
const containers = [];
const volumes = [];
const connections = [];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function podman(args, input) {
  return execFileSync("podman", args, { input, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
}

function workspace(image) {
  const volume = podman(["volume", "create", "--opt", "type=tmpfs", "--opt", "device=tmpfs",
    "--opt", "o=size=8m,mode=1777", `pi-trial-${randomUUID()}`]).toString().trim();
  volumes.push(volume);
  const id = podman(["run", "-d", "--pull=never", "--network=none", "--read-only",
    "--user=65534:65534", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--memory=128m", "--cpus=1", "--pids-limit=32", "-v", `${volume}:/workspace:z`,
    "-v", `${daemon}:/opt/pi-env:ro,z`, "--workdir=/workspace", image, "sleep", "120"]).toString().trim();
  containers.push(id);
  podman(["exec", id, "mkdir", "/workspace/files"]);
  const connection = new Connection({ command: ["podman", "exec", "-i", id, "/opt/pi-env"] });
  connections.push(connection);
  return { id, image, volume, env: new RemoteExecutionEnv({ connection, id, cwd: "/workspace/files" }) };
}

function capture({ id, image, volume }, whilePaused) {
  podman(["pause", id]);
  try {
    whilePaused?.();
    return podman(["run", "--rm", "--pull=never", "--network=none", "--read-only", "--user=65534:65534",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory=128m", "--pids-limit=16",
      "-v", `${volume}:/workspace:ro,z`, image, "tar", "-C", "/workspace/files", "--one-file-system", "--exclude=.git", "-cf", "-", "."]);
  } finally {
    podman(["unpause", id]);
  }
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
  const base = capture(live);
  await write("new.txt", "uncommitted\n");
  await write("input.generated", "also used by the command\n");
  await exec(live.env, ["rm", "obsolete.txt"]);
  await exec(live.env, ["chmod", "+x", "new.txt"]);
  await exec(live.env, ["ln", "-s", "story.txt", "link"]);
  // A separate process in the editing guest starts before capture. Its clock
  // must not advance during the archive read, even with an active Pi session.
  podman(["exec", "-d", live.id, "sh", "-c", "while :; do date +%s%N > /workspace/next && mv /workspace/next /workspace/tick; sleep .01; done"]);
  podman(["exec", live.id, "sh", "-c", "until test -s /workspace/tick; do sleep .01; done"]);
  const tick = () => podman(["run", "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
    "-v", `${live.volume}:/workspace:ro,z`, live.image, "cat", "/workspace/tick"]).toString();
  const reviewer = workspace(image);
  const git = (...args) => exec(reviewer.env, ["git", "-C", "base", ...args]);
  await exec(reviewer.env, ["mkdir", "base", "frozen"]);
  restore(reviewer.id, base, "/workspace/files/base");
  async function freeze() {
    const frozen = capture(live, () => {
      const before = tick();
      assert.match(before, /^\d+\n$/);
      assert.equal(tick(), before);
    });
    restore(reviewer.id, frozen, "/workspace/files/frozen");
    const reviewDiff = await exec(reviewer.env, ["git", "diff", "--no-index", "--binary", "--no-ext-diff", "--no-textconv", "base", "frozen"], 1);
    for (const change of ["review these edits", "uncommitted", "also used by the command", "deleted file mode", "new file mode 100755", "new file mode 120000"]) {
      assert.ok(reviewDiff.includes(change), change);
    }
    return { frozen, reviewDiff };
  }
  await git("init", "-q");
  await git("add", "-A");
  await git("-c", "user.name=Trial", "-c", "user.email=trial@localhost", "commit", "-qm", "Base");
  const revision = (await git("rev-parse", "HEAD")).trim();
  const baseMetadata = podman(["exec", reviewer.id, "tar", "-C", "/workspace/files/base", "-cf", "-", ".git"]);

  await exec(reviewer.env, ["rm", "-rf", "base/.git"]);
  const { reviewedDispatch } = await import("./reviewed-dispatch.mjs");
  function removeGuest(guest) {
    podman(["rm", "-f", "-t", "0", guest.id]);
    containers.splice(containers.indexOf(guest.id), 1);
    podman(["volume", "rm", guest.volume]);
    volumes.splice(volumes.indexOf(guest.volume), 1);
  }
  await reviewedDispatch({ directory, revision, baseMetadata, env: live.env, freeze,
    editAndRemoveGuest: async (frozen) => {
      await write("story.txt", "later edits\n");
      assert.notEqual(sha256(capture(live)), sha256(frozen));
      removeGuest(live);
    },
    runFrozen: async (body, archives, claim) => {
      const execution = workspace(image);
      try {
        restore(execution.id, archives.base);
        assert.equal((await exec(execution.env, ["git", "rev-parse", "HEAD"])).trim(), revision);
        restore(execution.id, archives.worktree);
        assert.equal((await execution.env.readTextFile("link", context)).value, "review these edits\n");
        assert.equal((await execution.env.exists("obsolete.txt", context)).value, false);
        const before = sha256(capture(execution));
        const verificationDigest = await claim();
        const { executable, arguments: args, workingDirectory } = body.command.command;
        assert.equal(workingDirectory, ".");
        const stdout = await exec(execution.env, [executable, ...args]);
        assert.equal(sha256(capture(execution)), before);
        return { verificationDigest, stdout, imageDigest: image.startsWith("sha256:") ? image : `sha256:${image}` };
      } finally { removeGuest(execution); }
    },
  });
} finally {
  for (const connection of connections) connection.close();
  try { if (containers.length) podman(["rm", "-f", "-t", "0", ...containers]); }
  finally {
    if (volumes.length) podman(["volume", "rm", ...volumes]);
    rmSync(directory, { recursive: true, force: true });
  }
}
