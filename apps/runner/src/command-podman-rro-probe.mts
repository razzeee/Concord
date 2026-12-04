import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, chmod, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { podmanRequest } from "./command-podman.js";
import {
  captureBindMounts,
  filesystemOrigin,
  readMountTable,
  parseMountTable,
  validateMountInventory,
} from "./command-mounts.js";

// Only the test below launches this helper, inside a private rootless mount
// namespace. It never mounts a host filesystem or changes persistent defaults.
if (
  process.env.CONCORD_PODMAN_PRIVATE_PROBE !== "1" ||
  process.getuid?.() !== 0
)
  throw new Error("private rootless probe required");
const root = await mkdtemp("/tmp/concord/concord-rro-native-");
const run = (command: string, args: string[]) =>
  promisify(execFile)(command, args, { timeout: 15000, maxBuffer: 1048576 });
const socket = join(root, "api.sock");
const paths = ["tree/top", "tree/nested/child", "tree/nested/nested/child"];
const names: string[] = [];
let service: ReturnType<typeof spawn> | undefined,
  exited: Promise<void> | undefined,
  first = false,
  second = false;
const api = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
  input?: Buffer,
) => podmanRequest({ socket, method, path, body, input, timeoutMs: 15000 });
try {
  for (const path of [
    "hooks",
    "tree",
    "tree/nested",
    "backing",
    "backing/nested",
    "deeper",
    "workspace",
  ]) {
    await mkdir(join(root, path));
    await chmod(join(root, path), 0o755);
  }
  for (const path of ["tree/top", "backing/child", "deeper/child"]) {
    await writeFile(join(root, path), "readonly-canary\n");
    await chmod(join(root, path), 0o666);
  }
  await run("chcon", [
    "-R",
    "-t",
    "container_file_t",
    "-l",
    "s0",
    join(root, "tree"),
    join(root, "backing"),
    join(root, "deeper"),
    join(root, "workspace"),
  ]);
  await run("mount", [
    "--bind",
    join(root, "backing"),
    join(root, "tree/nested"),
  ]);
  first = true;
  await run("mount", [
    "--bind",
    join(root, "deeper"),
    join(root, "tree/nested/nested"),
  ]);
  second = true;
  const expected = await Promise.all(
    paths.map(async (path) => {
      const value = await stat(join(root, path));
      return { dev: value.dev, ino: value.ino };
    }),
  );
  service = spawn(
    "podman",
    [
      "--default-mounts-file=/dev/null",
      `--hooks-dir=${join(root, "hooks")}`,
      "--runtime=crun",
      "system",
      "service",
      "--time=30",
      `unix://${socket}`,
    ],
    { stdio: "ignore" },
  );
  exited = new Promise<void>((resolve) =>
    service!.once("exit", () => resolve()),
  );
  let ready = false;
  for (let i = 0; i < 50; i++) {
    try {
      const info = JSON.parse((await api("GET", "/info")).body.toString());
      assert.equal(info.version.Version, "5.8.4");
      assert.equal(info.host.security.rootless, true);
      assert.match(info.host.ociRuntime.version, /^crun version 1\.28(?:\n|$)/);
      ready = true;
      break;
    } catch {
      await delay(100);
    }
  }
  assert.ok(ready);
  const info = JSON.parse((await api("GET", "/info")).body.toString());
  const table = await readMountTable();
  const bindings = [
    ...(await captureBindMounts(table, join(root, "workspace"), "/workspace")),
    ...(await captureBindMounts(table, join(root, "tree"), "/inputs/code")),
  ];
  for (const option of ["ro", "rro"]) {
    const name = `concord-probe-${crypto.randomUUID()}`;
    names.push(name);
    const created = await api("POST", "/containers/create", {
      name,
      image: "c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11",
      entrypoint: ["/usr/local/bin/node"],
      command: ["-e", "setInterval(()=>{},1000)"],
      user: "1000:1000",
      privileged: false,
      cap_drop: ["ALL"],
      no_new_privileges: true,
      read_only_filesystem: true,
      read_write_tmpfs: false,
      netns: { nsmode: "none" },
      ipcns: { nsmode: "none" },
      pidns: { nsmode: "private" },
      utsns: { nsmode: "private" },
      cgroupns: { nsmode: "private" },
      rootfs_propagation: "private",
      oci_runtime: "crun",
      timeout: 60,
      image_volume_mode: "ignore",
      httpproxy: false,
      env_host: false,
      use_image_hosts: true,
      use_image_hostname: true,
      use_image_resolve_conf: true,
      log_configuration: { driver: "none" },
      resource_limits: {
        memory: { limit: 536870912, swap: 536870912 },
        cpu: { quota: 100000, period: 100000 },
        pids: { limit: 128 },
      },
      mounts: [
        {
          type: "none",
          source: join(root, "tree"),
          destination: "/inputs/code",
          options: ["rbind", "rprivate", option],
        },
        {
          type: "bind",
          source: join(root, "workspace"),
          destination: "/workspace",
          options: ["rbind", "rprivate", "rw"],
        },
      ],
    });
    assert.equal(created.status, 201);
    const id = JSON.parse(created.body.toString()).Id;
    assert.match(id, /^[0-9a-f]{64}$/);
    assert.equal((await api("POST", `/containers/${id}/start`)).status, 204);
    const command =
      "const f=require('fs');const files=['/inputs/code/top','/inputs/code/nested/child','/inputs/code/nested/nested/child'].map(p=>{let error='OK';try{f.closeSync(f.openSync(p,f.constants.O_WRONLY))}catch(e){error=e.code}const s=f.statSync(p);return {error,dev:s.dev,ino:s.ino,content:f.readFileSync(p,'utf8')}});const roots=['/workspace','/inputs/code','/inputs/code/nested','/inputs/code/nested/nested','/sys/firmware'].map(path=>{const s=f.statSync(path,{bigint:true});let entries;if(path==='/sys/firmware'){try{entries=f.readdirSync(path)}catch(e){entries=e.code}}return {path,device:s.dev.toString(),inode:s.ino.toString(),mode:Number(s.mode)&511,uid:Number(s.uid),entries}});process.stdout.write(JSON.stringify({files,roots,mounts:f.readFileSync('/proc/self/mountinfo','utf8').trim().split('\\n')}))";
    const exec = await api("POST", `/containers/${id}/exec`, {
      Cmd: ["/usr/local/bin/node", "-e", command],
      User: "1000:1000",
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      Privileged: false,
    });
    assert.equal(exec.status, 201);
    const execId = JSON.parse(exec.body.toString()).Id;
    const attached = await api(
      "POST",
      `/exec/${execId}/start`,
      { Detach: false, Tty: false },
      Buffer.alloc(0),
    );
    const result = JSON.parse(attached.body.toString());
    assert.deepEqual(
      result.files.map((file: { error: string }) => file.error),
      [
        "EROFS",
        option === "rro" ? "EROFS" : "OK",
        option === "rro" ? "EROFS" : "OK",
      ],
    );
    assert.deepEqual(
      result.files.map((file: { dev: number; ino: number }) => ({
        dev: file.dev,
        ino: file.ino,
      })),
      expected,
    );
    assert.ok(
      result.files.every(
        (file: { content: string }) => file.content === "readonly-canary\n",
      ),
    );
    const mounts = result.mounts.map((line: string) => line.split(" "));
    const parent = mounts.find(
        (fields: string[]) => fields[4] === "/inputs/code",
      ),
      child = mounts.find(
        (fields: string[]) => fields[4] === "/inputs/code/nested",
      ),
      grandchild = mounts.find(
        (fields: string[]) => fields[4] === "/inputs/code/nested/nested",
      );
    assert.equal(child[1], parent[0]);
    assert.equal(grandchild[1], child[0]);
    const status = JSON.parse(
      (await api("GET", `/exec/${execId}/json`)).body.toString(),
    );
    assert.equal(status.Running, false);
    assert.equal(status.ExitCode, 0);
    const inspect = JSON.parse(
      (await api("GET", `/containers/${id}/json`)).body.toString(),
    );
    if (option === "rro")
      assert.equal(
        inspect.Mounts.find(
          (mount: { Destination: string }) =>
            mount.Destination === "/inputs/code",
        ).RW,
        true,
      );
    for (const binding of bindings) {
      const actual = result.roots.find(
        (r: { path: string }) => r.path === binding.destination,
      );
      assert.deepEqual(
        { device: actual.device, inode: actual.inode },
        binding.identity,
      );
    }
    const masked = result.roots.find(
      (r: { path: string }) => r.path === "/sys/firmware",
    );
    assert.equal(masked.uid, 0);
    assert.equal(masked.mode & 0o022, 0);
    assert.ok(
      masked.entries === "EACCES" ||
        masked.entries === "EPERM" ||
        (Array.isArray(masked.entries) && masked.entries.length === 0),
    );
    const observed = parseMountTable(result.mounts.join("\n"));
    const managed = filesystemOrigin(
      table,
      `${info.store.runRoot}/overlay-containers/${id}/userdata/.containerenv`,
    );
    if (option === "ro")
      assert.throws(() => validateMountInventory(observed, bindings, managed));
    else validateMountInventory(observed, bindings, managed);
    assert.equal(
      (await api("DELETE", `/containers/${id}?force=true&timeout=0`)).status,
      200,
    );
    assert.equal((await api("GET", `/containers/${id}/json`)).status, 404);
  }
  console.log(
    "PASS native ro/rro control, two writable nested levels, EROFS and source identity",
  );
} finally {
  try {
    if (service)
      for (const name of names) {
        const result = await api(
          "DELETE",
          `/containers/${name}?force=true&timeout=0`,
        );
        assert.ok([200, 404].includes(result.status));
      }
  } finally {
    service?.kill("SIGTERM");
    await exited;
    if (second) await run("umount", [join(root, "tree/nested/nested")]);
    if (first) await run("umount", [join(root, "tree/nested")]);
    await rm(root, { recursive: true, force: true });
  }
}
