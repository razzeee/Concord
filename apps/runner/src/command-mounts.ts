import { open, lstat, realpath } from "node:fs/promises";
import { posix } from "node:path";
import { z } from "zod";

const path = z.string().startsWith("/").max(4096);
const options = z.array(z.string().max(128)).max(32);
export const mountSchema = z
  .object({
    id: z.number().int().nonnegative(),
    parent: z.number().int().nonnegative(),
    device: z.string().regex(/^[0-9]+:[0-9]+$/),
    root: z.string().max(4096),
    destination: path,
    options,
    propagation: options,
    filesystem: z.string().max(128),
    source: z.string().max(4096),
    superOptions: z.array(z.string().max(4096)).max(32),
  })
  .strict();
export type MountRecord = z.infer<typeof mountSchema>;
export const fileIdentitySchema = z
  .object({
    device: z.string().regex(/^[0-9]{1,20}$/),
    inode: z.string().regex(/^[0-9]{1,20}$/),
  })
  .strict();
export const bindIdentitySchema = z
  .object({
    destination: path,
    root: path,
    device: z.string().regex(/^[0-9]+:[0-9]+$/),
    filesystem: z.string().max(128),
    source: z.string().max(4096),
    parentDestination: path,
    identity: fileIdentitySchema,
  })
  .strict();
export type BindIdentity = z.infer<typeof bindIdentitySchema>;
export async function fileIdentity(path: string) {
  const value = await lstat(path, { bigint: true });
  if (value.isSymbolicLink()) throw Error("command_mount_identity_invalid");
  return { device: value.dev.toString(), inode: value.ino.toString() };
}
export async function readMountTable() {
  const file = await open("/proc/self/mountinfo", "r");
  try {
    const bytes = Buffer.alloc(1048577);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        size,
        bytes.length - size,
        null,
      );
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > 1048576) throw Error("command_mount_table_large");
    return parseMountTable(bytes.subarray(0, size).toString());
  } finally {
    await file.close();
  }
}
export function parseMountTable(text: string): MountRecord[] {
  if (Buffer.byteLength(text) > 1048576)
    throw Error("command_mount_table_large");
  const unescape = (value: string) =>
    value.replace(
      /\\(040|011|012|134)/g,
      (_, code: string) =>
        ({ "040": " ", "011": "\t", "012": "\n", "134": "\\" })[code]!,
    );
  return text
    .trim()
    .split("\n")
    .map((line) => {
      const parts = line.split(" - ");
      if (parts.length !== 2) throw Error("command_mount_table_invalid");
      const a = parts[0]!.split(" "),
        b = parts[1]!.split(" ");
      if (a.length < 6 || b.length !== 3)
        throw Error("command_mount_table_invalid");
      return mountSchema.parse({
        id: Number(a[0]),
        parent: Number(a[1]),
        device: a[2],
        root: unescape(a[3]!),
        destination: unescape(a[4]!),
        options: a[5]!.split(","),
        propagation: a.slice(6),
        filesystem: b[0],
        source: unescape(b[1]!),
        superOptions: b[2]!.split(","),
      });
    });
}
function covering(table: MountRecord[], path: string) {
  const found = table
    .filter(
      (m) =>
        path === m.destination ||
        path.startsWith(m.destination === "/" ? "/" : `${m.destination}/`),
    )
    .sort((a, b) => b.destination.length - a.destination.length);
  if (!found[0] || found[1]?.destination === found[0].destination)
    throw Error("command_mount_identity_invalid");
  return found[0];
}
export function filesystemOrigin(table: MountRecord[], path: string) {
  const mount = covering(table, path);
  return {
    device: mount.device,
    filesystem: mount.filesystem,
    source: mount.source,
    root: posix.join(mount.root, posix.relative(mount.destination, path)),
  };
}
export async function captureBindMounts(
  table: MountRecord[],
  source: string,
  destination: string,
): Promise<BindIdentity[]> {
  if (
    (await realpath(source)) !== source ||
    !(await lstat(source)).isDirectory()
  )
    throw Error("command_mount_identity_invalid");
  const root = covering(table, source);
  const children = table.filter((m) => m.destination.startsWith(`${source}/`));
  if (
    children.length > 128 ||
    new Set(children.map((m) => m.destination)).size !== children.length
  )
    throw Error("command_mount_identity_invalid");
  for (const child of children) {
    let current = child,
      remaining = table.length;
    while (current.id !== root.id) {
      const parent = table.find((m) => m.id === current.parent);
      if (!parent || --remaining === 0)
        throw Error("command_mount_parent_invalid");
      current = parent;
    }
  }
  const bindings = await Promise.all(
    [source, ...children.map((m) => m.destination)].map(async (path) => ({
      destination: posix.join(destination, posix.relative(source, path)),
      ...filesystemOrigin(table, path),
      parentDestination: "/",
      identity: await fileIdentity(path),
    })),
  );
  for (const binding of bindings)
    binding.parentDestination =
      bindings
        .filter((m) => binding.destination.startsWith(`${m.destination}/`))
        .sort((a, b) => b.destination.length - a.destination.length)[0]
        ?.destination ?? "/";
  return bindings;
}

