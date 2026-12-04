import { test } from "node:test";
import assert from "node:assert/strict";
import { createDockerSession } from "./docker-session.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const containerId = "a".repeat(64);

test("Docker session binds one endpoint/project and rejects an unowned container", async () => {
  const calls = [];
  const row = {
    Id: containerId,
    Image: "sha256:" + "b".repeat(64),
    Config: {
      User: "1000:1000",
      Labels: {
        "com.docker.compose.project": "concord-pilot",
        "concord.installation": id,
        "com.docker.compose.service": "api",
      },
    },
    HostConfig: { Privileged: false, RestartPolicy: { Name: "no" } },
    State: { Running: false },
  };
  const session = createDockerSession(
    {
      endpoint: "unix:///run/docker.sock",
      project: "concord-pilot",
      installationId: id,
      snapshotRoot: "/snapshot",
      deploymentDir: "/deployment",
    },
    {
      run: async (args) => {
        calls.push(args);
        if (args.includes("info")) return JSON.stringify({ ID: "daemon" });
        if (args.includes("container") && args.includes("ls"))
          return containerId;
        if (args.includes("inspect")) return JSON.stringify([row]);
        throw Error("unexpected_docker_call");
      },
    },
  );
  assert.equal((await session.info()).ID, "daemon");
  assert.deepEqual(await session.listOwned(), [containerId]);
  assert.equal((await session.inspect(containerId))[0].Id, containerId);
  assert.ok(
    calls.every(
      (args) => args[0] === "--host" && args[1] === "unix:///run/docker.sock",
    ),
  );
  await assert.rejects(
    () => session.inspect("f".repeat(64)),
    /docker_ownership_changed|docker_container/,
  );
});

test("Docker one-shots keep the exit container until its receipt is inspected and preserve stdin/options", async () => {
  const calls = [];
  const taskId = "b".repeat(64);
  const row = {
    Id: taskId,
    Name: "/owned-one-shot",
    Image: "sha256:" + "c".repeat(64),
    Config: {
      User: "1000:1000",
      Labels: {
        "com.docker.compose.project": "concord-pilot",
        "concord.installation": id,
        "com.docker.compose.service": "pilot-tool",
      },
    },
    HostConfig: {
      Privileged: false,
      AutoRemove: false,
      NetworkMode: "concord-pilot_default",
      RestartPolicy: { Name: "no" },
    },
    State: { Running: false, Pid: 0, ExitCode: 0, Status: "created" },
  };
  const template = structuredClone(row);
  template.Id = "c".repeat(64);
  template.Name = "/template";
  let createdBody,
    registered = false;
  let listed = false;
  const session = createDockerSession(
    {
      endpoint: "unix:///run/docker.sock",
      project: "concord-pilot",
      installationId: id,
      snapshotRoot: "/snapshot",
      deploymentDir: "/deployment",
    },
    {
      emergency: async () => 0,
      beginOperation: async () => ({ recorded: true }),
      completeOperation: async () => ({ completed: true }),
      registerActor: async (value) => {
        assert.equal(value.id, taskId);
        registered = true;
        return { recorded: true };
      },
      createContainer: async (name, body) => {
        createdBody = body;
        row.Config = body;
        return { Id: taskId };
      },
      run: async (args, options) => {
        calls.push({ args, options });
        if (args.includes("container") && args.includes("ls"))
          return listed ? template.Id : "";
        if (args.includes("ls")) return "";
        if (args.includes("inspect"))
          return JSON.stringify([args.at(-1) === template.Id ? template : row]);
        if (args.includes("start")) {
          assert.equal(registered, true);
          row.State.Status = "exited";
          return '{"ok":true}\n';
        }
        if (args.includes("rm")) return "";
        if (args.includes("compose")) {
          listed = true;
          return '{"ok":true}\n';
        }
        throw Error("unexpected_docker_call");
      },
    },
  );
  const result = await session.runServiceReceipt(
    "pilot-tool",
    [],
    '{"secretRef":"protected"}',
    { user: "1000:1000", name: "owned-one-shot" },
  );
  assert.equal(result.output, '{"ok":true}\n');
  assert.equal(result.receipt.exitCode, 0);
  const compose = calls.find(({ args }) => args.includes("compose"));
  assert.ok(compose);
  assert.equal(compose.args.includes("--rm"), false);
  assert.equal(createdBody.User, "1000:1000");
  assert.deepEqual(createdBody.Healthcheck, { Test: ["NONE"] });
  const started = calls.find(({ args }) => args.includes("start"));
  assert.equal(started.options.input, '{"secretRef":"protected"}');
  assert.equal(started.options.timeout, undefined);
  assert.ok(
    calls.every(
      ({ args }) => args.filter((value) => value === "--host").length <= 1,
    ),
  );
});

