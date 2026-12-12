import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  copyFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { guestConnection } from "../../packages/agents/dist/guest-transport.js";
import {
  copyGuestImage,
  imageDigest,
} from "../../packages/agents/dist/workbench-guest.js";
import { checkIsolation } from "./isolation.mjs";
import { checkCaptureFailure } from "./capture.mjs";

const kernel = `/boot/vmlinuz-${release()}`;
const integrations = process.argv.includes("--integrations");
if (
  process.argv.includes("--pinned") &&
  (!process.env.CONCORD_WORKBENCH_GUEST_DIR ||
    !process.env.CONCORD_WORKBENCH_GUEST_SHA256)
)
  throw Error(
    "Set CONCORD_WORKBENCH_GUEST_DIR and CONCORD_WORKBENCH_GUEST_SHA256 to qualify a pinned image",
  );
if (integrations && !process.env.TEST_DATABASE_URL)
  throw Error("Set TEST_DATABASE_URL to a disposable PostgreSQL database");

function openGuest(cwd, signal) {
  let guest;
  let stopped;
  const connection = guestConnection(cwd, {
    signal,
    diagnostics: true,
    timeout: 60000,
    started(child) {
      guest = child;
      stopped = new Promise((resolve) => guest.once("close", resolve));
    },
  });
  const env = new RemoteExecutionEnv({
    connection,
    cwd: "/workspace",
    id: randomUUID(),
    shellPath: "/bin/bash",
  });
  return {
    env,
    async verifyGuestLoss() {
      assert(guest.kill());
      await stopped;
      await assert.rejects(connection.info(), /Cannot replace a lost guest/);
    },
    async stop() {
      connection.close();
      await stopped;
    },
  };
}

async function exercise(env) {
  async function read(path) {
    const result = await env.readTextFile(path, context);
    if (!result.ok) throw result.error;
    return result.value;
  }
  async function run(argv, expected = 0) {
    let output = "";
    const result = await env.exec(
      argv,
      {
        onOutput: (text) => {
          output += text;
        },
      },
      context,
    );
    if (!result.ok) throw result.error;
    assert.equal(
      result.value.exitCode,
      expected,
      `${argv.join(" ")}: ${output}`,
    );
    return output.trim();
  }

  assert.equal(await run(["/bin/id", "-u"]), "1000");
  assert.equal(await run(["/bin/ls", "/sys/class/net"]), "lo");
  assert.equal(await read("/base/story"), "original\n");
  assert((await env.writeFile("story", "edited\n", context)).ok);
  const literal = "literal $(id) ; *";
  await run([
    "/bin/bash",
    "-c",
    'printf "%s\\n" "$1" >> story',
    "probe",
    literal,
  ]);
  assert.equal(await read("story"), `edited\n${literal}\n`);
  const diff = await run(["/bin/diff", "-u", "/base/story", "story"], 1);
  assert(diff.endsWith(`-original\n+edited\n+${literal}`));
  console.log("Pi read, edit, literal arguments and diff passed");

  const result = await env.exec(["/bin/sleep", "10"], { timeout: 1 }, context);
  assert(!result.ok && result.error.code === "timeout");
  assert.equal(await read("story"), `edited\n${literal}\n`);
}

assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
assert.notEqual(process.getuid(), 0, "Run this probe as a non-root user");
accessSync("/dev/kvm", constants.R_OK | constants.W_OK);
const shutdown = new AbortController();
function interrupt(signal) {
  process.exitCode = signal === "SIGINT" ? 130 : 143;
  shutdown.abort();
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
const directory = mkdtempSync(join(homedir(), ".concord-guest-"));
try {
  const configured =
    process.env.CONCORD_WORKBENCH_GUEST_DIR ||
    process.env.CONCORD_WORKBENCH_GUEST_SHA256;
  const build = [
    join(import.meta.dirname, "build.sh"),
    configured ? "--disks-only" : localDaemon(),
  ];
  if (integrations && !configured) build.push("--browser");
  execFileSync("bash", build, {
    cwd: directory,
    env: { ...process.env, TMPDIR: directory },
    stdio: "inherit",
    timeout: integrations ? 240000 : 60000,
  });
  if (!configured) copyFileSync(kernel, join(directory, "kernel"));
  const image = configured
    ? {
        directory: process.env.CONCORD_WORKBENCH_GUEST_DIR,
        digest: process.env.CONCORD_WORKBENCH_GUEST_SHA256,
      }
    : { directory, digest: await imageDigest(directory) };
  if (configured) await copyGuestImage(directory, image);
  console.log(
    image.directory === directory
      ? "Testing local fixture"
      : "Testing configured guest",
    image.digest,
  );
  await checkIsolation(directory, image);
  const guest = openGuest(directory, shutdown.signal);
  try {
    await exercise(guest.env);
    await guest.verifyGuestLoss();
  } finally {
    await guest.stop();
  }
  if (!shutdown.signal.aborted) {
    console.log("Timeout, guest exit and refusal to reconnect passed");
    rmSync(join(directory, "workspace.raw"));
    if (!configured) rmSync(join(directory, "root"), { recursive: true });
    if (configured) rmSync(join(directory, "boot.cpio"));
    const env = {
      ...process.env,
      TMPDIR: process.env.TMPDIR || directory,
      TEST_WORKBENCH_GUEST: "1",
      CONCORD_WORKBENCH_GUEST_DIR: image.directory,
      CONCORD_WORKBENCH_GUEST_SHA256: image.digest,
    };
    const test = (pkg, ...args) =>
      execFileSync(
        "pnpm",
        ["--filter", `@concord/${pkg}`, "exec", "vitest", "run", ...args],
        { env, stdio: "inherit" },
      );
    test("agents", "src/workbench-guest.test.ts");
    if (integrations) {
      await checkCaptureFailure(directory, image);
      env.TEST_GUEST_INTEGRATIONS = "1";
      test("runner", "src/preview.test.ts");
      if (process.argv.includes("--pinned")) env.TEST_GUEST_ACCEPTANCE = "1";
      test("commands", "src/index.test.ts", "-t", "a signed guest command");
      test(
        "api",
        "src/story-browser-checks.test.ts",
        "--disableConsoleIntercept",
      );
    }
    if (
      process.env.TEST_DATABASE_URL &&
      (integrations || !process.argv.includes("--pinned"))
    )
      test(
        "api",
        "src/bearer-workbench-write.test.ts",
        "-t",
        "publishes the shared guest|runs the reviewed guest|isolated preview",
      );
  }
} catch (error) {
  if (!shutdown.signal.aborted) throw error;
} finally {
  rmSync(directory, { recursive: true, force: true });
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