export const requiredPseudo = [
  "/proc",
  "/sys",
  "/sys/fs/cgroup",
  "/dev",
  "/dev/pts",
  "/dev/mqueue",
  "/dev/null",
  "/dev/zero",
  "/dev/full",
  "/dev/random",
  "/dev/urandom",
  "/dev/tty",
  "/proc/bus",
  "/proc/fs",
  "/proc/irq",
  "/proc/sys",
  "/proc/sysrq-trigger",
  "/proc/kcore",
  "/proc/keys",
  "/proc/timer_list",
  "/proc/interrupts",
  "/proc/acpi",
  "/proc/asound",
  "/proc/scsi",
  "/sys/firmware",
  "/sys/devices/virtual/powercap",
  "/sys/fs/selinux",
];
export function validateMountInventory(
  mounts: MountRecord[],
  bindings: BindIdentity[],
  containerEnv: {
    root: string;
    device: string;
    filesystem: string;
    source: string;
  },
) {
  const fail = () => {
    throw Error("command_mount_inventory_invalid");
  };
  if (
    mounts.length > 256 ||
    new Set(mounts.map((m) => m.id)).size !== mounts.length
  )
    fail();
  // The qualified crun profile can stack its identical powercap mask twice.
  // Both records are still checked; data mounts never permit duplicate paths.
  for (const m of mounts) {
    const count = mounts.filter((n) => n.destination === m.destination).length;
    if (
      count > 1 &&
      (m.destination !== "/sys/devices/virtual/powercap" || count !== 2)
    )
      fail();
  }
  const byPath = new Map(mounts.map((m) => [m.destination, m]));
  for (const name of [
    "/",
    ...requiredPseudo,
    "/run/.containerenv",
    ...bindings.map((m) => m.destination),
  ])
    if (!byPath.has(name)) fail();
  const has = (m: MountRecord, ...flags: string[]) =>
    flags.every((flag) => m.options.includes(flag));
  for (const m of mounts) {
    if (m.propagation.length) fail();
    if (m.destination !== "/") {
      const parent = mounts.find((p) => p.id === m.parent);
      const nearest = mounts
        .filter(
          (p) =>
            p.destination !== m.destination &&
            m.destination.startsWith(
              `${p.destination === "/" ? "" : p.destination}/`,
            ),
        )
        .sort((a, b) => b.destination.length - a.destination.length)[0];
      if (
        !parent ||
        !nearest ||
        (parent.destination !== nearest.destination &&
          !(
            m.destination === "/sys/devices/virtual/powercap" &&
            parent.destination === m.destination
          ))
      )
        fail();
    }
    const binding = bindings.find((b) => b.destination === m.destination);
    if (binding) {
      if (
        m.destination !== "/workspace" &&
        !/^\/inputs\/(code|context)(\/|$)/.test(m.destination)
      )
        fail();
      if (
        ["root", "device", "filesystem", "source"].some(
          (key) =>
            m[key as keyof MountRecord] !== binding[key as keyof BindIdentity],
        ) ||
        mounts.find((parent) => parent.id === m.parent)?.destination !==
          binding.parentDestination ||
        !has(m, m.destination === "/workspace" ? "rw" : "ro")
      )
        fail();
      continue;
    }
    if (m.destination === "/") {
      if (
        !["overlay", "fuse-overlayfs"].includes(m.filesystem) ||
        m.root !== "/" ||
        !has(m, "ro")
      )
        fail();
      continue;
    }
    if (m.destination === "/run/.containerenv") {
      if (
        ["root", "device", "filesystem", "source"].some(
          (key) =>
            m[key as keyof MountRecord] !==
            containerEnv[key as keyof typeof containerEnv],
        ) ||
        !has(m, "ro", "nosuid", "nodev", "noexec")
      )
        fail();
      continue;
    }
    const pseudo: Record<string, [string, string, string[]]> = {
      "/proc": ["proc", "proc", ["rw", "nosuid", "nodev", "noexec"]],
      "/sys": ["sysfs", "sysfs", ["ro", "nosuid", "nodev", "noexec"]],
      "/dev": ["tmpfs", "tmpfs", ["ro", "nosuid"]],
      "/dev/pts": ["devpts", "devpts", ["rw", "nosuid", "noexec"]],
      "/dev/mqueue": ["mqueue", "mqueue", ["rw", "nosuid", "nodev", "noexec"]],
    };
    const policy = pseudo[m.destination];
    if (policy) {
      if (
        m.filesystem !== policy[0] ||
        m.source !== policy[1] ||
        m.root !== "/" ||
        !has(m, ...policy[2])
      )
        fail();
      continue;
    }
    if (m.destination === "/sys/fs/cgroup") {
      if (
        m.filesystem !== "cgroup2" ||
        !["cgroup", "cgroup2"].includes(m.source) ||
        m.root !== "/" ||
        !has(m, "ro", "nosuid", "nodev", "noexec")
      )
        fail();
      continue;
    }
    if (
      [
        "/proc/bus",
        "/proc/fs",
        "/proc/irq",
        "/proc/sys",
        "/proc/sysrq-trigger",
        "/proc/asound",
      ].includes(m.destination)
    ) {
      if (
        m.filesystem !== "proc" ||
        m.source !== "proc" ||
        m.device !== byPath.get("/proc")!.device ||
        m.root !== m.destination.slice(5) ||
        !has(m, "ro", "nosuid", "nodev", "noexec")
      )
        fail();
      continue;
    }
    if (
      [
        "/dev/null",
        "/dev/zero",
        "/dev/full",
        "/dev/random",
        "/dev/urandom",
        "/dev/tty",
      ].includes(m.destination)
    ) {
      if (
        !["tmpfs", "devtmpfs"].includes(m.filesystem) ||
        !["tmpfs", "devtmpfs"].includes(m.source) ||
        !has(m, "nosuid") ||
        ![m.destination, m.destination.slice(4)].includes(m.root)
      )
        fail();
      continue;
    }
    if (
      [
        "/proc/kcore",
        "/proc/keys",
        "/proc/latency_stats",
        "/proc/timer_list",
        "/proc/timer_stats",
        "/proc/sched_debug",
        "/proc/interrupts",
      ].includes(m.destination)
    ) {
      const nullMount = byPath.get("/dev/null")!;
      if (
        ["root", "device", "filesystem", "source"].some(
          (key) =>
            m[key as keyof MountRecord] !== nullMount[key as keyof MountRecord],
        )
      )
        fail();
      continue;
    }
    if (
      [
        "/proc/acpi",
        "/proc/scsi",
        "/sys/firmware",
        "/sys/devices/virtual/powercap",
        "/sys/fs/selinux",
      ].includes(m.destination)
    ) {
      const base = containerEnv.root.replace(
        /\/containers\/overlay-containers\/[0-9a-f]{64}\/userdata\/\.containerenv$/,
        "",
      );
      if (
        m.filesystem !== containerEnv.filesystem ||
        m.source !== containerEnv.source ||
        m.device !== containerEnv.device ||
        m.root !== `${base}/crun/.empty-directory` ||
        !has(m, "ro", "nosuid", "nodev")
      )
        fail();
      continue;
    }
    fail();
  }
}
