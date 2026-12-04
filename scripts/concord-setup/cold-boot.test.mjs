import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectDocker } from "./trusted-inspection.mjs";
import { serviceTask, containerConfiguration } from "./pilot-service.mjs";

test("cold local inspection does not execute PostgreSQL; owned infrastructure starts before live inspection", async () => {
  const id = "11111111-1111-4111-8111-111111111111",
    image = `sha256:${"a".repeat(64)}`;
  const roles = [
    "postgres",
    "forgejo",
    "api",
    "worker",
    "runner",
    "web",
    "command-transport",
  ];
  const rows = roles.map((service, index) => ({
    Id: String(index + 1).repeat(64),
    Created: "2026-09-14T00:00:00Z",
    Image: image,
    Config: {
      User: service === "postgres" ? "70:70" : "1000:1000",
      Labels: {
        "concord.installation": id,
        "com.docker.compose.project": "concord-pilot",
        "com.docker.compose.service": service,
        "com.docker.compose.oneoff": "False",
      },
      Cmd: [],
      Entrypoint: [],
      Env: [],
    },
    HostConfig: { Privileged: false, RestartPolicy: { Name: "no" } },
    Mounts: ["postgres", "forgejo"].includes(service)
      ? [
          {
            Type: "volume",
            Name: `concord-pilot_${service}-data`,
            Destination:
              service === "postgres" ? "/var/lib/postgresql/data" : "/data",
            RW: true,
          },
        ]
      : ["api", "worker", "runner"].includes(service)
        ? [
            {
              Type: "bind",
              Source: "/var/lib/concord/app-data/artifacts",
              Destination: "/var/lib/concord-artifacts",
              RW: true,
            },
          ]
        : [],
    State: {
      Running: false,
      Pid: 0,
      Status: "created",
      StartedAt: "0001-01-01T00:00:00Z",
      FinishedAt: "0001-01-01T00:00:00Z",
    },
    RestartCount: 0,
  }));
  const input = {
    installationId: id,
    sourceHash: "b".repeat(64),
    planHash: "c".repeat(64),
    endpoint: "unix:///fixture",
    daemonId: "owned",
    context: "default",
    images: Object.fromEntries(roles.map((role) => [role, image])),
    databaseChecks: false,
  };
  let databaseCalls = 0;
  const started = [];
  const run = (_program, args) => {
    if (args.includes("info"))
      return JSON.stringify({ ID: "owned", SecurityOptions: [] });
    if (args[2] === "image") return JSON.stringify([{ Id: image }]);
    if (args[2] === "volume") {
      const name = args.at(-1),
        role = name.replace("concord-pilot_", "").replace("-data", "");
      return JSON.stringify([
        {
          Name: name,
          Driver: "local",
          Options: { device: `/var/lib/concord/app-data/${role}` },
          Mountpoint: `/var/lib/docker/volumes/${name}`,
          Labels: { "concord.installation": id },
        },
      ]);
    }
    if (args.includes("ls")) return rows.map((row) => row.Id).join("\n");
    if (args.includes("inspect"))
      return JSON.stringify(
        rows.filter((row) => args.slice(4).includes(row.Id)),
      );
    if (args.includes("start")) {
      for (const row of rows.filter((row) => args.slice(4).includes(row.Id))) {
        started.push(row.Config.Labels["com.docker.compose.service"]);
        row.State.Running = true;
        row.State.Health = { Status: "healthy" };
      }
      return "";
    }
    if (args.includes("exec")) {
      databaseCalls++;
      assert.ok(rows[0].State.Running, "DB read before PostgreSQL start");
      throw Error("live_database_identity_check");
    }
    throw Error("unexpected_action");
  };
  const local = await inspectDocker(input, { run });
  assert.equal(databaseCalls, 0);
  assert.equal(
    local.control.containers[0].configurationHash,
    containerConfiguration(rows[0]),
  );
  const result = await serviceTask(local.control, "start_infrastructure", {
    run: async (args) => run("/usr/bin/docker", args),
    emergency: async () => 0,
  });
  assert.equal(result.infrastructureReady, true);
  assert.deepEqual(started, ["postgres", "forgejo"]);
  assert.equal(databaseCalls, 0);
  await assert.rejects(
    inspectDocker({ ...input, databaseChecks: true }, { run }),
    /live_database_identity_check/,
  );
  assert.equal(databaseCalls, 1);
});
