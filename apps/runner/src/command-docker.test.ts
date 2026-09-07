import { expect, test, vi } from "vitest";
import { createCommandDocker, dockerFailure, type DockerRun } from "./command-docker.js";

test("only definitive create rejection is settled; transport errors and timeouts remain ambiguous", () => {
  expect(dockerFailure(["container", "create"], "Error response from daemon: invalid mount config for type bind: source does not exist", false).outcome).toBe("rejected");
  expect(dockerFailure(["container", "create"], "Error response from daemon: invalid mount config for type bind: source does not exist", true).outcome).toBe("unknown");
  expect(dockerFailure(["container", "create"], "unexpected EOF", false).outcome).toBe("unknown");
  expect(dockerFailure(["container", "create"], "Error response from daemon: internal server error", false).outcome).toBe("unknown");
});

test("Docker uses only the explicit rootless socket and rejects rootful identity", async () => {
  const run = vi.fn<DockerRun>(async () => Buffer.from(JSON.stringify({ ID: "daemon", SecurityOptions: ["name=rootless"], CgroupDriver: "systemd", CgroupVersion: "2" })));
  const docker = createCommandDocker("/run/user/1234/docker.sock", run);
  expect((await docker.identity()).ID).toBe("daemon");
  expect(run.mock.calls[0]?.[0]).toEqual(["--host", "unix:///run/user/1234/docker.sock", "info", "--format", "{{json .}}"]);
  run.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ID: "rootful", SecurityOptions: [], CgroupDriver: "systemd", CgroupVersion: "2" })));
  await expect(docker.identity()).rejects.toThrow("command_docker_not_rootless");
  expect(() => createCommandDocker("/var/run/docker.sock", run)).toThrow();
  expect(() => createCommandDocker("tcp://localhost:2375", run)).toThrow();
});

test("the daemon's pool identity refuses a replacement or lost private journal", async () => {
  const pool = "11111111-1111-4111-8111-111111111111";
  const run = vi.fn<DockerRun>(async (args) => args.includes("ls") ? Buffer.from("c".repeat(64)) : Buffer.from(JSON.stringify([{ Id: "c".repeat(64), Name: `/concord-pool-${pool}`, Config: { Labels: { "concord.pool": pool, "concord.journal": "old-journal" }, Cmd: ["identity"] }, State: { Status: "created" } }])));
  const docker = createCommandDocker("/run/user/1234/docker.sock", run);
  await expect(docker.claimPool(pool, "new-journal", `example/command@sha256:${"b".repeat(64)}`)).rejects.toThrow("command_pool_journal_conflict");
  expect(run.mock.calls.every(([args]) => !args.includes("create"))).toBe(true);
});

test("control credentials use a different UID and stdin, never argv or environment", async () => {
  const run = vi.fn<DockerRun>(async () => Buffer.from('{"accepted":true}'));
  await createCommandDocker("/run/user/1234/docker.sock", run).control("concord-command-test", { token: "private-control-canary", action: "cancel" });
  expect(run.mock.calls[0]![0].join(" ")).toContain("--user 1001:1001");
  expect(run.mock.calls[0]![0].join(" ")).not.toContain("private-control-canary");
  expect(run.mock.calls[0]![1]?.input?.toString()).toContain("private-control-canary");
});

test("the bounded control channel accommodates JSON escaping of the legal argv budget", async () => {
  const run = vi.fn<DockerRun>(async () => Buffer.from('{"accepted":true}'));
  await createCommandDocker("/run/user/1234/docker.sock", run).control("concord-command-test", { command: { executable: "node", arguments: Array(8).fill("\u0001".repeat(4000)), workingDirectory: "." } });
  expect(run.mock.calls[0]![1]!.input!.length).toBeGreaterThan(65536);
  expect(run.mock.calls[0]![1]!.input!.length).toBeLessThan(262144);
});

test("sandbox creation fixes resource and mount authority without inheriting command environment", async () => {
  const run = vi.fn<DockerRun>(async () => Buffer.from("a".repeat(64)));
  run.mockResolvedValueOnce(Buffer.from("a".repeat(64))).mockResolvedValueOnce(Buffer.from(JSON.stringify([{ Id: "a".repeat(64), Config: { User: "1000:1000", Image: `example/command@sha256:${"b".repeat(64)}` }, HostConfig: { Privileged: false, ReadonlyRootfs: true, NanoCpus: 1000000000, Memory: 536870912, MemorySwap: 536870912, PidsLimit: 128, NetworkMode: "none", IpcMode: "none", PidMode: "", LogConfig: { Type: "none" }, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"] }, Mounts: [{ Type: "bind", Source: "/srv/pool/slot-01", Destination: "/workspace", RW: true, Propagation: "rprivate" }, { Type: "bind", Source: "/srv/bases/test/code", Destination: "/inputs/code", RW: false, Propagation: "rprivate" }] }])));
  const docker = createCommandDocker("/run/user/1234/docker.sock", run);
  await docker.create({ name: "concord-command-test", image: `example/command@sha256:${"b".repeat(64)}`, slot: "/srv/pool/slot-01", projectId: 10001, filesystemUuid: "22222222-2222-4222-8222-222222222222", sources: [{ kind: "code", path: "/srv/bases/test/code" }], labels: { "concord.operation": "test" } });
  const args = run.mock.calls[0]![0];
  expect(args).toContain("--read-only");
  expect(args.join(" ")).toContain("--memory 536870912 --memory-swap 536870912 --pids-limit 128");
  expect(args.join(" ")).toContain("--network none --ipc none");
  expect(args.join(" ")).toContain("--user 1000:1000");
  expect(args).toContain("type=bind,src=/srv/bases/test/code,dst=/inputs/code,readonly,bind-recursive=readonly");
  expect(args).not.toContain("--privileged");
  expect(args).not.toContain("--env");
  expect(args).toContain("none");
});

test("Docker creation refuses a daemon that did not apply the fixed constraints", async () => {
  const run = vi.fn<DockerRun>(async () => Buffer.from("a".repeat(64)));
  run.mockResolvedValueOnce(Buffer.from("a".repeat(64))).mockResolvedValueOnce(Buffer.from(JSON.stringify([{ Id: "a".repeat(64), HostConfig: { ReadonlyRootfs: false } }])));
  const docker = createCommandDocker("/run/user/1234/docker.sock", run);
  await expect(docker.create({ name: "concord-command-test", image: `example/command@sha256:${"b".repeat(64)}`, slot: "/srv/pool/slot-01", projectId: 10001, filesystemUuid: "22222222-2222-4222-8222-222222222222", sources: [], labels: {} })).rejects.toThrow("command_container_constraints_unverified");
});
