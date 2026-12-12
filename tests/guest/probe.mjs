import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  Connection,
  localDaemon,
  RemoteExecutionEnv,
} from "@earendil-works/pi-env";

const kernel = `/boot/vmlinuz-${release()}`;

function openGuest(cwd, signal) {
  let guest;
  let stopped;
  const connection = new Connection({
    async transport(token, events) {
      if (guest) throw new Error("Cannot replace a lost guest");
      guest = spawn(
        "qemu-system-x86_64",
        [
          "-accel",
          "kvm",
          "-cpu",
          "host",
          "-smp",
          "2",
          "-m",
          "896",
          "-nodefaults",
          "-display",
          "none",
          "-no-reboot",
          "-nic",
          "none",
          "-kernel",
          kernel,
          "-initrd",
          "boot.cpio",
          "-append",
          `console=ttyS0 panic=1 quiet -- ${token}`,
          "-serial",
          "file:console.log",
          "-device",
          "virtio-serial-pci",
          "-chardev",
          "stdio,id=pi,signal=off",
          "-device",
          "virtserialport,chardev=pi,name=pi",
          "-drive",
          "file=workspace.raw,format=raw,if=virtio",
          "-drive",
          "file=base.raw,format=raw,if=virtio,readonly=on",
        ],
        {
          cwd,
          signal,
          stdio: ["pipe", "pipe", "inherit"],
          timeout: 60000,
          killSignal: "SIGKILL",
        },
      );
      stopped = new Promise((resolve) => guest.once("close", resolve));
      guest.once("error", (error) => events.end(error.message));
      guest.stdin.on("error", (error) => events.end(error.message));
      guest.stdout.on("data", events.data);
      guest.stdout.once("end", () => events.end("Guest stopped"));
      return {
        write: (data) => guest.stdin.write(data),
        close: () => guest.kill(),
      };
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

  const group = "/sys/fs/cgroup/trial";
  for (const [file, value] of Object.entries({
    "cpu.max": "100000 100000",
    "memory.max": "536870912",
    "memory.swap.max": "0",
    "pids.max": "128",
  }))
    assert.equal((await read(`${group}/${file}`)).trim(), value);
  for (const [test, file, field] of [
    ["cpu", "cpu.stat", "nr_throttled"],
    ["tasks", "pids.events", "max"],
    ["memory", "memory.events", "oom_kill"],
  ]) {
    const counter = async () => {
      const stats = await read(`${group}/${file}`);
      return Number(stats.match(new RegExp(`^${field} (\\d+)$`, "m"))?.[1]);
    };
    const before = await counter();
    await run(["/bin/limits", test]);
    const after = await counter();
    assert(after > before, `${field} did not increase`);
    console.log(`${file} ${field}: ${before} to ${after}`);
  }
  console.log(await run(["/bin/limits", "disk"]));
  assert((await env.writeFile("after", "ok", context)).ok);
  const result = await env.exec(["/bin/sleep", "10"], { timeout: 1 }, context);
  assert(!result.ok && result.error.code === "timeout");
  assert.equal(await read("after"), "ok");
}

assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
assert.notEqual(process.getuid(), 0, "Run this probe as a non-root user");
accessSync(kernel, constants.R_OK);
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
  execFileSync("bash", [join(import.meta.dirname, "build.sh"), localDaemon()], {
    cwd: directory,
    stdio: "inherit",
    timeout: 60000,
  });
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
    copyFileSync(kernel, join(directory, "kernel"));
    const env = {
      ...process.env,
      TMPDIR: directory,
      TEST_WORKBENCH_GUEST: "1",
      CONCORD_WORKBENCH_GUEST_DIR: directory,
      CONCORD_WORKBENCH_GUEST_SHA256: ["kernel", "boot.cpio"]
        .map((name) =>
          createHash("sha256")
            .update(readFileSync(join(directory, name)))
            .digest("hex"),
        )
        .join(""),
    };
    const test = (pkg, ...args) =>
      execFileSync(
        "pnpm",
        ["--filter", `@concord/${pkg}`, "exec", "vitest", "run", ...args],
        { env, stdio: "inherit" },
      );
    test("agents", "src/workbench-guest.test.ts");
    if (process.env.TEST_DATABASE_URL)
      test(
        "api",
        "src/bearer-workbench-write.test.ts",
        "-t",
        "publishes the shared guest",
      );
  }
} catch (error) {
  if (!shutdown.signal.aborted) throw error;
} finally {
  rmSync(directory, { recursive: true, force: true });
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
