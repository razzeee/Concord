import { test } from "node:test";
import assert from "node:assert/strict";
import { serviceTask, containerConfiguration } from "./pilot-service.mjs";

test("service control preserves exact ownership and refuses drift before stopping any container", async () => {
  const installationId = "11111111-1111-4111-8111-111111111111";
  const rows = ["postgres", "forgejo", "api", "worker", "runner", "web"].map(
    (service, index) => ({
      Id: String(index + 1).repeat(64),
      Image: "sha256:" + "a".repeat(64),
      Config: {
        User: "1000:1000",
        Labels: {
          "com.docker.compose.project": "concord-pilot",
          "com.docker.compose.service": service,
          "concord.installation": installationId,
        },
        Cmd: ["fixed"],
        Entrypoint: [],
        Env: [],
      },
      HostConfig: { Privileged: false, RestartPolicy: { Name: "no" } },
      Mounts: [],
      State: {
        Running: false,
        Pid: 0,
        StartedAt: "0001-01-01T00:00:00Z",
        FinishedAt: "0001-01-01T00:00:00Z",
      },
    }),
  );
  const configuration = {
    version: "concord-service-control-v1",
    installationId,
    sourceHash: "b".repeat(64),
    endpoint: "unix:///run/docker.sock",
    daemonId: "owned-daemon",
    containers: rows.map((row) => ({
      id: row.Id,
      image: row.Image,
      user: row.Config.User,
      service: row.Config.Labels["com.docker.compose.service"],
      configurationHash: containerConfiguration(row),
    })),
  };
  const calls = [];
  let foreign = false;
  const run = async (args) => {
    calls.push(args);
    assert.deepEqual(args.slice(0, 2), ["--host", "unix:///run/docker.sock"]);
    if (args[2] === "info")
      return JSON.stringify({ ID: "owned-daemon", SecurityOptions: [] });
    if (args[3] === "ls")
      return [
        ...rows.map((row) => row.Id),
        ...(foreign ? ["f".repeat(64)] : []),
      ].join("\n");
    if (args[3] === "inspect")
      return JSON.stringify(
        rows.filter((row) => args.slice(4).includes(row.Id)),
      );
    if (args[3] === "stop") return "";
    throw Error("unexpected_effect");
  };
  assert.equal(
    (await serviceTask(configuration, "inspect", { run })).containers.length,
    6,
  );
  foreign = true;
  await assert.rejects(
    serviceTask(configuration, "inspect", { run }),
    /ownership_changed/,
  );
  await serviceTask(configuration, "stop", { run });
  assert.ok(
    calls
      .filter((args) => args[3] === "stop")
      .every((args) => !args.includes("f".repeat(64))),
  );
  calls.length = 0;
  foreign = false;
  rows[0].Config.Cmd = ["changed-command"];
  const result = await serviceTask(configuration, "stop", { run });
  assert.deepEqual(result.changed, [rows[0].Id]);
  assert.equal(result.stopped.length, 5);
  assert.ok(
    calls
      .filter((args) => args[3] === "stop")
      .every((args) => !args.includes(rows[0].Id)),
  );
  rows[0].Config.Cmd = ["fixed"];
  await serviceTask(configuration, "stop", { run });
  assert.ok(
    calls.some(
      (args) =>
        args[3] === "stop" &&
        args.slice(6).every((id) => rows.some((row) => row.Id === id)),
    ),
  );
  assert.ok(
    calls.every(
      (args) => !args.includes("down") && !args.includes("--volumes"),
    ),
  );
});
