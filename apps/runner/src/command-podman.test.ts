import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createCommandPodman, podmanRequest } from "./command-podman.js";
import { podmanContainerFixture } from "./command-runtime-fixtures.js";

test.each(["seccomp=unconfined", "label=disable", "empty-drop", "null-caps"])(
  "rejects %s before any maintenance/probe start",
  async (fault) => {
    const name = `concord-probe-${crypto.randomUUID()}`;
    const container = podmanContainerFixture({
      name,
      image: `example/command@sha256:${"a".repeat(64)}`,
      sources: [],
      labels: { "concord.pool": crypto.randomUUID() },
    });
    container.HostConfig.CapDrop = [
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
    if (fault === "empty-drop") container.HostConfig.CapDrop = [];
    else if (fault === "null-caps") {
      container.EffectiveCaps = null;
      container.BoundingCaps = null;
      container.HostConfig.CapDrop = [];
    } else container.HostConfig.SecurityOpt.push(fault);
    let starts = 0;
    const client = createCommandPodman(
      "/run/user/1234/podman/podman.sock",
      async (request) => {
        if (request.method === "POST") {
          starts++;
          return { status: 204, body: Buffer.alloc(0) };
        }
        return { status: 200, body: Buffer.from(JSON.stringify(container)) };
      },
    );
    await expect(client.start(name)).rejects.toThrow(
      "command_podman_unavailable",
    );
    expect(starts).toBe(0);
  },
);

test("accepts measured null capability slices only alongside the complete qualified drop set", async () => {
  const name = `concord-probe-${crypto.randomUUID()}`;
  const container = podmanContainerFixture({
    name,
    image: `example/command@sha256:${"a".repeat(64)}`,
    sources: [],
    labels: { "concord.pool": crypto.randomUUID() },
  });
  container.EffectiveCaps = null;
  container.BoundingCaps = null;
  container.HostConfig.CapDrop = [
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
  const starts: string[] = [];
  const client = createCommandPodman(
    "/run/user/1234/podman/podman.sock",
    async (request) => {
      if (request.method === "POST") {
        starts.push(request.path);
        return { status: 204, body: Buffer.alloc(0) };
      }
      return { status: 200, body: Buffer.from(JSON.stringify(container)) };
    },
  );
  await expect(client.start(name)).resolves.toBeUndefined();
  expect(starts).toEqual([`/containers/${container.Id}/start`]);
});

test("native adapter refuses unqualified engines and unpinned images before creation", async () => {
  const calls: string[] = [];
  const client = createCommandPodman(
    "/run/user/1234/podman/podman.sock",
    async (request) => {
      calls.push(request.path);
      return {
        status: 200,
        body: Buffer.from(
          JSON.stringify({ version: { Version: "5.8.3" }, host: {} }),
        ),
      };
    },
  );
  await expect(client.identity()).rejects.toThrow("command_podman_unavailable");
  await expect(client.image("node:22")).rejects.toThrow(
    "command_podman_unavailable",
  );
  expect(calls).toEqual(["/info"]);
  expect(() => createCommandPodman("tcp://localhost:1234")).toThrow();
});

test("older images without protected maintenance setup are rejected before allocation", async () => {
  const image = `example/old@sha256:${"a".repeat(64)}`;
  const calls: string[] = [];
  const client = createCommandPodman(
    "/run/user/1234/podman/podman.sock",
    async (request) => {
      calls.push(request.path);
      return {
        status: 200,
        body: Buffer.from(
          JSON.stringify({
            Id: "b".repeat(64),
            RepoDigests: [image],
            Config: {
              Labels: {
                "concord.supervisor": "command-supervisor-v1",
                "concord.attestation": "command-attestation-v1",
              },
              Volumes: null,
            },
          }),
        ),
      };
    },
  );
  await expect(
    client.create({
      name: `concord-probe-${crypto.randomUUID()}`,
      image,
      mode: "identity",
      sources: [],
      labels: { "concord.pool": crypto.randomUUID() },
    }),
  ).rejects.toMatchObject({ outcome: "not_dispatched" });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatch(/^\/images\//);
});

test.each([400, 404, 409, 500, 503])(
  "HTTP %s cannot erase uncertain allocation history",
  async (status) => {
    const image = `example/command@sha256:${"a".repeat(64)}`;
    const requests: unknown[] = [];
    const client = createCommandPodman(
      "/run/user/1234/podman/podman.sock",
      async (request) => {
        if (request.path.startsWith("/images/"))
          return {
            status: 200,
            body: Buffer.from(
              JSON.stringify({
                Id: "b".repeat(64),
                RepoDigests: [image],
                Config: {
                  Labels: {
                    "concord.supervisor": "command-supervisor-v1",
                    "concord.attestation": "command-attestation-v2",
                  },
                  Volumes: null,
                },
              }),
            ),
          };
        requests.push(request);
        return {
          status,
          body: Buffer.from(
            '{"cause":"private diagnostic","message":"secret","response":500}',
          ),
        };
      },
    );
    await expect(
      client.create({
        name: `concord-probe-${crypto.randomUUID()}`,
        image,
        mode: "identity",
        sources: [],
        labels: { "concord.pool": crypto.randomUUID() },
      }),
    ).rejects.toMatchObject({
      outcome: "unknown",
      message: "command_podman_unavailable",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/containers/create",
      body: {
        image: "b".repeat(64),
        user: "1000:1000",
        cap_drop: ["ALL"],
        cap_add: [],
        no_new_privileges: true,
        privileged: false,
        read_only_filesystem: true,
        read_write_tmpfs: false,
        env_host: false,
        httpproxy: false,
        unsetenvall: true,
        netns: { nsmode: "none" },
        ipcns: { nsmode: "none" },
        mounts: [],
        resource_limits: {
          memory: { limit: 536870912, swap: 536870912 },
          cpu: { quota: 100000, period: 100000 },
          pids: { limit: 128 },
        },
      },
    });
  },
);

test.each([302, 200])(
  "transport rejects redirects and oversized JSON before interpretation, status %s",
  async (status) => {
    const root = await mkdtemp(join(tmpdir(), "podman-client-"));
    let count = 0;
    const server = createServer((_request, response) => {
      count++;
      response.writeHead(status, { location: "http://127.0.0.1:1/forbidden" });
      response.end("x".repeat(status === 200 ? 1048577 : 0));
    });
    await new Promise<void>((resolve) =>
      server.listen(join(root, "api.sock"), resolve),
    );
    try {
      await expect(
        podmanRequest({
          socket: join(root, "api.sock"),
          method: "GET",
          path: "/info",
        }),
      ).rejects.toMatchObject({ outcome: "unknown" });
      expect(count).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("native attach half-closes stdin and retains fragmented binary stdout after EOF", async () => {
  const root = await mkdtemp(join(tmpdir(), "podman-client-"));
  const server = createServer();
  let received = Buffer.alloc(0);
  server.on("upgrade", (request, socket, head) => {
    expect(request.url).toBe("/v5.8.4/libpod/exec/session/start");
    const requestChunks: Buffer[] = [];
    request.on("data", (bytes: Buffer) => {
      requestChunks.push(bytes);
    });
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n",
    );
    received = head;
    socket.on("data", (bytes) => {
      received = Buffer.concat([received, bytes]);
    });
    socket.on("end", () => {
      received = Buffer.concat([...requestChunks, received]);
      const header = Buffer.from([1, 0, 0, 0, 0, 0, 0, 3]);
      socket.write(header.subarray(0, 3));
      socket.write(header.subarray(3));
      socket.end(Buffer.from([0, 255, 42]));
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(join(root, "api.sock"), resolve),
  );
  try {
    const result = await podmanRequest({
      socket: join(root, "api.sock"),
      method: "POST",
      path: "/exec/session/start",
      body: { Detach: false, Tty: false },
      input: Buffer.from("secret"),
      maxBytes: 3,
      timeoutMs: 1000,
    });
    expect(result.body).toEqual(Buffer.from([0, 255, 42]));
    expect(received.toString()).toBe('{"Detach":false,"Tty":false}secret');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  Buffer.from([1, 0, 0]),
  Buffer.from([1, 0, 0, 0, 255, 255, 255, 255]),
  Buffer.from([3, 0, 0, 0, 0, 0, 0, 0]),
])("rejects incomplete, oversized and error frames", async (frame) => {
  const root = await mkdtemp(join(tmpdir(), "podman-client-"));
  const server = createServer();
  server.on("upgrade", (_request, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n",
    );
    socket.on("data", () => {});
    socket.on("end", () => socket.end(frame));
  });
  await new Promise<void>((resolve) =>
    server.listen(join(root, "api.sock"), resolve),
  );
  try {
    await expect(
      podmanRequest({
        socket: join(root, "api.sock"),
        method: "POST",
        path: "/exec/session/start",
        body: {},
        input: Buffer.alloc(0),
        maxBytes: 65536,
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({
      outcome: "unknown",
      message: "command_podman_unavailable",
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
