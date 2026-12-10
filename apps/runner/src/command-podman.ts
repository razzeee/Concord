import { request as httpRequest } from "node:http";
import type { Socket } from "node:net";
import { z } from "zod";
import { parseCommandJson } from "./command-json.js";

export class PodmanCommandError extends Error {
  constructor(
    readonly outcome: "not_dispatched" | "rejected" | "unknown" = "unknown",
  ) {
    super("command_podman_unavailable");
  }
}
export type PodmanRequest = {
  socket: string;
  method: "GET" | "POST" | "DELETE";
  path: string;
  body?: unknown;
  input?: Buffer | undefined;
  maxBytes?: number;
  timeoutMs?: number;
};
export type PodmanTransport = (
  request: PodmanRequest,
) => Promise<{ status: number; body: Buffer }>;

// v5.8.4/pkg/bindings/containers/attach.go: Upgrade tcp, CloseWrite and
// eight-byte big-endian multiplex headers. No HTTP success proves exec success.
export const podmanRequest: PodmanTransport = (options) =>
  new Promise((resolve, reject) => {
    let bytes: Buffer;
    try {
      if (
        !options.socket.startsWith("/") ||
        options.socket.includes("\0") ||
        !options.path.startsWith("/") ||
        /[\r\n#]/.test(options.path)
      )
        throw new Error();
      bytes = Buffer.from(
        options.body === undefined ? "" : JSON.stringify(options.body),
      );
      if (
        bytes.length > 1048576 ||
        (options.input?.length ?? 0) > 262144 ||
        (options.maxBytes !== undefined &&
          (!Number.isSafeInteger(options.maxBytes) ||
            options.maxBytes < 0 ||
            options.maxBytes > 48 * 1024 * 1024)) ||
        (options.timeoutMs !== undefined &&
          (!Number.isFinite(options.timeoutMs) ||
            options.timeoutMs <= 0 ||
            options.timeoutMs > 30000))
      )
        throw new Error();
    } catch {
      reject(new PodmanCommandError("not_dispatched"));
      return;
    }
    const limit = options.maxBytes ?? 1048576;
    let upgraded: Socket | undefined,
      settled = false,
      connected = false;
    const finish = (
      error?: PodmanCommandError,
      value?: { status: number; body: Buffer },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      upgraded?.destroy();
      request.destroy();
      if (error) reject(error);
      else resolve(value!);
    };
    const request = httpRequest({
      socketPath: options.socket,
      path: `/v5.8.4/libpod${options.path}`,
      method: options.method,
      agent: false,
      maxHeaderSize: 16384,
      headers: {
        "content-type": "application/json",
        "content-length": bytes.length,
        ...(options.input !== undefined
          ? { connection: "Upgrade", upgrade: "tcp" }
          : {}),
      },
    });
    const timer = setTimeout(
      () => finish(new PodmanCommandError()),
      options.timeoutMs ?? 10000,
    );
    request.on("socket", (socket) =>
      socket.once("connect", () => {
        connected = true;
      }),
    );
    request.on("error", () =>
      finish(new PodmanCommandError(connected ? "unknown" : "not_dispatched")),
    );
    request.on("response", (response) => {
      let size = 0;
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (
          size >
          (response.statusCode === 200 || response.statusCode === 201
            ? limit
            : 65536)
        )
          finish(new PodmanCommandError());
        else chunks.push(chunk);
      });
      response.on("error", () => finish(new PodmanCommandError()));
      response.on("end", () => {
        if (
          !response.complete ||
          options.input !== undefined ||
          ((response.statusCode ?? 0) >= 300 &&
            (response.statusCode ?? 0) < 400)
        )
          finish(new PodmanCommandError());
        else
          finish(undefined, {
            status: response.statusCode!,
            body: Buffer.concat(chunks),
          });
      });
    });
    request.on("upgrade", (response, socket, head) => {
      upgraded = socket;
      if (
        options.input === undefined ||
        response.statusCode !== 101 ||
        response.headers.upgrade?.toLowerCase() !== "tcp"
      ) {
        finish(new PodmanCommandError());
        return;
      }
      let pending: Buffer = Buffer.alloc(0),
        payload: Buffer = Buffer.alloc(0),
        written = 0,
        remaining = 0,
        channel = 0,
        frames = 0,
        stdout = 0,
        stderr = 0;
      const chunks: Buffer[] = [];
      const consume = (input: Buffer) => {
        if (settled) return;
        let offset = 0;
        while (offset < input.length) {
          if (!remaining) {
            const take = Math.min(8 - pending.length, input.length - offset);
            pending = Buffer.concat([
              pending,
              input.subarray(offset, offset + take),
            ]);
            offset += take;
            if (pending.length < 8) return;
            channel = pending[0]!;
            remaining = pending.readUInt32BE(4);
            if (
              ++frames > 65536 ||
              ![1, 2].includes(channel) ||
              pending[1] ||
              pending[2] ||
              pending[3] ||
              remaining > (channel === 1 ? limit - stdout : 65536 - stderr)
            ) {
              finish(new PodmanCommandError());
              return;
            }
            pending = Buffer.alloc(0);
            if (!remaining) continue;
            written = 0;
            if (channel === 1) {
              payload = Buffer.allocUnsafe(remaining);
              chunks.push(payload);
            }
          }
          const take = Math.min(remaining, input.length - offset);
          if (channel === 1) {
            input.copy(payload, written, offset, offset + take);
            written += take;
            stdout += take;
          } else stderr += take;
          offset += take;
          remaining -= take;
        }
      };
      socket.on("data", consume);
      socket.on("error", () => finish(new PodmanCommandError()));
      socket.on("end", () =>
        remaining || pending.length
          ? finish(new PodmanCommandError())
          : finish(undefined, { status: 101, body: Buffer.concat(chunks) }),
      );
      socket.on("close", () => {
        if (!settled) finish(new PodmanCommandError());
      });
      consume(head);
      // end() flushes stdin then shuts down SHUT_WR; the read side stays alive.
      if (!settled) socket.end(options.input);
    });
    request.end(bytes);
  });

