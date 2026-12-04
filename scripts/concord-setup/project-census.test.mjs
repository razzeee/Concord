import { test } from "node:test";
import assert from "node:assert/strict";
import { projectCensus } from "./trusted-inspection.mjs";
import { renderDeployment } from "./compose.mjs";
import { digest } from "./plan.mjs";

test("project census accounts for every container and accepts only the bound nondispatch assessor", () => {
  const id = "11111111-1111-4111-8111-111111111111",
    image = {
      Id: `sha256:${"f".repeat(64)}`,
      Config: { Env: ["PATH=/usr/bin:/bin"] },
    };
  const images = Object.fromEntries(
    ["postgres", "forgejo", "api", "worker", "runner", "web"].map((role) => [
      role,
      image.Id,
    ]),
  );
  const request = {
    version: "concord-runtime-operator-v1",
    installationId: id,
    poolId: id,
    sourceStoreId: id,
    storeId: id,
    epoch: id,
    serviceUid: 1234,
    serviceGid: 1234,
    action: "assess",
    image: `localhost/command@sha256:${"e".repeat(64)}`,
  };
  const input = {
    installationId: id,
    images,
    assessor: { request, names: ["concord-task-owned"], current: true },
  };
  const standard = [
    "postgres",
    "forgejo",
    "api",
    "worker",
    "runner",
    "web",
    "command-transport",
  ].map((role, index) => ({
    Id: String(index + 1).repeat(64),
    Name: `/concord-${role}`,
    Image: image.Id,
    Config: {
      User: "1000:1000",
      Cmd: [],
      Entrypoint: [],
      Env: [],
      Labels: {
        "com.docker.compose.project": "concord-pilot",
        "concord.installation": id,
        "com.docker.compose.service": role,
        "com.docker.compose.oneoff": "False",
      },
    },
    HostConfig: {},
    Mounts: [],
    State: { Running: false },
  }));
  const service = renderDeployment({
    installationId: id,
    poolId: id,
    sourceStoreId: id,
    serviceUid: 1234,
    serviceGid: 1234,
    commandImage: request.image,
    images,
  }).services["runtime-tool"];
  for (const row of standard) row.Created = "2026-09-11T00:00:00Z";
  const assessor = {
    Id: "a".repeat(64),
    Name: "/concord-task-owned",
    Image: image.Id,
    RestartCount: 0,
    Config: {
      User: "1234:1234",
      Entrypoint: ["node"],
      Cmd: ["scripts/concord-setup/runtime-tool.mjs"],
      WorkingDir: "/app",
      Tty: false,
      Env: [
        ...image.Config.Env,
        ...Object.entries(service.environment).map(
          ([key, value]) => `${key}=${value}`,
        ),
      ],
      Labels: {
        "com.docker.compose.project": "concord-pilot",
        "concord.installation": id,
        "com.docker.compose.service": "runtime-tool",
        "com.docker.compose.oneoff": "True",
        "concord.task.input": digest(request),
      },
    },
    HostConfig: {
      Privileged: false,
      AutoRemove: false,
      ReadonlyRootfs: false,
      RestartPolicy: { Name: "no" },
      NetworkMode: "concord-pilot_default",
      PidMode: "",
      IpcMode: "private",
      CapDrop: ["ALL"],
      GroupAdd: service.group_add,
      SecurityOpt: service.security_opt,
    },
    Mounts: service.volumes.map((mount) => ({
      Type: "bind",
      Source: mount.source,
      Destination: mount.target,
      RW: !mount.read_only,
      Propagation: "rprivate",
    })),
    State: { Running: true, Pid: 12345, StartedAt: "2026-09-11T00:00:00Z" },
  };
  assessor.Created = "2026-09-11T00:00:00Z";
  assessor.Config.Healthcheck = { Test: ["NONE"] };
  const census = projectCensus([...standard, assessor], input, image);
  for (const healthcheck of [
    undefined,
    {},
    { Test: ["CMD", "node", "-e", "dispatch()"] },
    { Test: ["CMD-SHELL", "dispatch"] },
    { Test: ["NONE"], unknown: true },
  ]) {
    const changed = structuredClone(assessor);
    changed.Config.Healthcheck = healthcheck;
    assert.throws(
      () => projectCensus([...standard, changed], input, image),
      /inspection_assessor_healthcheck_changed/,
    );
  }
  assert.equal(census.length, 8);
  assert.equal(
    census.find((row) => row.id === assessor.Id).classification,
    "nondispatch-assessor",
  );
  for (const change of [
    (row) => (row.Config.Labels["com.docker.compose.service"] = "api"),
    (row) => (row.Config.Labels["com.docker.compose.service"] = "unknown"),
    (row) => (row.Config.Cmd = ["-e", "launch()"]),
    (row) => (row.Config.Labels["concord.task.input"] = "0".repeat(64)),
    (row) => (row.Config.User = "0:0"),
    (row) => (row.HostConfig.GroupAdd = ["0"]),
    (row) =>
      row.Mounts.push({
        Type: "bind",
        Source: "/var/run/docker.sock",
        Destination: "/docker.sock",
        RW: true,
      }),
    (row) => row.Config.Env.push("NODE_OPTIONS=--require /foreign"),
  ]) {
    const changed = structuredClone(assessor);
    change(changed);
    assert.throws(
      () => projectCensus([...standard, changed], input, image),
      /inspection_/,
    );
  }
  assert.throws(
    () =>
      projectCensus(
        [...standard, assessor, { ...assessor, Id: "b".repeat(64) }],
        input,
        image,
      ),
    /inspection_/,
  );
  assert.throws(
    () =>
      projectCensus(
        [...standard, assessor],
        { ...input, assessor: null },
        image,
      ),
    /inspection_/,
  );
  const stopped = structuredClone(assessor);
  stopped.Id = "c".repeat(64);
  stopped.Name = "/concord-task-previous";
  stopped.State = {
    Running: false,
    Status: "exited",
    Pid: 0,
    StartedAt: "2026-09-11T00:00:00Z",
  };
  const declarations = [
    input.assessor,
    { request, names: ["concord-task-previous"], current: false },
  ];
  assert.equal(
    projectCensus(
      [...standard, assessor, stopped],
      { ...input, assessors: declarations },
      image,
    ).length,
    9,
  );
  stopped.State.Running = true;
  stopped.State.Pid = 42;
  assert.throws(
    () =>
      projectCensus(
        [...standard, stopped],
        { ...input, assessors: declarations },
        image,
      ),
    /inspection_project_actor_unaccounted/,
  );
});
