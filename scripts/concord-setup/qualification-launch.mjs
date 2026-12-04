import { open, mkdir, lstat, readFile, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { bytesDigest, digest, buildSourceHash } from "./plan.mjs";
import { sourceManifest } from "./discover.mjs";
import {
  exactKeys,
  openRegular,
  validateInputs,
} from "./qualification-resolver.mjs";
import { planGuest } from "./qualification-guest-plan.mjs";
import { openPath, readBounded, fdPath } from "./qualification-files.mjs";
import { executionPhases } from "./qualification.mjs";

const MAX_BUNDLE = 128 * 1024 ** 2;
export function requireProtectedExecutionStorage() {
  // No qualified immutable-base/private-writer backend exists yet. Never let
  // the old named writable inode become QEMU write authority after confirmation.
  throw Error("qualification_private_execution_storage_unresolved");
}
export function validateLaunch(launch) {
  exactKeys(launch, [
    "version",
    "runId",
    "definition",
    "sourceHash",
    "helperDigest",
    "bundleDigest",
    "imageDigest",
    "imageBytes",
    "inputs",
  ]);
  const d = launch.definition;
  exactKeys(d, [
    "cpus",
    "memoryMiB",
    "diskBytes",
    "machine",
    "cpu",
    "network",
    "diskFormat",
  ]);
  if (
    launch.version !== "concord-qualification-launch-v1" ||
    !/^[a-f0-9-]{36}$/.test(launch.runId) ||
    d.machine !== "q35" ||
    d.cpu !== "max" ||
    d.network !== "none" ||
    d.diskFormat !== "raw" ||
    ![d.cpus, d.memoryMiB, d.diskBytes, launch.imageBytes].every(
      Number.isSafeInteger,
    ) ||
    d.cpus < 2 ||
    d.cpus > 64 ||
    d.memoryMiB < 2048 ||
    d.memoryMiB > 131072 ||
    d.diskBytes < launch.imageBytes ||
    d.diskBytes < 64 * 1024 ** 3 ||
    d.diskBytes > 2 * 1024 ** 4 ||
    launch.imageBytes < 1 ||
    ["sourceHash", "helperDigest", "bundleDigest", "imageDigest"].some(
      (k) => !/^[a-f0-9]{64}$/.test(launch[k]),
    )
  )
    throw Error("qualification_launch_invalid");
  validateInputs(launch.inputs);
  return launch;
}
export function qemuArguments(launch) {
  validateLaunch(launch);
  const d = launch.definition;
  return [
    "-no-user-config",
    "-nodefaults",
    "-machine",
    `${d.machine},accel=tcg`,
    "-cpu",
    d.cpu,
    "-smp",
    String(d.cpus),
    "-m",
    String(d.memoryMiB),
    "-uuid",
    launch.runId,
    "-display",
    "none",
    "-monitor",
    "none",
    "-serial",
    "none",
    "-nic",
    "none",
    "-drive",
    "if=none,id=owned,format=raw,file=/proc/self/fd/3,cache=none",
    "-device",
    `virtio-blk-pci,drive=owned,serial=${launch.runId}`,
    "-fw_cfg",
    "name=opt/concord/launch,file=/proc/self/fd/4",
    "-fw_cfg",
    "name=opt/concord/bundle,file=/proc/self/fd/5",
    "-device",
    "virtio-serial-pci",
    "-chardev",
    "socket,id=qualification,path=/proc/self/fd/6/channel.sock,server=on,wait=off",
    "-device",
    "virtserialport,chardev=qualification,name=org.concord.qualification",
    "-qmp",
    "unix:/proc/self/fd/6/qmp.sock,server=on,wait=off",
  ];
}
export async function ownedDirectory(path, create = false) {
  if (process.getuid() === 0 || resolve(path) !== path)
    throw Error("qualification_workdir_invalid");
  let f;
  if (create) {
    const parent = await openPath(dirname(path), true);
    try {
      const name = path.slice(path.lastIndexOf("/") + 1);
      await mkdir(fdPath(parent, name), { mode: 0o700 });
      f = await open(
        fdPath(parent, name),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
    } finally {
      await parent.close();
    }
  } else f = await openPath(path, true);
  const s = await f.stat();
  if (s.uid !== process.getuid() || s.mode & 0o077) {
    await f.close();
    throw Error("qualification_workdir_owner");
  }
  return f;
}
const childPath = (directory, name) => `/proc/self/fd/${directory.fd}/${name}`;
async function publish(directory, name, value) {
  const f = await open(childPath(directory, name), "wx", 0o600);
  try {
    await f.writeFile(value);
    await f.sync();
  } finally {
    await f.close();
  }
  await directory.sync();
}
async function hashFile(f) {
  const before = await f.stat(),
    hash = createHash("sha256");
  for await (const b of f.createReadStream({ start: 0, autoClose: false }))
    hash.update(b);
  const after = await f.stat();
  if (
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ctimeMs !== after.ctimeMs
  )
    throw Error("qualification_input_changed");
  return hash.digest("hex");
}
export async function prepareVm(options) {
  const source = await sourceManifest(options.source);
  if (source.dirty || !source.manifest.length)
    throw Error("qualification_clean_source_required");
  const helper = await openRegular(options.helper, 33554432),
    image = await openRegular(options.image, 2 * 1024 ** 4);
  let dir;
  try {
    const helperBytes = await readBounded(helper, 33554432);
    if (helperBytes.subarray(0, 4).toString("hex") !== "7f454c46")
      throw Error("qualification_helper_not_elf");
    if ((await hashFile(image)) !== options.imageDigest)
      throw Error("qualification_image_digest_changed");
    const files = [];
    let total = 0;
    for (const entry of source.manifest) {
      const f = await openRegular(`${source.root}/${entry.path}`);
      try {
        const bytes = await readBounded(f, 33554432);
        total += bytes.length;
        if (total > MAX_BUNDLE || bytesDigest(bytes) !== entry.sha256)
          throw Error("qualification_source_changed");
        files.push({
          path: entry.path,
          mode: entry.mode,
          sha256: entry.sha256,
          bytes: bytes.toString("base64"),
        });
      } finally {
        await f.close();
      }
    }
    const bundle = Buffer.from(
      JSON.stringify({
        version: "concord-qualification-bundle-v1",
        source: {
          ...source,
          root: "/home/concord-qualifier/source",
          helperDigest: bytesDigest(helperBytes),
        },
        files,
        helper: helperBytes.toString("base64"),
      }),
    );
    if (bundle.length > MAX_BUNDLE)
      throw Error("qualification_bundle_unbounded");
    const launch = validateLaunch({
      version: "concord-qualification-launch-v1",
      runId: randomUUID(),
      definition: {
        ...options.resources,
        machine: "q35",
        cpu: "max",
        network: "none",
        diskFormat: "raw",
      },
      sourceHash: buildSourceHash(source.manifest),
      helperDigest: bytesDigest(helperBytes),
      bundleDigest: bytesDigest(bundle),
      imageDigest: options.imageDigest,
      imageBytes: (await image.stat()).size,
      inputs: options.inputs,
    });
    dir = await ownedDirectory(options.workdir, true);
    const disk = await open(childPath(dir, "guest.raw"), "wx", 0o600);
    try {
      const allocation = spawnSync(
        "/usr/bin/python3",
        [
          "-I",
          "-S",
          "-c",
          "import os,sys; n=int(sys.argv[1]); s=os.fstatvfs(3); assert s.f_bavail*s.f_frsize>=n+268435456; os.posix_fallocate(3,0,n)",
          String(launch.definition.diskBytes),
        ],
        {
          cwd: "/",
          env: { PATH: "/usr/bin", LANG: "C" },
          stdio: ["ignore", "pipe", "pipe", disk.fd],
          timeout: 600000,
          maxBuffer: 4096,
        },
      );
      if (allocation.status !== 0 || allocation.error)
        throw Error("qualification_owned_allocation_failed");
      const buffer = Buffer.alloc(1024 ** 2),
        hash = createHash("sha256");
      let position = 0;
      while (position < launch.imageBytes) {
        const { bytesRead } = await image.read(
          buffer,
          0,
          Math.min(buffer.length, launch.imageBytes - position),
          position,
        );
        if (!bytesRead) throw Error("qualification_image_short_read");
        hash.update(buffer.subarray(0, bytesRead));
        let written = 0;
        while (written < bytesRead) {
          const r = await disk.write(
            buffer,
            written,
            bytesRead - written,
            position + written,
          );
          written += r.bytesWritten;
        }
        position += bytesRead;
      }
      if (hash.digest("hex") !== launch.imageDigest)
        throw Error("qualification_image_changed");
      await disk.sync();
    } finally {
      await disk.close();
    }
    await publish(dir, "bundle.json", bundle);
    await publish(dir, "launch.json", JSON.stringify(launch));
    return {
      launch,
      launchHash: digest(launch),
      executable: false,
      blockers: ["qualification_private_execution_storage_unresolved"],
    };
  } finally {
    await helper.close();
    await image.close();
    await dir?.close();
  }
}
async function privateFile(dir, name) {
  const f = await open(
      childPath(dir, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ),
    s = await f.stat();
  if (
    !s.isFile() ||
    s.uid !== process.getuid() ||
    s.nlink !== 1 ||
    s.mode & 0o077
  ) {
    await f.close();
    throw Error("qualification_owned_file_invalid");
  }
  return f;
}
export async function runGuestProtocol(launch, channel, hooks) {
  validateLaunch(launch);
  const launchHash = digest(launch);
  const preparation = await channel.read();
  if (preparation.type === "failed") {
    if (preparation.launchHash !== launchHash)
      throw Error("qualification_guest_failure_binding");
    await hooks.record("failure.json", preparation);
    return preparation;
  }
  if (
    preparation.type !== "plan" ||
    preparation.launchHash !== launchHash ||
    preparation.guest?.planHash !== digest(preparation.guest?.plan) ||
    preparation.guest?.candidate?.sourceHash !== launch.sourceHash
  )
    throw Error("qualification_guest_plan_binding");
  const { guest } = preparation;
  if (
    digest(guest.inputs) !== digest(launch.inputs) ||
    guest.plan.source.helperDigest !== launch.helperDigest ||
    digest(
      planGuest(
        guest.plan.host,
        guest.plan.source,
        guest.candidate,
        guest.inputs,
      ),
    ) !== digest(guest)
  )
    throw Error("qualification_guest_derivation_changed");
  if (
    guest.plan.packages.length ||
    guest.plan.qualification.evidence !== null ||
    !guest.plan.executable
  )
    throw Error("qualification_guest_plan_refused");
  await hooks.record("guest-plan.json", preparation);
  if (
    !(await hooks.confirm(
      `qualify concord-qualification ${launchHash} ${guest.planHash}`,
      preparation,
    ))
  )
    return { type: "declined", qualified: false };
  await channel.write({
    type: "execute",
    launchHash,
    planHash: guest.planHash,
  });
  let sequence = 0;
  const stages = [...executionPhases, "unrelated-state"];
  while (sequence <= stages.length) {
    const event = await channel.read();
    if (
      event.launchHash !== launchHash ||
      event.planHash !== guest.planHash ||
      event.sequence !== sequence ||
      (event.type !== "failed" &&
        (sequence === stages.length
          ? event.type !== "result"
          : event.type !== "stage" || event.id !== stages[sequence]))
    )
      throw Error("qualification_guest_event_binding");
    sequence++;
    await hooks.record(`event-${event.sequence}.json`, event);
    if (event.type === "result" || event.type === "failed") return event;
  }
  throw Error("qualification_guest_event_limit");
}
function jsonChannel(socket, timeoutMs = 7200000) {
  let buffer = "",
    failed,
    waiting;
  const queue = [];
  const reject = (e) => {
    failed = e;
    waiting?.reject(e);
    waiting = null;
  };
  socket.setEncoding("utf8");
  socket.on("error", reject);
  socket.on("close", () => reject(Error("qualification_guest_channel_closed")));
  socket.on("data", (data) => {
    buffer += data;
    if (Buffer.byteLength(buffer) > 16 * 1024 ** 2) {
      socket.destroy();
      return reject(Error("qualification_guest_output_unbounded"));
    }
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      try {
        const value = JSON.parse(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        if (waiting) {
          waiting.resolve(value);
          waiting = null;
        } else {
          queue.push(value);
          if (queue.length > 32)
            throw Error("qualification_guest_event_overflow");
        }
      } catch (e) {
        reject(e);
        socket.destroy();
      }
    }
  });
  return {
    read: () => {
      if (failed) return Promise.reject(failed);
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("qualification_guest_timeout")),
          timeoutMs,
        );
        waiting = {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        };
      });
    },
    write: (v) =>
      new Promise((ok, no) =>
        socket.write(`${JSON.stringify(v)}\n`, (e) => (e ? no(e) : ok())),
      ),
  };
}
async function connect(path, child, attempts = 1200) {
  for (let i = 0; i < attempts; i++) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error("qualification_qemu_exited");
    try {
      return await new Promise((ok, no) => {
        const socket = createConnection(path);
        socket.once("connect", () => ok(socket));
        socket.once("error", no);
      });
    } catch (e) {
      if (!["ENOENT", "ECONNREFUSED"].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw Error("qualification_qemu_start_timeout");
}
export async function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1)
    throw Error("qualification_qemu_pid_invalid");
  const text = await readFile(`/proc/${pid}/stat`, "utf8"),
    stat = await lstat(`/proc/${pid}`);
  if (stat.uid !== process.getuid())
    throw Error("qualification_qemu_owner_changed");
  return {
    pid,
    startTime: text.slice(text.lastIndexOf(")") + 2).split(" ")[19],
    bootId: (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
    executable: await realpath(`/proc/${pid}/exe`),
  };
}
export async function trackStartup(child, hooks) {
  const identity = await hooks.identity(child.pid);
  await hooks.record(identity);
  await hooks.release();
  return hooks.connect();
}
export async function shutdownVm(workdir, confirm) {
  const dir = await ownedDirectory(workdir);
  let socket;
  try {
    const files = [];
    let launch,
      started,
      starting = false;
    try {
      files.push(await privateFile(dir, "launch.json"));
      try {
        files.push(await privateFile(dir, "launched.json"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        starting = true;
        files.push(await privateFile(dir, "starting.json"));
      }
      launch = validateLaunch(JSON.parse(await readBounded(files[0], 1048576)));
      started = JSON.parse(await readBounded(files[1], 16384));
    } finally {
      for (const f of files) await f.close();
    }
    const current = await processIdentity(started.process.pid);
    if (
      started.launchHash !== digest(launch) ||
      ["pid", "startTime", "bootId"].some(
        (k) => current[k] !== started.process[k],
      ) ||
      (!starting && current.executable !== started.process.executable) ||
      (starting &&
        current.executable !== started.process.executable &&
        current.executable !== (await realpath("/usr/bin/qemu-system-x86_64")))
    )
      throw Error("qualification_qemu_process_changed");
    try {
      socket = await connect(
        childPath(dir, "qmp.sock"),
        { exitCode: null, signalCode: null },
        starting ? 10 : 1200,
      );
    } catch (error) {
      if (!starting) throw error;
      if (
        !(await confirm(
          `shutdown-starting concord-qualification ${digest(launch)}`,
          { launch, process: current },
        ))
      )
        return { declined: true };
      await publish(
        dir,
        "shutdown-intent.json",
        JSON.stringify({ ...started, process: current }),
      );
      const killed = spawnSync(
        "/usr/bin/python3",
        [
          "-I",
          "-S",
          fileURLToPath(new URL("./qualification-stop.py", import.meta.url)),
        ],
        {
          cwd: "/",
          env: { PATH: "/usr/bin", LANG: "C" },
          input: JSON.stringify(current),
          timeout: 10000,
          maxBuffer: 4096,
        },
      );
      if (killed.status !== 0 || killed.error)
        throw Error("qualification_starting_stop_refused");
      return {
        shutdownRequested: true,
        starting: true,
        launchHash: digest(launch),
      };
    }
    const channel = jsonChannel(socket, 10000);
    await channel.read();
    let id = 0;
    const command = async (execute) => {
      const expected = ++id;
      await channel.write({ execute, id: expected });
      while (true) {
        const r = await channel.read();
        if (r.id === expected) {
          if (r.error) throw Error("qualification_qmp_refused");
          return r.return;
        }
      }
    };
    await command("qmp_capabilities");
    if ((await command("query-uuid")).UUID !== launch.runId)
      throw Error("qualification_qemu_socket_changed");
    if (
      !(await confirm(`shutdown concord-qualification ${digest(launch)}`, {
        launch,
        process: current,
      }))
    )
      return { declined: true };
    if (
      digest(await processIdentity(started.process.pid)) !== digest(current) ||
      (await command("query-uuid")).UUID !== launch.runId
    )
      throw Error("qualification_qemu_process_changed");
    await publish(dir, "shutdown-intent.json", JSON.stringify(started));
    await command("quit");
    return { shutdownRequested: true, launchHash: digest(launch) };
  } finally {
    socket?.destroy();
    await dir.close();
  }
}
export async function launchVm(workdir, confirm) {
  const dir = await ownedDirectory(workdir),
    files = [];
  let socket;
  try {
    for (const name of ["guest.raw", "launch.json", "bundle.json"])
      files.push(await privateFile(dir, name));
    requireProtectedExecutionStorage();
    const [disk, definition, bundle] = files,
      launch = validateLaunch(
        JSON.parse(await readBounded(definition, 1048576)),
      );
    const verifySource = async () => {
      const source = await sourceManifest(
        fileURLToPath(new URL("../../", import.meta.url)),
      );
      if (
        source.dirty ||
        buildSourceHash(source.manifest) !== launch.sourceHash
      )
        throw Error("qualification_launcher_source_changed");
    };
    await verifySource();
    if (
      (await disk.stat()).size !== launch.definition.diskBytes ||
      (await hashFile(bundle)) !== launch.bundleDigest
    )
      throw Error("qualification_prepared_inputs_changed");
    // Initial disk bytes and zero extension are rehashed before approval. No
    // backing files or foreign block devices are ever passed to QEMU.
    const h = createHash("sha256"),
      b = Buffer.alloc(1024 ** 2);
    let offset = 0;
    while (offset < launch.definition.diskBytes) {
      const { bytesRead } = await disk.read(
        b,
        0,
        Math.min(b.length, launch.definition.diskBytes - offset),
        offset,
      );
      if (!bytesRead) throw Error("qualification_disk_short_read");
      if (offset < launch.imageBytes) {
        const take = Math.min(bytesRead, launch.imageBytes - offset);
        h.update(b.subarray(0, take));
        if (b.subarray(take, bytesRead).some((v) => v !== 0))
          throw Error("qualification_disk_extension_changed");
      } else if (b.subarray(0, bytesRead).some((v) => v !== 0))
        throw Error("qualification_disk_extension_changed");
      offset += bytesRead;
    }
    if (h.digest("hex") !== launch.imageDigest)
      throw Error("qualification_disk_changed");
    const args = qemuArguments(launch);
    if (
      !(await confirm(`launch concord-qualification ${digest(launch)}`, {
        launch,
        args,
      }))
    )
      return { qualified: false, declined: true };
    await verifySource();
    await publish(
      dir,
      "launch-intent.json",
      JSON.stringify({ launchHash: digest(launch), args }),
    );
    const log = await open(childPath(dir, "qemu.log"), "wx", 0o600);
    // QEMU opens the inherited read-only descriptor via procfs with write access
    // to this owned inode. It receives no path to the supplied base image.
    const child = spawn(
      "/usr/bin/python3",
      [
        "-I",
        "-S",
        fileURLToPath(new URL("./qualification-qemu.py", import.meta.url)),
        digest(launch),
        ...args,
      ],
      {
        cwd: "/",
        env: { PATH: "/usr/bin:/bin", LANG: "C", HOME: "/" },
        stdio: [
          "ignore",
          log.fd,
          log.fd,
          disk.fd,
          definition.fd,
          bundle.fd,
          dir.fd,
          "pipe",
        ],
      },
    );
    await new Promise((ok, no) => {
      child.once("spawn", ok);
      child.once("error", no);
    });
    await log.close();
    child.unref();
    socket = await trackStartup(child, {
      identity: processIdentity,
      record: (process) =>
        publish(
          dir,
          "starting.json",
          JSON.stringify({ process, launchHash: digest(launch) }),
        ),
      release: async () => child.stdio[7].end("1"),
      connect: () => connect(childPath(dir, "channel.sock"), child),
    });
    await publish(
      dir,
      "launched.json",
      JSON.stringify({
        process: await processIdentity(child.pid),
        launchHash: digest(launch),
      }),
    );
    const result = await runGuestProtocol(launch, jsonChannel(socket), {
      confirm,
      record: (name, data) => publish(dir, name, JSON.stringify(data)),
    });
    return result;
  } finally {
    socket?.destroy();
    for (const f of files) await f.close();
    await dir.close();
  }
}
