import { spawn, execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, copyFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vitest";
import { createCommandPodman, podmanRequest } from "./command-podman.js";

// Explicitly invoked local transport qualification, not dedicated-host acceptance.
test.runIf(process.env.CONCORD_PODMAN_NATIVE_TEST === "1")("Podman 5.8.4 returns binary exec output after stdin EOF", async () => {
  const root = await mkdtemp("/tmp/opencode/concord-native-");
  await mkdir(join(root, "hooks"));
  const socket = join(root, "api.sock");
  const service = spawn("podman", ["--default-mounts-file=/dev/null", `--hooks-dir=${join(root, "hooks")}`, "--runtime=crun", "system", "service", "--time=30", `unix://${socket}`], { stdio: "ignore" });
  const exited = new Promise<void>((resolve) => service.once("exit", () => resolve()));
  const call = async (method: "GET" | "POST" | "DELETE", path: string, body?: unknown, input?: Buffer) => {
    try { return await podmanRequest({ socket, method, path, body, input, timeoutMs: method === "DELETE" ? 30000 : 10000 }); }
    catch { throw new Error(`native probe failed: ${method} ${path}`); }
  };
  const image = "c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11";
  const name = `concord-probe-${crypto.randomUUID()}`;
  const client = createCommandPodman("/run/user/1000/podman/podman.sock", (request) => podmanRequest({ ...request, socket }));
  let created = false;
  try {
    let info;
    for (let i = 0; i < 50; i++) { try { info = await call("GET", "/info"); break; } catch { await delay(100); } }
    expect(info?.status).toBe(200);
    expect(JSON.parse(info!.body.toString())).toMatchObject({ version: { Version: "5.8.4" }, host: { security: { rootless: true } } });
    expect(await client.identity()).toMatchObject({ engineKind: "rootless-podman", version: "5.8.4" });
    expect((await call("GET", `/images/${image}/json`)).status).toBe(200);
    created = true;
    const result = await call("POST", "/containers/create", { name, image, entrypoint: ["/usr/local/bin/node"], command: ["-e", "setTimeout(()=>{},25000)"], user: "1000:1000", cap_drop: ["ALL"], no_new_privileges: true, privileged: false, read_only_filesystem: true, read_write_tmpfs: false, netns: { nsmode: "none" }, ipcns: { nsmode: "none" }, pidns: { nsmode: "private" }, utsns: { nsmode: "private" }, cgroupns: { nsmode: "private" }, oci_runtime: "crun", systemd: "false", timeout: 30, image_volume_mode: "ignore", httpproxy: false, env_host: false, use_image_resolve_conf: true, use_image_hosts: true, use_image_hostname: true, resource_limits: { memory: { limit: 536870912, swap: 536870912 }, cpu: { quota: 100000, period: 100000 }, pids: { limit: 128 } }, log_configuration: { driver: "none" } });
    // Cleanup intent was registered before dispatch, including ambiguous create.
    expect(result.status).toBe(201);
    const id = JSON.parse(result.body.toString()).Id;
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(await client.inspect(id)).toMatchObject({ Id: id, Name: name });
    expect((await call("POST", `/containers/${id}/start`)).status).toBe(204);
    const exec = await call("POST", `/containers/${id}/exec`, { AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: false, Privileged: false, User: "1001:1001", Cmd: ["/usr/local/bin/node", "-e", "let b=[];process.stdin.on('data',x=>b.push(x));process.stdin.on('end',()=>{process.stderr.write('diagnostic');process.stdout.write(Buffer.concat(b));process.exitCode=17})"] });
    expect(exec.status).toBe(201);
    const execId = JSON.parse(exec.body.toString()).Id;
    const bytes = Buffer.from([0, 255, 1, 42, 10]);
    const attached = await call("POST", `/exec/${execId}/start`, { Detach: false, Tty: false }, bytes);
    expect(attached.status).toBe(101);
    expect(attached.body).toEqual(bytes);
    expect(JSON.parse((await call("GET", `/exec/${execId}/json`)).body.toString())).toMatchObject({ Running: false, ExitCode: 17, ContainerID: id });
  } finally {
    try {
      if (created) { const removed = await call("DELETE", `/containers/${name}?force=true&timeout=0`); expect([200, 404]).toContain(removed.status); expect((await call("GET", `/containers/${name}/json`)).status).toBe(404); }
    } finally { service.kill("SIGTERM"); await exited; await rm(root, { recursive: true, force: true }); }
  }
}, 60000);

test.runIf(process.env.CONCORD_PODMAN_NATIVE_TEST === "1")("native pinned create and image-owned Rust control qualify without an XFS workload", async () => {
  const root = await mkdtemp("/tmp/opencode/concord-native-image-");
  const tag = `localhost/concord-native-${crypto.randomUUID()}`;
  const pool = crypto.randomUUID(), name = `concord-probe-${crypto.randomUUID()}`;
  const run = (args: string[]) => promisify(execFile)("podman", args, { timeout: 30000, maxBuffer: 1048576 });
  let service: ReturnType<typeof spawn> | undefined, exited: Promise<void> | undefined, built = false, created = false;
  const socket = join(root, "api.sock");
  const transport: typeof podmanRequest = (request) => podmanRequest({ ...request, socket });
  const client = createCommandPodman("/run/user/1000/podman/podman.sock", transport);
  const call = (method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => transport({ socket, method, path, body, timeoutMs: 30000 });
  try {
    await mkdir(join(root, "hooks"));
    await copyFile(new URL("../supervisor/target/x86_64-unknown-linux-musl/release/concord-supervisor", import.meta.url), join(root, "concord-supervisor"));
    await writeFile(join(root, "Containerfile"), 'FROM c5602f2ebc084a8e7e1fb08f993c842c4667f50fd93af7da35a40096f0c0ee11\nCOPY concord-supervisor /usr/local/bin/concord-supervisor\nLABEL concord.supervisor=command-supervisor-v1 concord.attestation=command-attestation-v2\n');
    await run(["build", "--pull=never", "--network=none", "--layers=false", "--tag", tag, "--file", join(root, "Containerfile"), root]); built = true;
    const image = JSON.parse((await run(["image", "inspect", tag])).stdout)[0];
    const pinned = `${tag}@${image.Digest}`;
    service = spawn("podman", ["--default-mounts-file=/dev/null", `--hooks-dir=${join(root, "hooks")}`, "--runtime=crun", "system", "service", "--time=30", `unix://${socket}`], { stdio: "ignore" });
    exited = new Promise<void>((resolve) => service!.once("exit", () => resolve()));
    for (let i = 0; i < 50; i++) { try { await client.identity(); break; } catch { await delay(100); } }
    created = true;
    const id = await client.create({ name, image: pinned, mode: "identity", sources: [], labels: { "concord.pool": pool } });
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    await client.remove(id); created = false;
    expect(await client.inspect(id)).toBeNull();
    await mkdir(join(root,"slot")); await mkdir(join(root,"base"));
    created = true;
    const mounted = await client.create({ name, image: pinned, mode: "probe", slot: join(root,"slot"), sources: [{ kind:"code",path:join(root,"base") }], projectId:10001, filesystemUuid:"11111111-1111-4111-8111-111111111111", labels:{"concord.pool":pool} });
    // Static creation only. Starting this probe requires real XFS and is not authorized here.
    await client.remove(mounted); created = false;
    // This Node peer is a transport fixture, not the supervisor's attestation
    // or XFS acceptance. Rust control is unmodified and still requires UID 1001.
    const body = { name, image: image.Id, entrypoint: ["/usr/local/bin/node"], command: ["-e", "require('net').createServer(s=>{let b=[];s.on('data',x=>b.push(x));s.on('end',()=>s.end(Buffer.concat(b)))}).listen('\\0concord-command-supervisor-v1')"], labels: { "concord.pool": pool }, user: "1000:1000", cap_drop: ["ALL"], no_new_privileges: true, privileged: false, read_only_filesystem: true, read_write_tmpfs: false, netns: { nsmode: "none" }, ipcns: { nsmode: "none" }, pidns: { nsmode: "private" }, utsns: { nsmode: "private" }, cgroupns: { nsmode: "private" }, oci_runtime: "crun", image_volume_mode: "ignore", env_host: false, httpproxy: false, use_image_hosts: true, use_image_hostname: true, use_image_resolve_conf: true, resource_limits: { memory: { limit: 536870912, swap: 536870912 }, cpu: { quota: 100000, period: 100000 }, pids: { limit: 128 } }, log_configuration: { driver: "none" } };
    created = true;
    expect((await call("POST", "/containers/create", body)).status).toBe(201);
    await client.start(name);
    const request = { operation: crypto.randomUUID(), token: "a".repeat(64), action: "transport-fixture" };
    await expect.poll(async () => { try { return (await client.control(name, request)).toString(); } catch { return "pending"; } }, { timeout: 15000 }).toBe(JSON.stringify(request));
  } finally {
    try {
      if (created) { expect((await call("DELETE", `/containers/${name}?force=true&timeout=0`)).status).toBe(200); expect((await call("GET", `/containers/${name}/json`)).status).toBe(404); }
    } finally {
      service?.kill("SIGTERM"); await exited;
      if (built) await run(["image", "rm", tag]);
      await rm(root, { recursive: true, force: true });
    }
  }
}, 90000);

test.runIf(process.env.CONCORD_PODMAN_NATIVE_TEST === "1")("native recursive read-only binds preserve two originally writable nested mounts", async () => {
  const result = await promisify(execFile)("podman",["unshare","unshare","--mount","--propagation","private",process.execPath,"--import",new URL("../node_modules/tsx/dist/esm/index.mjs",import.meta.url).pathname,new URL("./command-podman-rro-probe.mts",import.meta.url).pathname],{env:{...process.env,CONCORD_PODMAN_PRIVATE_PROBE:"1"},timeout:120000,maxBuffer:1048576});
  expect(result.stdout).toContain("PASS native ro/rro control, two writable nested levels, EROFS and source identity");
},130000);