test("an existing foreign Compose project is rejected before any creation command", async () => {
  let mutations = 0;
  const row = {
    Id: containerId,
    Config: {
      Labels: {
        "com.docker.compose.project": "concord-pilot",
        "concord.installation": "22222222-2222-4222-8222-222222222222",
      },
    },
    HostConfig: { Privileged: false, RestartPolicy: { Name: "no" } },
  };
  const session = createDockerSession(
    {
      endpoint: "unix:///run/docker.sock",
      project: "concord-pilot",
      installationId: id,
      snapshotRoot: "/snapshot",
      deploymentDir: "/deployment",
    },
    {
      run: async (args) => {
        if (args.includes("compose")) {
          mutations++;
          return "";
        }
        if (args.includes("ls")) return containerId;
        if (args.includes("inspect")) return JSON.stringify([row]);
        throw Error("unexpected_docker_call");
      },
    },
  );
  await assert.rejects(session.createInfrastructure(), /ownership/);
  assert.equal(mutations, 0);
});

test("Docker pull and import refuse a deficit before opening an archive or dispatching a write", async () => {
  const reservations = [],
    calls = [];
  const session = createDockerSession(
    {
      endpoint: "unix:///run/docker.sock",
      project: "concord-pilot",
      installationId: id,
      snapshotRoot: "/snapshot",
      deploymentDir: "/deployment",
    },
    {
      run: async (args) => {
        calls.push(args);
        throw Error("unexpected_write");
      },
      reserve: async (key) => {
        reservations.push(key);
        throw Error("write_space_insufficient");
      },
      complete: async () => {
        throw Error("unexpected_completion");
      },
    },
  );
  await assert.rejects(
    session.pullQualifiedImage(`postgres@sha256:${"b".repeat(64)}`, "postgres"),
    /write_space_insufficient/,
  );
  await assert.rejects(
    session.loadArchives({
      api: {
        id: `sha256:${"b".repeat(64)}`,
        archive: { path: "/must-not-be-opened.tar" },
      },
    }),
    /write_space_insufficient/,
  );
  assert.deepEqual(reservations, ["docker-pull:postgres", "docker-load:api"]);
  assert.deepEqual(calls, []);
});
test("infrastructure cannot start before its exact actor receipt is durable", async () => {
  const order = [];
  const row = {
    Id: containerId,
    Image: `sha256:${"b".repeat(64)}`,
    Config: {
      User: "70:70",
      Labels: {
        "com.docker.compose.project": "concord-pilot",
        "concord.installation": id,
        "com.docker.compose.service": "postgres",
      },
    },
    HostConfig: { Privileged: false, RestartPolicy: { Name: "no" } },
    State: { Status: "created", Running: false, Pid: 0 },
  };
  const session = createDockerSession(
    {
      endpoint: "unix:///run/docker.sock",
      project: "concord-pilot",
      installationId: id,
      snapshotRoot: "/snapshot",
      deploymentDir: "/deployment",
    },
    {
      emergency: async () => 0,
      registerActor: async (actor) => {
        order.push(["record", actor.id]);
        throw Error("receipt_write_failed");
      },
      run: async (args) => {
        if (args.includes("start")) {
          order.push(["start"]);
          return "";
        }
        if (args.includes("inspect")) return JSON.stringify([row]);
        if (args.includes("container") && args.includes("ls"))
          return containerId;
        return "";
      },
    },
  );
  await assert.rejects(
    session.startServices(["postgres"]),
    /receipt_write_failed/,
  );
  assert.deepEqual(order, [["record", containerId]]);
});
test("a missing daemon-operation acknowledgement prevents dispatch", async () => {
  let writes = 0;
  const session = createDockerSession(
    {
      endpoint: "unix:///run/docker.sock",
      project: "concord-pilot",
      installationId: id,
      snapshotRoot: "/snapshot",
      deploymentDir: "/deployment",
    },
    {
      emergency: async () => 0,
      beginOperation: async () => ({ recorded: false }),
      completeOperation: async () => ({ completed: true }),
      run: async () => {
        writes++;
        return "";
      },
    },
  );
  await assert.rejects(
    session.raw([
      "--host",
      "unix:///run/docker.sock",
      "image",
      "pull",
      `image@sha256:${"a".repeat(64)}`,
    ]),
    /daemon_operation_unrecorded/,
  );
  assert.equal(writes, 0);
});
