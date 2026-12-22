import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createServer } from "node:net";
import { join } from "node:path";
import { openCommandGuest } from "../../packages/agents/dist/command-guest.js";

export async function checkIsolation(root, image) {
  const tree = join(root, "approved");
  mkdirSync(tree);
  writeFileSync(join(tree, "story"), "approved");
  execFileSync(
    "cc",
    [
      "-Wall",
      "-Wextra",
      "-Werror",
      "-O2",
      join(import.meta.dirname, "limits.c"),
      "-o",
      join(tree, "limits"),
    ],
    { env: { ...process.env, TMPDIR: root } },
  );
  const archive = execFileSync("tar", ["-czf", "-", "-C", tree, "."]);
  const digest = createHash("sha256").update("(no diff)").digest("hex");
  await assert.rejects(
    openCommandGuest(
      root,
      image,
      {
        base: gzipSync(Buffer.alloc(129 * 1024 ** 2)),
        worktree: archive,
        reviewDiffChecksum: digest,
      },
      new AbortController().signal,
    ),
    /command_capture_expanded_limit/,
  );
  const socket = join(root, "host.sock");
  const server = createServer();
  server.listen(socket);
  await once(server, "listening");
  const other = join(root, "another-workspace");
  mkdirSync(other);
  writeFileSync(join(other, "private"), randomUUID());
  process.env.WERKLI_CREDENTIAL_CANARY = randomUUID();
  const controller = new AbortController();
  try {
    const guest = await openCommandGuest(
      root,
      image,
      { base: archive, worktree: archive, reviewDiffChecksum: digest },
      controller.signal,
    );
    try {
      const slot = readdirSync(root).find((name) =>
        name.startsWith("command-guest-"),
      );
      for (const file of ["base.raw", "workspace.raw"])
        assert(statSync(join(root, slot, file)).blocks * 512 >= 1024 ** 3);
      const script = `
        const assert=require("node:assert/strict"), fs=require("node:fs"), net=require("node:net");
        const read=path=>fs.readFileSync(path,"utf8").trim();
        assert.equal(read("/proc/self/cgroup"),"0::/werkli/command");
        assert.equal(read("/sys/fs/cgroup/werkli/command/cgroup.procs"),String(process.pid));
        for(const [file,value] of Object.entries({"cpu.max":"100000 100000","memory.max":"536870912","memory.swap.max":"0","pids.max":"128"}))
          assert.equal(read("/sys/fs/cgroup/werkli/command/"+file),value);
        assert.equal(process.env.WERKLI_CREDENTIAL_CANARY,undefined);
        assert.equal(process.env.WERKLI_DESTINATION_SOCKET,undefined);
        assert.equal(process.env.WERKLI_SECRET_FILE,undefined);
        assert.equal(read("story"),"approved");
        for(const path of process.argv.slice(1)) assert(!fs.existsSync(path),path);
        assert.deepEqual(fs.readdirSync("/sys/class/net"),["lo"]);
        const socket=net.connect(process.argv[1]);
        socket.on("connect",()=>assert.fail("host socket reachable"));
        socket.on("error",err=>assert.equal(err.code,"ENOENT"));
        const client=net.connect(443,"192.0.2.1");
        client.on("connect",()=>assert.fail("external network reachable"));
        client.on("error",err=>assert.equal(err.code,"ENETUNREACH"));
      `;
      const run = async (executable, ...args) => {
        const result = await guest.execute({
          executable,
          arguments: args,
          workingDirectory: ".",
        });
        assert.equal(result.exitCode, 0, result.stderr.toString());
        return result.stdout.toString();
      };
      await run(
        "node",
        "-e",
        script,
        socket,
        join(other, "private"),
        join(root, "kernel"),
        "/var/run/docker.sock",
        "/run/werkli-command-secrets",
        "/run/concord-command-secrets",
      );
      for (const [test, file, field] of [
        ["cpu", "cpu.stat", "nr_throttled"],
        ["tasks", "pids.events", "max"],
        ["memory", "memory.events", "oom_kill"],
      ]) {
        const counter = async () => {
          const stats = await run(
            "node",
            "-e",
            `process.stdout.write(require("fs").readFileSync("/sys/fs/cgroup/werkli/command/${file}"))`,
          );
          return Number(stats.match(new RegExp(`^${field} (\\d+)$`, "m"))?.[1]);
        };
        const before = await counter();
        await run("./limits", test);
        const after = await counter();
        assert(after > before, `${field} did not increase`);
        console.log(`${field}: ${before} to ${after}`);
      }
      console.log((await run("./limits", "disk")).trim());
      const pending = guest.execute({
        executable: "sleep",
        arguments: ["30"],
        workingDirectory: ".",
      });
      const deadline = setTimeout(() => controller.abort(), 300);
      try {
        await assert.rejects(pending);
        assert(controller.signal.aborted);
      } finally {
        clearTimeout(deadline);
      }
    } finally {
      await guest.close();
    }
  } finally {
    server.close();
    delete process.env.WERKLI_CREDENTIAL_CANARY;
  }
  const context = join(root, "context");
  mkdirSync(context);
  writeFileSync(join(context, "spec"), "reviewed");
  mkdirSync(join(tree, ".git"));
  const prepared = await openCommandGuest(
    root,
    image,
    { code: tree, context },
    AbortSignal.timeout(60000),
  );
  try {
    const result = await prepared.execute({
      executable: "node",
      workingDirectory: ".",
      arguments: [
        "-e",
        `
        const fs=require("fs"), assert=require("assert/strict");
        fs.writeFileSync("story","changed");
        for(const [path,expected] of [["/inputs/context/spec","reviewed"],["/inputs/code/story","approved"]]) {
          assert.equal(fs.readFileSync(path,"utf8"),expected);
          assert.throws(()=>fs.writeFileSync(path,"changed"),{code:"EROFS"});
        }
      `,
      ],
    });
    assert.equal(result.exitCode, 0, result.stderr.toString());
  } finally {
    await prepared.close();
  }
  console.log(
    "Command isolation, resource enforcement and host cancellation passed",
  );
}
