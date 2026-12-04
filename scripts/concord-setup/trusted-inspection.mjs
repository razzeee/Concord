import { DatabaseSync } from "node:sqlite";
import {
  lstat,
  readFile,
  readdir,
  access,
  realpath,
  statfs,
} from "node:fs/promises";
import { constants } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { artifactDirectory, digest, infrastructureVolumes } from "./plan.mjs";
import { containerConfiguration } from "./pilot-service.mjs";
import { renderDeployment } from "./compose.mjs";
import { checkPodmanServiceConfiguration } from "../check-command-runtime-config.mjs";

const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );
const hash = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const imageId = (value) => String(value ?? "").replace(/^sha256:/, "");
const exact = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();
const run = (program, args, environment = process.env) =>
  execFileSync(program, args, {
    cwd: "/",
    env: environment,
    timeout: 30000,
    maxBuffer: 1048576,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const activationKeys = [
  "version",
  "activationId",
  "storeId",
  "journalId",
  "poolId",
  "markerId",
  "engineKind",
  "serviceUid",
  "serviceGid",
  "inventoryDigest",
  "assessmentDigest",
];

// Retain the pool's serialization contract without loading application dist.
function orderedPool(value) {
  const keys = [
    "version",
    "poolId",
    "engineKind",
    "markerId",
    "journalId",
    "serviceUid",
    "serviceGid",
    "subordinateUidStart",
    "subordinateGidStart",
    "socket",
    "workspaceRoot",
    "filesystemUuid",
    "sourceRoot",
    "slots",
  ];
  const slotKeys = ["id", "path", "projectId", "uid", "gid", "bytes"];
  const positive = (value) =>
    Number.isInteger(value) && value > 0 && value <= 4294967294;
  const path = (value) =>
    typeof value === "string" &&
    /^\/[a-zA-Z0-9_./-]+$/.test(value) &&
    value
      .split("/")
      .slice(1)
      .every((part) => part && part !== "." && part !== "..");
  if (
    !exact(value, keys) ||
    value.version !== "command-pool-v2" ||
    value.engineKind !== "rootless-podman" ||
    ![value.poolId, value.journalId, value.filesystemUuid].every(uuid) ||
    !hash(value.markerId) ||
    ![
      value.serviceUid,
      value.serviceGid,
      value.subordinateUidStart,
      value.subordinateGidStart,
    ].every(positive) ||
    value.socket !== `/run/user/${value.serviceUid}/podman/podman.sock` ||
    ![value.workspaceRoot, value.sourceRoot].every(path) ||
    value.workspaceRoot === value.sourceRoot ||
    value.workspaceRoot.startsWith(`${value.sourceRoot}/`) ||
    value.sourceRoot.startsWith(`${value.workspaceRoot}/`) ||
    !Array.isArray(value.slots) ||
    !value.slots.length ||
    value.slots.length > 32
  )
    throw Error("inspection_pool_invalid");
  if (
    new Set(value.slots.map((slot) => slot.id)).size !== value.slots.length ||
    new Set(value.slots.map((slot) => slot.projectId)).size !==
      value.slots.length
  )
    throw Error("inspection_pool_invalid");
  const slots = value.slots.map((slot) => {
    if (
      !exact(slot, slotKeys) ||
      !/^slot-[0-9]{2}$/.test(slot.id) ||
      !path(slot.path) ||
      slot.path !== `${value.workspaceRoot}/${slot.id}` ||
      ![slot.projectId, slot.uid, slot.gid].every(positive) ||
      slot.uid !== value.subordinateUidStart + 999 ||
      slot.gid !== value.subordinateGidStart + 999 ||
      slot.bytes !== 1073741824
    )
      throw Error("inspection_pool_invalid");
    return Object.fromEntries(slotKeys.map((key) => [key, slot[key]]));
  });
  return { ...Object.fromEntries(keys.map((key) => [key, value[key]])), slots };
}

export function renderTransport(fixtureId) {
  if (!uuid(fixtureId)) throw Error("inspection_fixture_invalid");
  const deployment = "/etc/concord/deployments/concord-pilot";
  const bind = (source, target, readOnly = true) => ({
    type: "bind",
    source,
    target,
    read_only: readOnly,
    bind: { create_host_path: false },
  });
  const volumes = [
    bind(
      `${deployment}/services/command-transport.json`,
      "/run/concord/service.json",
    ),
    bind(`${deployment}/maintenance`, "/run/concord/control"),
    bind(`${deployment}/maintenance`, `${deployment}/maintenance`),
    bind(
      `${deployment}/fixtures/${fixtureId}/physical.json`,
      "/run/concord/fixture.json",
    ),
    bind(
      `/var/lib/concord/acceptance/${fixtureId}/transport`,
      `/var/lib/concord/acceptance/${fixtureId}/transport`,
      false,
    ),
  ];
  return `services:\n  worker:\n    environment:\n      RUNNER_URL: http://command-transport:4103\n  command-transport:\n    environment:\n      CONCORD_PILOT_FIXTURE: /run/concord/fixture.json\n    volumes: !override ${JSON.stringify(volumes)}\n`;
}

async function regular(path, owner) {
  const parts = path.split("/");
  for (let index = 2; index <= parts.length; index++) {
    const stat = await lstat(parts.slice(0, index).join("/"));
    if (
      stat.isSymbolicLink() ||
      ![0, owner].includes(stat.uid) ||
      stat.mode & 0o022
    )
      throw Error("inspection_path_untrusted");
    if (index === parts.length && (!stat.isFile() || stat.nlink !== 1))
      throw Error("inspection_file_untrusted");
  }
}

export async function inspectRuntime(input, dependencies = {}) {
  if (
    process.getuid() === 0 ||
    input.uid !== process.getuid() ||
    input.gid !== process.getgid() ||
    !uuid(input.poolId) ||
    !uuid(input.storeId) ||
    !uuid(input.sourceStoreId)
  )
    throw Error("inspection_identity_invalid");
  const root = input.root ?? "/srv/concord-runner";
  const execute = dependencies.run ?? run;
  if (input.prerequisites) {
    for (const [action, expected] of [
      ["is-enabled", "enabled"],
      ["is-active", "active"],
    ]) {
      if (
        execute("/usr/bin/systemctl", [
          "--user",
          action,
          "podman.socket",
        ]).trim() !== expected
      )
        throw Error("inspection_socket_unit_unqualified");
    }
    const serviceConfiguration = () =>
      checkPodmanServiceConfiguration(
        { uid: input.uid, home: "/var/lib/concord/runner-home" },
        {
          fs: { lstat, readFile, readdir },
          show: (property) =>
            execute("/usr/bin/systemctl", [
              "--user",
              "show",
              "podman.service",
              `--property=${property}`,
              "--value",
            ]).trim(),
          managerEnvironment: () =>
            execute("/usr/bin/systemctl", ["--user", "show-environment"]),
        },
      );
    await serviceConfiguration();
    const socket = `/run/user/${input.uid}/podman/podman.sock`;
    const info = await lstat(socket);
    if (
      !info.isSocket() ||
      info.uid !== input.uid ||
      info.gid !== input.gid ||
      info.mode & 0o007
    )
      throw Error("inspection_socket_untrusted");
    for (const path of [root, `${root}/command-sources`]) {
      const info = await lstat(path);
      if (
        !info.isDirectory() ||
        info.uid !== input.uid ||
        info.mode & 0o077 ||
        (await realpath(path)) !== path
      )
        throw Error("inspection_private_storage_untrusted");
      await access(path, constants.R_OK | constants.W_OK | constants.X_OK);
    }
    await access("/srv/concord-workspaces", constants.X_OK);
    if ((await statfs("/srv/concord-workspaces")).type !== 0x58465342)
      throw Error("inspection_pool_not_xfs");
    const engine = JSON.parse(
      execute("/usr/bin/podman", [
        "--remote",
        "--url",
        `unix://${socket}`,
        "info",
        "--format",
        "json",
      ]),
    );
    if (
      engine?.version?.Version !== "5.8.4" ||
      engine.host?.security?.rootless !== true ||
      engine.host.cgroupManager !== "systemd" ||
      engine.host.cgroupVersion !== "v2" ||
      engine.host.ociRuntime?.name !== "crun" ||
      !/^crun version 1\.28(?:\n|$)/.test(engine.host.ociRuntime.version)
    )
      throw Error("inspection_engine_unqualified");
    await serviceConfiguration();
    const probe = `${root}/command-sources/readiness-probe`;
    for (const directory of [probe, `${probe}/nested`]) {
      const info = await lstat(directory);
      if (
        !info.isDirectory() ||
        (await realpath(directory)) !== directory ||
        (info.mode & 0o005) !== 0o005
      )
        throw Error("inspection_probe_invalid");
    }
    for (const file of [`${probe}/top`, `${probe}/nested/child`]) {
      const info = await lstat(file);
      if (
        !info.isFile() ||
        info.size !== 26 ||
        (info.mode & 0o222) !== 0o222 ||
        (await readFile(file, "utf8")) !== "concord-readonly-probe-v1\n"
      )
        throw Error("inspection_probe_invalid");
      await access(file, constants.W_OK);
    }
    const mounts = JSON.parse(
      execute("/usr/bin/findmnt", [
        "--json",
        "--mountpoint",
        `${probe}/nested`,
        "--output",
        "TARGET,OPTIONS",
      ]),
    ).filesystems;
    if (
      mounts?.length !== 1 ||
      mounts[0].target !== `${probe}/nested` ||
      !String(mounts[0].options).split(",").includes("rw")
    )
      throw Error("inspection_recursive_probe_missing");
  }
  const readDb = async (relative, work) => {
    const path = join(root, relative);
    await regular(path, input.uid);
    const before = await lstat(path);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN");
      const value = work(db);
      db.exec("COMMIT");
      const after = await lstat(path);
      if (
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.birthtimeMs !== after.birthtimeMs
      )
        throw Error("inspection_store_replaced");
      return value;
    } finally {
      db.close();
    }
  };
  for (const [path, expected] of [
    ["command-state/identity", input.storeId],
    ["command-sources/state/identity", input.sourceStoreId],
  ]) {
    await regular(join(root, path), input.uid);
    if ((await readFile(join(root, path), "utf8")) !== expected)
      throw Error("inspection_store_identity_changed");
  }
  const signed = await readDb("command-state/operations.sqlite", (db) =>
    Object.fromEntries(
      ["nonces", "operations", "preparation_actions", "preparation_fences"].map(
        (table) => [
          table,
          db
            .prepare(`SELECT * FROM ${table} ORDER BY 1 LIMIT 10001`)
            .all()
            .map((row) => ({ ...row })),
        ],
      ),
    ),
  );
  const sources = await readDb("command-sources/state/sources.sqlite", (db) => {
    if (
      db.prepare("SELECT value FROM source_identity WHERE id=1").get()
        ?.value !== input.sourceStoreId
    )
      throw Error("inspection_source_identity_changed");
    return Object.fromEntries(
      ["targets", "deliveries", "reservations"].map((table) => [
        table,
        db
          .prepare(`SELECT * FROM ${table} ORDER BY 1 LIMIT 10001`)
          .all()
          .map((row) => ({ ...row })),
      ]),
    );
  });
  if (
    [...Object.values(signed), ...Object.values(sources)].some(
      (rows) => rows.length > 10000,
    )
  )
    throw Error("inspection_store_too_large");
  const local = {
    signed: { records: signed, digest: digest(signed) },
    sources: { records: sources, digest: digest(sources) },
    runtime: null,
    retained: {
      bases: (await readdir(join(root, "command-sources/bases"))).sort(),
      staging: (await readdir(join(root, "command-sources/staging"))).sort(),
    },
  };
  const bootstrap = await readDb("command-runtime/runtime.sqlite", (db) =>
    JSON.parse(
      db.prepare("SELECT value FROM bootstrap WHERE id=1").get()?.value ??
        "null",
    ),
  );
  if (
    !exact(bootstrap, [
      "version",
      "engineKind",
      "poolId",
      "serviceUid",
      "serviceGid",
      "image",
      "journalId",
      "state",
      "markerId",
      "inventoryDigest",
    ]) ||
    bootstrap.version !== "command-bootstrap-v1" ||
    bootstrap.engineKind !== "rootless-podman" ||
    !uuid(bootstrap.journalId) ||
    !hash(bootstrap.markerId) ||
    bootstrap.poolId !== input.poolId ||
    bootstrap.serviceUid !== input.uid ||
    bootstrap.serviceGid !== input.gid ||
    bootstrap.image !== input.image ||
    !["marker_recorded", "inventory_finalized"].includes(bootstrap.state)
  )
    throw Error("inspection_bootstrap_invalid");
  if (
    (await readFile(join(root, "command-runtime/identity"), "utf8")) !==
    bootstrap.journalId
  )
    throw Error("inspection_runtime_identity_changed");
  const [marker] = JSON.parse(
    execute("/usr/bin/podman", ["container", "inspect", bootstrap.markerId]),
  );
  const [image] = JSON.parse(
    execute("/usr/bin/podman", ["image", "inspect", input.image]),
  );
  if (
    !marker ||
    marker.Id !== bootstrap.markerId ||
    marker.Name.replace(/^\//, "") !== `concord-pool-${input.poolId}` ||
    marker.State.Running ||
    !["created", "exited"].includes(marker.State.Status) ||
    marker.Mounts.length ||
    JSON.stringify(marker.Config.Cmd) !== '["identity"]' ||
    marker.Config.Labels["concord.pool"] !== input.poolId ||
    marker.Config.Labels["concord.journal"] !== bootstrap.journalId ||
    marker.Config.Labels["concord.engine"] !== "rootless-podman" ||
    imageId(marker.Image) !== imageId(image?.Id)
  )
    throw Error("inspection_marker_changed");
  let activation = null;
  if (input.checkpoint) {
    const poolPath = input.poolPath ?? "/etc/concord/runner-pool.json";
    await regular(poolPath, input.uid);
    const pool = orderedPool(JSON.parse(await readFile(poolPath, "utf8")));
    if (
      sha(JSON.stringify(pool)) !== bootstrap.inventoryDigest ||
      pool.poolId !== input.poolId ||
      pool.markerId !== bootstrap.markerId ||
      pool.journalId !== bootstrap.journalId ||
      pool.serviceUid !== input.uid ||
      pool.serviceGid !== input.gid
    )
      throw Error("inspection_pool_changed");
    await regular(join(root, "command-runtime/activation.json"), input.uid);
    activation = JSON.parse(
      await readFile(join(root, "command-runtime/activation.json"), "utf8"),
    );
    if (
      !exact(activation, activationKeys) ||
      activation.version !== "command-engine-activation-v1" ||
      activation.engineKind !== "rootless-podman" ||
      activation.poolId !== input.poolId ||
      activation.storeId !== input.storeId ||
      activation.journalId !== bootstrap.journalId ||
      activation.markerId !== bootstrap.markerId ||
      activation.serviceUid !== input.uid ||
      activation.serviceGid !== input.gid ||
      !uuid(activation.activationId) ||
      !hash(activation.inventoryDigest) ||
      !hash(activation.assessmentDigest) ||
      bootstrap.state !== "inventory_finalized" ||
      bootstrap.inventoryDigest !== activation.inventoryDigest
    )
      throw Error("inspection_activation_changed");
    activation = Object.fromEntries(
      activationKeys.map((key) => [key, activation[key]]),
    );
    const binding = JSON.stringify(activation),
      checkpoint = sha(binding);
    await readDb("command-runtime/runtime.sqlite", (db) => {
      if (
        db.prepare("SELECT checkpoint FROM engine_checkpoint WHERE id=1").get()
          ?.checkpoint !== checkpoint
      )
        throw Error("inspection_runtime_checkpoint_changed");
    });
    await readDb("command-state/operations.sqlite", (db) => {
      const row = db
        .prepare(
          "SELECT binding,checkpoint,state FROM engine_activations WHERE id=1",
        )
        .get();
      if (
        !row ||
        row.binding !== binding ||
        row.checkpoint !== checkpoint ||
        row.state !== "finalized" ||
        db.prepare("SELECT store_id FROM engine_store WHERE id=1").get()
          ?.store_id !== input.storeId
      )
        throw Error("inspection_signed_checkpoint_changed");
    });
  }
  if (
    input.fresh &&
    ([...Object.values(signed), ...Object.values(sources)].some(
      (rows) => rows.length,
    ) ||
      local.retained.bases.length ||
      local.retained.staging.length)
  )
    throw Error("inspection_history_present");
  return {
    bootstrap,
    activation,
    local,
    files: {
      signed: sha(
        await readFile(join(root, "command-state/operations.sqlite")),
      ),
      source: sha(
        await readFile(join(root, "command-sources/state/sources.sqlite")),
      ),
    },
  };
}

export async function inspectDocker(input, dependencies = {}) {
  if (
    process.getuid() === 0 ||
    !uuid(input.installationId) ||
    !input.endpoint?.startsWith("unix:///")
  )
    throw Error("inspection_docker_binding_invalid");
  const execute = dependencies.run ?? run;
  const docker = (args) =>
    execute("/usr/bin/docker", ["--host", input.endpoint, ...args], {
      PATH: "/usr/bin:/bin",
      LANG: "C",
      DOCKER_CONFIG: "/etc/concord/deployments/concord-pilot/docker-client",
    });
  const info = JSON.parse(docker(["info", "--format", "{{json .}}"]));
  if (
    info.ID !== input.daemonId ||
    info.SecurityOptions?.some((value) => value.includes("rootless"))
  )
    throw Error("inspection_daemon_changed");
  const ids = docker([
    "container",
    "ls",
    "--all",
    "--no-trunc",
    "--filter",
    "label=com.docker.compose.project=concord-pilot",
    "--format",
    "{{.ID}}",
  ])
    .trim()
    .split("\n")
    .filter(Boolean);
  if (!ids.length || ids.some((id) => !hash(id)))
    throw Error("inspection_containers_missing");
  const rows = JSON.parse(docker(["container", "inspect", ...ids]));
  const assessorImage =
    input.assessors?.length || input.assessor
      ? JSON.parse(docker(["image", "inspect", input.images.runner]))[0]
      : null;
  const census = projectCensus(rows, input, assessorImage);
  const writers = [],
    inventory = [],
    containers = [];
  for (const role of [
    "postgres",
    "forgejo",
    "api",
    "worker",
    "runner",
    "web",
    "command-transport",
  ]) {
    const matches = rows.filter(
      (row) =>
        row.Config?.Labels?.["com.docker.compose.service"] === role &&
        row.Config.Labels["com.docker.compose.oneoff"] !== "True",
    );
    if (matches.length !== 1) throw Error("inspection_service_set_changed");
    const row = matches[0];
    const expected =
      input.images[role === "command-transport" ? "runner" : role];
    const [image] = JSON.parse(docker(["image", "inspect", expected]));
    if (
      row.Config.Labels["concord.installation"] !== input.installationId ||
      row.Image !== image?.Id ||
      row.HostConfig.Privileged ||
      row.HostConfig.RestartPolicy.Name !== "no"
    )
      throw Error("inspection_container_changed");
    if (["postgres", "forgejo"].includes(role)) {
      const destination = {
        postgres: "/var/lib/postgresql/data",
        forgejo: "/data",
      }[role];
      const mounts = row.Mounts.filter(
        (mount) => mount.Destination === destination,
      );
      if (
        mounts.length !== 1 ||
        mounts[0].Type !== "volume" ||
        mounts[0].Name !== `concord-pilot_${role}-data` ||
        !mounts[0].RW
      )
        throw Error("inspection_database_mount_changed");
    }
    if (["api", "worker", "runner"].includes(role)) {
      const mounts = row.Mounts.filter(
        (mount) => mount.Destination === "/var/lib/concord-artifacts",
      );
      if (
        mounts.length !== 1 ||
        mounts[0].Type !== "bind" ||
        mounts[0].Source !== artifactDirectory ||
        !mounts[0].RW
      )
        throw Error("inspection_artifact_mount_changed");
    }
    containers.push({
      id: row.Id,
      image: row.Image,
      user: row.Config.User,
      service: role,
      configurationHash: containerConfiguration(row),
    });
    if (
      ["api", "worker", "runner", "web", "command-transport"].includes(role)
    ) {
      inventory.push({
        kind: "docker",
        id: row.Id,
        imageId: row.Image,
        context: input.context,
        project: "concord-pilot",
        service: role,
        role: ["web", "command-transport"].includes(role) ? "proxy" : role,
        stoppedGeneration: row.State.FinishedAt,
      });
      writers.push({
        id: row.Id,
        generation: row.State.FinishedAt,
        stopped:
          !row.State.Running &&
          !row.State.Paused &&
          !row.State.Restarting &&
          row.State.Pid === 0,
        neverStarted:
          row.State.Status === "created" &&
          row.State.StartedAt === "0001-01-01T00:00:00Z" &&
          row.State.FinishedAt === "0001-01-01T00:00:00Z" &&
          row.RestartCount === 0,
      });
    }
  }
  inventory.sort((a, b) => a.id.localeCompare(b.id));
  writers.sort((a, b) => a.id.localeCompare(b.id));
  const volumes = infrastructureVolumes.map((name) => {
    const [volume] = JSON.parse(
      docker(["volume", "inspect", `concord-pilot_${name}`]),
    );
    if (
      volume?.Labels?.["concord.installation"] !== input.installationId ||
      volume.Driver !== "local" ||
      volume.Options?.device !==
        `/var/lib/concord/app-data/${name.replace("-data", "")}`
    )
      throw Error("inspection_volume_changed");
    return {
      name,
      id: volume.Name,
      driver: volume.Driver,
      mountpoint: volume.Mountpoint,
      labels: volume.Labels,
    };
  });
  const result = {
    census,
    inventory,
    writers,
    projectWriterIds: inventory.map((row) => row.id),
    volumes,
    control: {
      version: "concord-service-control-v1",
      endpoint: input.endpoint,
      daemonId: input.daemonId,
      sourceHash: input.sourceHash,
      installationId: input.installationId,
      containers,
    },
  };
  if (input.fresh && writers.some((row) => !row.stopped || !row.neverStarted))
    throw Error("inspection_writer_started");
  const postgres = containers.find((row) => row.service === "postgres");
  if (input.databaseChecks !== false)
    Object.assign(
      result,
      await inspectFreshPostgres(
        (query) =>
          docker([
            "container",
            "exec",
            "--user",
            "70:70",
            postgres.id,
            "psql",
            "-X",
            "-qAt",
            "-U",
            "concord_install",
            "-d",
            "concord",
            "-c",
            query,
          ]),
        input,
        input.fresh,
      ),
    );
  result.observedAt = new Date().toISOString();
  return result;
}

export function projectCensus(rows, input, image) {
  const standard = [
    "postgres",
    "forgejo",
    "api",
    "worker",
    "runner",
    "web",
    "command-transport",
  ];
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 128 ||
    new Set(rows.map((row) => row.Id)).size !== rows.length
  )
    throw Error("inspection_project_census_invalid");
  let activeAssessors = 0;
  return rows
    .map((row) => {
      const labels = row.Config?.Labels,
        role = labels?.["com.docker.compose.service"];
      if (
        !hash(row.Id) ||
        typeof row.Created !== "string" ||
        !Number.isFinite(Date.parse(row.Created)) ||
        labels?.["com.docker.compose.project"] !== "concord-pilot" ||
        labels?.["concord.installation"] !== input.installationId
      )
        throw Error("inspection_project_actor_unowned");
      let classification = "service";
      if (
        !standard.includes(role) ||
        labels["com.docker.compose.oneoff"] === "True"
      ) {
        const declared = (input.assessors ?? [input.assessor])
          .filter(Boolean)
          .filter(
            (value) =>
              value.names.includes(row.Name?.replace(/^\//, "")) &&
              labels["concord.task.input"] === digest(value.request),
          );
        const descriptor = declared.length === 1 ? declared[0] : undefined,
          request = descriptor?.request;
        const allowed = [
          "initialize_stores",
          "bootstrap",
          "finalize_pool",
          "assess",
          "activate",
          "verify_stores",
          "verify_bootstrap",
          "verify_pool",
          "verify_activation",
        ];
        if (
          role !== "runtime-tool" ||
          labels["com.docker.compose.oneoff"] !== "True" ||
          !request ||
          !allowed.includes(request.action)
        )
          throw Error("inspection_project_actor_unaccounted");
        if (row.State.Running) {
          if (
            ++activeAssessors > 1 ||
            descriptor.current !== true ||
            (!input.retiring &&
              !["assess", "activate"].includes(request.action))
          )
            throw Error("inspection_project_actor_unaccounted");
        } else if (
          !["created", "exited"].includes(row.State.Status) ||
          row.State.Pid !== 0
        )
          throw Error("inspection_assessor_state_invalid");
        if (row.State.Paused || row.State.Restarting)
          throw Error("inspection_assessor_state_invalid");
        const service = renderDeployment({
          installationId: input.installationId,
          poolId: request.poolId,
          sourceStoreId: request.sourceStoreId,
          serviceUid: request.serviceUid,
          serviceGid: request.serviceGid,
          commandImage: request.image,
          images: input.images,
        }).services["runtime-tool"];
        const environment = Object.fromEntries(
          (image?.Config?.Env ?? []).map((value) => {
            const index = value.indexOf("=");
            return [value.slice(0, index), value.slice(index + 1)];
          }),
        );
        Object.assign(environment, service.environment);
        const actualEnvironment = Object.fromEntries(
          (row.Config.Env ?? []).map((value) => {
            const index = value.indexOf("=");
            return [value.slice(0, index), value.slice(index + 1)];
          }),
        );
        const host = row.HostConfig;
        if (
          !row.Config.Healthcheck ||
          !exact(row.Config.Healthcheck, ["Test"]) ||
          JSON.stringify(row.Config.Healthcheck.Test) !== '["NONE"]'
        )
          throw Error("inspection_assessor_healthcheck_changed");
        const empty = (value) =>
          value == null ||
          (Array.isArray(value)
            ? value.length === 0
            : Object.keys(value).length === 0);
        if (
          host.AutoRemove ||
          host.ReadonlyRootfs !== false ||
          row.RestartCount !== 0 ||
          host.UTSMode ||
          host.UsernsMode ||
          JSON.stringify(host.GroupAdd) !== JSON.stringify(service.group_add) ||
          ["Binds", "VolumesFrom", "Links", "ExtraHosts", "PortBindings"].some(
            (key) => !empty(host[key]),
          )
        )
          throw Error("inspection_assessor_configuration_changed");
        if (
          row.Image !== image?.Id ||
          row.Config.User !== `${request.serviceUid}:${request.serviceGid}` ||
          JSON.stringify(row.Config.Entrypoint) !== '["node"]' ||
          JSON.stringify(row.Config.Cmd) !==
            '["scripts/concord-setup/runtime-tool.mjs"]' ||
          row.Config.WorkingDir !== "/app" ||
          row.Config.Tty ||
          (row.Config.Env ?? []).length !==
            Object.keys(actualEnvironment).length ||
          digest(actualEnvironment) !== digest(environment) ||
          host.Privileged ||
          host.RestartPolicy?.Name !== "no" ||
          host.NetworkMode !== "concord-pilot_default" ||
          host.PidMode ||
          !["private", ""].includes(host.IpcMode) ||
          host.CapAdd?.length ||
          JSON.stringify(host.CapDrop) !== '["ALL"]' ||
          host.Devices?.length ||
          host.DeviceRequests?.length ||
          JSON.stringify([...(host.SecurityOpt ?? [])].sort()) !==
            JSON.stringify([...service.security_opt].sort())
        )
          throw Error("inspection_assessor_configuration_changed");
        if (
          !Array.isArray(row.Mounts) ||
          row.Mounts.length !== service.volumes.length ||
          service.volumes.some(
            (expected) =>
              row.Mounts.filter(
                (actual) =>
                  actual.Type === "bind" &&
                  actual.Source === expected.source &&
                  actual.Destination === expected.target &&
                  actual.RW === !expected.read_only &&
                  actual.Propagation === "rprivate",
              ).length !== 1,
          )
        )
          throw Error("inspection_assessor_mounts_changed");
        classification = "nondispatch-assessor";
      }
      return {
        id: row.Id,
        name: row.Name,
        createdAt: row.Created,
        role,
        classification,
        state: row.State,
        configurationHash: containerConfiguration(row),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function retireAssessors(input, dependencies = {}) {
  const observed = await inspectDocker(input, dependencies),
    execute = dependencies.run ?? run;
  const docker = (args) =>
    execute("/usr/bin/docker", ["--host", input.endpoint, ...args], {
      PATH: "/usr/bin:/bin",
      LANG: "C",
      DOCKER_CONFIG: "/etc/concord/deployments/concord-pilot/docker-client",
    });
  const retired = [];
  for (const actor of observed.census.filter(
    (actor) => actor.classification === "nondispatch-assessor",
  )) {
    if (actor.state.Running) docker(["container", "wait", actor.id]);
    const rows = JSON.parse(docker(["container", "inspect", actor.id]));
    const current = rows.length === 1 ? rows[0] : null;
    if (
      !current ||
      current.Id !== actor.id ||
      current.Created !== actor.createdAt ||
      current.State.Running ||
      current.State.Pid !== 0 ||
      current.State.StartedAt !== actor.state.StartedAt ||
      containerConfiguration(current) !== actor.configurationHash
    )
      throw Error("inspection_assessor_changed");
    docker(["container", "rm", actor.id]);
    retired.push(actor.id);
  }
  return { retired };
}

export async function inspectFreshPostgres(execute, expected, fresh = true) {
  const tables = [
    ["command_requests", "id,digest,request,status"],
    ["command_policy_decisions", "id,command_digest,outcome"],
    [
      "command_executions",
      "operation_id,policy_decision_id,command_digest,signed_body_digest,state,cancellation_operation_id,result",
    ],
    [
      "command_source_targets",
      "execution_operation_id,descriptor_digest,state",
    ],
    [
      "command_source_deliveries",
      "request_operation_id,execution_operation_id,state",
    ],
    ["job_outbox", "id,queue,payload,dispatched_at,available_at,created_at"],
    ["pgboss.job", "id,name,data,state"],
  ];
  const counts = tables
    .map(
      ([table, columns]) =>
        `(select count(*) from (select ${columns} from ${table}${table === "job_outbox" ? " where queue in ('command-execute','command-cancel','command-source-reconcile','analysis-command-resume')" : ""}${fresh ? "" : " limit 0"}) checked)`,
    )
    .join("+");
  const query = `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='10s'; SELECT json_build_object('metadata',json_build_object('database',current_database(),'database_oid',(select oid::text from pg_database where datname=current_database()),'system_identifier',(select system_identifier::text from pg_control_system()),'snapshot',pg_current_snapshot()::text,'wal_position',pg_current_wal_lsn()::text),'installation',(select row_to_json(i) from pilot_installations i where singleton=1),'count',${counts},'queueVersion',(select version from pgboss.version),'queues',(select json_agg(json_build_object('name',name) order by name) from pgboss.queue)); COMMIT;`;
  const response = JSON.parse((await execute(query)).trim());
  const installation = response.installation;
  if (
    !installation ||
    installation.id !== expected.installationId ||
    installation.plan_hash !== expected.planHash ||
    installation.source_hash !== expected.sourceHash ||
    installation.database_oid !== response.metadata.database_oid ||
    installation.database_system_identifier !==
      response.metadata.system_identifier
  )
    throw Error("inspection_database_authority_changed");
  const database = {
    database: response.metadata.database,
    databaseOid: response.metadata.database_oid,
    systemIdentifier: response.metadata.system_identifier,
  };
  if (
    expected.database &&
    Object.entries(expected.database).some(
      ([key, value]) => database[key] !== value,
    )
  )
    throw Error("inspection_database_authority_changed");
  const requiredQueues = [
    "workspace-created",
    "repository-synchronize",
    "context-draft-publish",
    "context-review-open",
    "context-reindex",
    "application-reindex",
    "forgejo-webhook",
    "analysis-session",
    "command-review-expire",
    "analysis-command-resume",
    "command-execute",
    "command-cancel",
    "command-source-reconcile",
    "penpot-synchronize",
    "penpot-webhook",
    "penpot-poll",
  ];
  // pg-boss 12.29.0 in pnpm-lock.yaml uses schema 39. The PostgreSQL test
  // exercises the actual locked constructor, so dependency updates check this.
  if (response.queueVersion !== 39)
    throw Error("inspection_queue_schema_changed");
  if (
    requiredQueues.some(
      (name) => !response.queues?.some((queue) => queue.name === name),
    )
  )
    throw Error("inspection_queue_schema_changed");
  if (!fresh) return { database, queues: response.queues };
  if (response.count !== 0 || response.queues?.length !== 16)
    throw Error("inspection_postgres_not_fresh");
  const records = {
    databaseIdentity: {
      database: response.metadata.database,
      oid: response.metadata.database_oid,
      systemIdentifier: response.metadata.system_identifier,
    },
    executions: [],
    outbox: [],
    targets: [],
    deliveries: [],
    queueInstalled: true,
    queue: [],
    nonExecutableCommands: [],
    requests: [],
    decisions: [],
  };
  return {
    postgres: {
      version: "command-postgres-assessment-v1",
      metadata: response.metadata,
      records,
      digest: digest(records),
    },
    queueDigest: sha(JSON.stringify({ queues: response.queues, jobs: 0 })),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 1048576) throw Error("inspection_input_too_large");
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const value =
      input.kind === "runtime"
        ? await inspectRuntime(input)
        : input.kind === "docker"
          ? await inspectDocker(input)
          : input.kind === "retire-assessors"
            ? await retireAssessors(input)
            : input.kind === "render"
              ? renderDeployment(input.deployment)
              : input.kind === "transport"
                ? renderTransport(input.fixtureId)
                : undefined;
    if (!value) throw Error("inspection_kind_invalid");
    process.stdout.write(JSON.stringify(value) + "\n");
  } catch {
    console.error("trusted_inspection_failed");
    process.exitCode = 3;
  }
}