export const imagePattern =
  /^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[0-9a-f]{64}$/;
const fullId = z.string().regex(/^[0-9a-f]{64}$/);
const labels = z
  .record(z.string().max(128), z.string().max(256))
  .nullish()
  .transform((value) => value ?? {});
const containerSchema = z.object({
  Id: fullId,
  Name: z.string().max(128),
  Image: z.string().regex(/^(sha256:)?[0-9a-f]{64}$/),
  ImageName: z.string().max(512),
  EffectiveCaps: z.array(z.string()).max(0).nullable(),
  BoundingCaps: z.array(z.string()).max(0).nullable(),
  Config: z.object({
    User: z.string(),
    Image: z.string(),
    Labels: labels,
    Cmd: z.array(z.string()).max(32),
    Entrypoint: z.array(z.string()).max(4),
    Env: z.array(z.string().max(4096)).max(64),
  }),
  State: z.object({
    Status: z.string(),
    Running: z.boolean(),
    OOMKilled: z.boolean(),
    ExitCode: z.number().int(),
  }),
  Mounts: z
    .array(
      z.object({
        Type: z.string(),
        Source: z.string(),
        Destination: z.string(),
        Options: z.array(z.string()).default([]),
        RW: z.boolean(),
        Propagation: z.string(),
      }),
    )
    .max(256),
  HostConfig: z.object({
    Privileged: z.boolean(),
    ReadonlyRootfs: z.boolean(),
    Memory: z.number(),
    MemorySwap: z.number(),
    CpuQuota: z.number(),
    CpuPeriod: z.number(),
    PidsLimit: z.number(),
    NetworkMode: z.string(),
    IpcMode: z.string(),
    PidMode: z.string(),
    UTSMode: z.string(),
    CgroupMode: z.string(),
    CapDrop: z.array(z.string()),
    SecurityOpt: z.array(z.string()),
    LogConfig: z.object({ Type: z.string() }),
    RestartPolicy: z.object({ Name: z.string() }),
    AutoRemove: z.boolean(),
    Devices: z.array(z.unknown()).nullable(),
    Tmpfs: z.record(z.string(), z.string()).nullable(),
    Ulimits: z.array(
      z.object({ Name: z.string(), Soft: z.number(), Hard: z.number() }),
    ),
  }),
});
export type PodmanContainer = z.infer<typeof containerSchema>;
function requireStaticSecurity(container: PodmanContainer) {
  // Qualified 5.8.4 inspect reports the removed default set, not the word ALL.
  const dropped = [
    "CAP_CHOWN",
    "CAP_DAC_OVERRIDE",
    "CAP_FOWNER",
    "CAP_FSETID",
    "CAP_KILL",
    "CAP_NET_BIND_SERVICE",
    "CAP_SETFCAP",
    "CAP_SETGID",
    "CAP_SETPCAP",
    "CAP_SETUID",
    "CAP_SYS_CHROOT",
  ];
  // v5.8.4/libpod/container_inspect.go copies nil OCI capability slices as null.
  // Null alone is not proof: the complete qualified drop set is mandatory.
  if (
    container.EffectiveCaps?.length ||
    container.BoundingCaps?.length ||
    JSON.stringify([...container.HostConfig.CapDrop].sort()) !==
      JSON.stringify(dropped) ||
    JSON.stringify(container.HostConfig.SecurityOpt) !==
      '["no-new-privileges"]' ||
    container.HostConfig.Privileged ||
    !container.HostConfig.ReadonlyRootfs ||
    container.Config.User !== "1000:1000"
  )
    throw new PodmanCommandError();
}
export type SandboxSpec = {
  name: string;
  image: string;
  slot?: string;
  sources: { kind: "code" | "context"; path: string }[];
  labels: Record<string, string>;
  mode?: "serve" | "clean" | "probe" | "identity";
  projectId?: number;
  filesystemUuid?: string;
};
const identifier = (name: string) => {
  if (
    !/^(?:[0-9a-f]{64}|concord-(?:command|maintenance|probe|pool)-[a-zA-Z0-9-]+)$/.test(
      name,
    )
  )
    throw new PodmanCommandError("not_dispatched");
  return encodeURIComponent(name);
};
const parsed = <T>(schema: z.ZodType<T>, bytes: Buffer): T => {
  try {
    return schema.parse(parseCommandJson(bytes.toString("utf8")));
  } catch {
    throw new PodmanCommandError();
  }
};

export function createCommandPodman(
  socket: string,
  transport: PodmanTransport = podmanRequest,
) {
  if (!/^\/run\/user\/[1-9][0-9]*\/podman\/podman\.sock$/.test(socket))
    throw new PodmanCommandError("not_dispatched");
  const call = async (
    method: PodmanRequest["method"],
    path: string,
    body?: unknown,
    timeoutMs = 10000,
  ) => transport({ socket, method, path, body, timeoutMs });
  const requireStatus = (
    result: { status: number; body: Buffer },
    status: number,
  ) => {
    if (result.status !== status) throw new PodmanCommandError();
    return result.body;
  };
  const client = {
    identity: async () => {
      const info = parsed(
        z.object({
          version: z.object({ Version: z.literal("5.8.4") }),
          store: z.object({
            runRoot: z.literal(`/run/user/${socket.split("/")[3]}/containers`),
          }),
          host: z.object({
            security: z.object({ rootless: z.literal(true) }),
            cgroupManager: z.literal("systemd"),
            cgroupVersion: z.literal("v2"),
            ociRuntime: z.object({
              name: z.literal("crun"),
              version: z.string().regex(/^crun version 1\.28(?:\n|$)/),
            }),
          }),
        }),
        requireStatus(await call("GET", "/info"), 200),
      );
      return {
        engineKind: "rootless-podman" as const,
        version: info.version.Version,
        runtime: "crun-1.28" as const,
      };
    },
    image: async (image: string, timeoutMs = 10000) => {
      if (!imagePattern.test(image))
        throw new PodmanCommandError("not_dispatched");
      const value = parsed(
        z.object({
          Id: z.string().regex(/^(sha256:)?[0-9a-f]{64}$/),
          RepoDigests: z.array(z.string()),
          Config: z.object({
            Labels: labels,
            Volumes: z.record(z.string(), z.unknown()).nullish(),
          }),
        }),
        requireStatus(
          await call(
            "GET",
            `/images/${encodeURIComponent(image)}/json`,
            undefined,
            timeoutMs,
          ),
          200,
        ),
      );
      if (
        !value.RepoDigests.includes(image) ||
        value.Config.Labels["concord.supervisor"] !== "command-supervisor-v1" ||
        value.Config.Labels["concord.attestation"] !==
          "command-attestation-v2" ||
        Object.keys(value.Config.Volumes ?? {}).length
      )
        throw new PodmanCommandError();
      return value.Id.replace(/^sha256:/, "");
    },
    inspect: async (
      name: string,
      timeoutMs = 10000,
    ): Promise<PodmanContainer | null> => {
      const result = await call(
        "GET",
        `/containers/${identifier(name)}/json`,
        undefined,
        timeoutMs,
      );
      if (result.status === 404) {
        // v5.8.4 handlers/utils/errors.go ContainerNotFound. Absence is not no-start proof.
        const error = parsed(
          z.object({
            cause: z.literal("no such container"),
            message: z.string().max(65536),
            response: z.literal(404),
          }),
          result.body,
        );
        if (error.cause === "no such container") return null;
      }
      const value = parsed(containerSchema, requireStatus(result, 200));
      if (
        fullId.safeParse(name).success ? value.Id !== name : value.Name !== name
      )
        throw new PodmanCommandError();
      value.Image = value.Image.replace(/^sha256:/, "");
      return value;
    },
    list: async (pool: string) => {
      if (!z.string().uuid().safeParse(pool).success)
        throw new PodmanCommandError("not_dispatched");
      const filter = encodeURIComponent(
        JSON.stringify({ label: [`concord.pool=${pool}`] }),
      );
      const rows = parsed(
        z
          .array(
            z.object({
              Id: fullId,
              Names: z.array(z.string()).length(1),
              Labels: labels,
            }),
          )
          .max(1024),
        requireStatus(
          await call("GET", `/containers/json?all=true&filters=${filter}`),
          200,
        ),
      );
      for (const row of rows)
        if (
          row.Labels["concord.pool"] !== pool ||
          !row.Names[0]!.startsWith("concord-")
        )
          throw new PodmanCommandError();
      return rows.map((row) => ({ id: row.Id, name: row.Names[0]! }));
    },
    create: async (spec: SandboxSpec) => {
      const deadline = Date.now() + 30000;
      identifier(spec.name);
      if (
        spec.mode !== undefined &&
        !["serve", "clean", "probe", "identity"].includes(spec.mode)
      )
        throw new PodmanCommandError("not_dispatched");
      const path = (value: string) =>
        /^\/[a-zA-Z0-9_./-]+$/.test(value) &&
        !value
          .split("/")
          .slice(1)
          .some((part) => !part || part === "." || part === "..");
      if (
        !imagePattern.test(spec.image) ||
        (spec.mode === "identity"
          ? spec.slot || spec.sources.length
          : !spec.slot ||
            !path(spec.slot) ||
            !Number.isSafeInteger(spec.projectId) ||
            spec.projectId! <= 0 ||
            !z.string().uuid().safeParse(spec.filesystemUuid).success) ||
        spec.sources.length > 2 ||
        new Set(spec.sources.map((s) => s.kind)).size !== spec.sources.length ||
        spec.sources.some(
          (s) => !["code", "context"].includes(s.kind) || !path(s.path),
        ) ||
        Object.entries(spec.labels).some(
          ([key, value]) =>
            !/^concord\.[a-z]+$/.test(key) || !/^[a-zA-Z0-9:.-]+$/.test(value),
        )
      )
        throw new PodmanCommandError("not_dispatched");
      const image = await client.image(spec.image).catch(() => {
        throw new PodmanCommandError("not_dispatched");
      });
      const mounts = [
        ...(spec.slot
          ? [
              {
                type: "bind",
                source: spec.slot,
                destination: "/workspace",
                options: ["rbind", "rprivate", "rw"],
              },
            ]
          : []),
        ...spec.sources.map((s) => ({
          type: "none",
          source: s.path,
          destination: `/inputs/${s.kind}`,
          options: ["rbind", "rprivate", "rro"],
        })),
      ];
      const command = [
        spec.mode ?? "serve",
        ...(spec.mode === "identity"
          ? []
          : [String(spec.projectId), spec.filesystemUuid!]),
      ];
      const body = {
        name: spec.name,
        image,
        entrypoint: ["/usr/local/bin/concord-supervisor"],
        command,
        user: "1000:1000",
        labels: spec.labels,
        env: {
          PATH: "/usr/local/bin:/usr/bin:/bin",
          HOME: "/nonexistent",
          LANG: "C",
        },
        env_host: false,
        httpproxy: false,
        unsetenvall: true,
        privileged: false,
        cap_drop: ["ALL"],
        cap_add: [],
        no_new_privileges: true,
        read_only_filesystem: true,
        read_write_tmpfs: false,
        restart_policy: "no",
        remove: false,
        netns: { nsmode: "none" },
        ipcns: { nsmode: "none" },
        pidns: { nsmode: "private" },
        utsns: { nsmode: "private" },
        cgroupns: { nsmode: "private" },
        // Rootless host userns is the service's subordinate mapping, not the initial host namespace.
        userns: { nsmode: "host" },
        rootfs_propagation: "private",
        groups: [],
        devices: [],
        volumes: [],
        secrets: [],
        manage_password: false,
        init: false,
        terminal: false,
        stdin: false,
        seccomp_policy: "default",
        healthconfig: { Test: ["NONE"] },
        oci_runtime: "crun",
        systemd: "false",
        image_volume_mode: "ignore",
        use_image_hosts: true,
        use_image_hostname: true,
        use_image_resolve_conf: true,
        log_configuration: { driver: "none" },
        r_limits: [{ type: "core", hard: 0, soft: 0 }],
        resource_limits: {
          memory: { limit: 536870912, swap: 536870912 },
          cpu: { quota: 100000, period: 100000 },
          pids: { limit: 128 },
        },
        mounts,
      };
      // No remote rejection allowlist: ExecuteCreate also returns 500 after allocation.
      // v5.8.4/pkg/api/handlers/libpod/containers_create.go. Unknown is durable.
      const result = parsed(
        z.object({ Id: fullId, Warnings: z.array(z.string()).max(32) }),
        requireStatus(
          await call("POST", "/containers/create", body, deadline - Date.now()),
          201,
        ),
      );
      const container = await client
        .inspect(result.Id, deadline - Date.now())
        .catch(() => {
          throw new PodmanCommandError();
        });
      const host = container?.HostConfig;
      if (container) requireStaticSecurity(container);
      if (host)
        host.Ulimits = host.Ulimits.map((limit) => ({
          ...limit,
          Name: limit.Name.replace(/^RLIMIT_/, "").toLowerCase(),
        }));
      if (
        container &&
        JSON.stringify([...container.Config.Env].sort()) !==
          JSON.stringify(
            Object.entries(body.env)
              .map(([key, value]) => `${key}=${value}`)
              .sort(),
          )
      )
        throw new PodmanCommandError();
      if (
        !container ||
        container.Name !== spec.name ||
        container.Image !== image ||
        JSON.stringify(container.Config.Cmd) !== JSON.stringify(command) ||
        JSON.stringify(container.Config.Entrypoint) !==
          JSON.stringify(body.entrypoint) ||
        container.Config.User !== body.user ||
        Object.entries(spec.labels).some(
          ([key, value]) => container.Config.Labels[key] !== value,
        ) ||
        !host ||
        host.Privileged ||
        !host.ReadonlyRootfs ||
        host.Memory !== 536870912 ||
        host.MemorySwap !== 536870912 ||
        host.CpuQuota !== 100000 ||
        host.CpuPeriod !== 100000 ||
        host.PidsLimit !== 128 ||
        host.NetworkMode !== "none" ||
        host.IpcMode !== "none" ||
        host.PidMode !== "private" ||
        host.UTSMode !== "private" ||
        host.CgroupMode !== "private" ||
        host.LogConfig.Type !== "none" ||
        !["no", ""].includes(host.RestartPolicy.Name) ||
        host.AutoRemove ||
        (host.Devices?.length ?? 0) ||
        Object.keys(host.Tmpfs ?? {}).length ||
        !host.SecurityOpt.includes("no-new-privileges") ||
        !host.Ulimits.some(
          (r) => r.Name === "core" && r.Hard === 0 && r.Soft === 0,
        ) ||
        container.Mounts.length !== mounts.length ||
        mounts.some(
          (expected) =>
            !container.Mounts.some(
              (actual) =>
                actual.Source === expected.source &&
                actual.Destination === expected.destination &&
                actual.Type === "bind" &&
                actual.Propagation === "rprivate" &&
                (expected.destination === "/workspace"
                  ? actual.RW
                  : actual.Options.includes("rro")),
            ),
        )
      )
        throw new PodmanCommandError();
      return result.Id;
    },
    start: async (name: string) => {
      const deadline = Date.now() + 30000;
      const container = await client.inspect(name);
      if (!container || !container.Config.Labels["concord.pool"])
        throw new PodmanCommandError();
      requireStaticSecurity(container);
      requireStatus(
        await call(
          "POST",
          `/containers/${container.Id}/start`,
          undefined,
          deadline - Date.now(),
        ),
        204,
      );
    },
    remove: async (name: string) => {
      const deadline = Date.now() + 30000;
      const container = await client.inspect(name);
      if (!container || !container.Config.Labels["concord.pool"])
        throw new PodmanCommandError();
      requireStatus(
        await call(
          "DELETE",
          `/containers/${container.Id}?force=true&timeout=0`,
          undefined,
          deadline - Date.now(),
        ),
        200,
      );
      if (await client.inspect(container.Id, deadline - Date.now()))
        throw new PodmanCommandError();
    },
    control: async (
      name: string,
      input: Record<string, unknown>,
      maxBytes = 65536,
    ) => {
      const deadline = Date.now() + 10000;
      const container = await client.inspect(name);
      if (
        !container ||
        !container.Config.Labels["concord.pool"] ||
        !container.State.Running
      )
        throw new PodmanCommandError();
      const bytes = Buffer.from(JSON.stringify(input));
      if (bytes.length > 262144) throw new PodmanCommandError("not_dispatched");
      const exec = parsed(
        z.object({ Id: fullId }),
        requireStatus(
          await call(
            "POST",
            `/containers/${container.Id}/exec`,
            {
              Cmd: ["/usr/local/bin/concord-supervisor", "control"],
              User: "1001:1001",
              Tty: false,
              Privileged: false,
              AttachStdin: true,
              AttachStdout: true,
              AttachStderr: true,
              Env: [
                "PATH=/usr/local/bin:/usr/bin:/bin",
                "HOME=/nonexistent",
                "LANG=C",
              ],
            },
            deadline - Date.now(),
          ),
          201,
        ),
      );
      if (Date.now() >= deadline) throw new PodmanCommandError();
      const attached = await transport({
        socket,
        method: "POST",
        path: `/exec/${exec.Id}/start`,
        body: { Detach: false, Tty: false },
        input: bytes,
        maxBytes,
        timeoutMs: deadline - Date.now(),
      });
      if (Date.now() >= deadline || attached.status !== 101)
        throw new PodmanCommandError();
      const status = parsed(
        z.object({
          ID: fullId,
          ContainerID: fullId,
          Running: z.literal(false),
          ExitCode: z.literal(0),
          ProcessConfig: z.object({
            user: z.literal("1001:1001"),
            tty: z.literal(false),
            privileged: z.literal(false),
          }),
        }),
        requireStatus(
          await call(
            "GET",
            `/exec/${exec.Id}/json`,
            undefined,
            deadline - Date.now(),
          ),
          200,
        ),
      );
      if (status.ID !== exec.Id || status.ContainerID !== container.Id)
        throw new PodmanCommandError();
      return attached.body;
    },
  };
  return client;
}
export type CommandPodman = ReturnType<typeof createCommandPodman>;
