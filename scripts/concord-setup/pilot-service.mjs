import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { digest } from "./plan.mjs";
import {
  assertEmergencyOpen,
  readEmergency,
  guardedStart,
} from "./emergency-gate.mjs";

export function containerConfiguration(row) {
  return digest({
    image: row.Image,
    user: row.Config.User,
    labels: row.Config.Labels,
    command: row.Config.Cmd,
    entrypoint: row.Config.Entrypoint,
    environment: row.Config.Env,
    host: row.HostConfig,
    mounts: row.Mounts,
  });
}

function runDocker(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/docker", args, {
      cwd: "/",
      env: {
        PATH: "/usr/bin:/bin",
        LANG: "C",
        DOCKER_CONFIG: "/etc/concord/deployments/concord-pilot/docker-client",
      },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > 8388608) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.once("error", () => {
      clearTimeout(timer);
      reject(Error("pilot_docker_failed"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || size > 8388608) reject(Error("pilot_docker_failed"));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

export async function serviceTask(configuration, action, dependencies = {}) {
  const run = dependencies.run ?? runDocker,
    wait = dependencies.wait ?? delay;
  if (
    process.getuid() === 0 ||
    configuration.version !== "concord-service-control-v1" ||
    ![
      "inspect",
      "verify_ready",
      "start_infrastructure",
      "start_runner",
      "start_application",
      "stop",
    ].includes(action) ||
    !configuration.endpoint?.startsWith("unix:///") ||
    !/^[a-f0-9]{64}$/.test(configuration.sourceHash) ||
    !/^[a-f0-9-]{36}$/.test(configuration.installationId) ||
    !Array.isArray(configuration.containers) ||
    !configuration.containers.length
  )
    throw Error("pilot_service_control_invalid");
  const prefix = ["--host", configuration.endpoint];
  const info = JSON.parse(
    await run([...prefix, "info", "--format", "{{json .}}"]),
  );
  if (
    info.ID !== configuration.daemonId ||
    info.SecurityOptions?.some((value) => value.includes("rootless"))
  )
    throw Error("pilot_docker_identity_changed");
  const expectedIds = configuration.containers.map((value) => value.id).sort();
  if (action === "stop") {
    const result = {
      ok: true,
      stopped: [],
      missing: [],
      changed: [],
      failed: [],
    };
    for (const expected of [
      ...configuration.containers,
      ...(configuration.actors ?? []),
    ]) {
      if (
        !/^[a-f0-9]{64}$/.test(expected.id ?? "") ||
        !expected.configurationHash
      ) {
        result.changed.push(expected.id ?? "invalid");
        continue;
      }
      try {
        const present = (
          await run([
            ...prefix,
            "container",
            "ls",
            "--all",
            "--no-trunc",
            "--filter",
            `id=${expected.id}`,
            "--format",
            "{{.ID}}",
          ])
        )
          .trim()
          .split("\n")
          .filter(Boolean);
        if (!present.includes(expected.id)) {
          result.missing.push(expected.id);
          continue;
        }
        const rows = JSON.parse(
          await run([...prefix, "container", "inspect", expected.id]),
        );
        const row = rows.length === 1 ? rows[0] : null;
        if (
          !row ||
          row.Id !== expected.id ||
          row.Image !== expected.image ||
          row.Config.User !== expected.user ||
          row.Config.Labels?.["concord.installation"] !==
            configuration.installationId ||
          (expected.service &&
            (row.Config.Labels?.["com.docker.compose.project"] !==
              "concord-pilot" ||
              row.Config.Labels?.["com.docker.compose.service"] !==
                expected.service)) ||
          (expected.fixtureId &&
            row.Config.Labels?.["concord.acceptance.fixture"] !==
              expected.fixtureId) ||
          containerConfiguration(row) !== expected.configurationHash
        ) {
          result.changed.push(expected.id);
          continue;
        }
        await run([
          ...prefix,
          "container",
          "stop",
          "--time",
          "30",
          expected.id,
        ]);
        const [after] = JSON.parse(
          await run([...prefix, "container", "inspect", expected.id]),
        );
        if (after?.State.Running || after?.State.Pid !== 0) {
          result.failed.push(expected.id);
          continue;
        }
        result.stopped.push(expected.id);
      } catch {
        result.failed.push(expected.id);
      }
    }
    result.ok = ![result.missing, result.changed, result.failed].some(
      (rows) => rows.length,
    );
    return result;
  }
  const check =
    dependencies.emergency ??
    (async (generation) => {
      const root =
        "/etc/concord/deployments/concord-pilot/maintenance/emergency";
      if (
        action === "start_infrastructure" &&
        configuration.recoveryStopGeneration !== undefined
      ) {
        const state = await readEmergency(root, configuration.installationId);
        if (
          !state.active ||
          state.generation !== configuration.recoveryStopGeneration ||
          (generation !== undefined && generation !== state.generation)
        )
          throw Error("emergency_generation_changed");
        return state.generation;
      }
      return assertEmergencyOpen(
        root,
        configuration.installationId,
        generation,
      );
    });
  const services = configuration.containers.map((value) => value.service);
  if (
    configuration.containers.some(
      (value) =>
        typeof value.user !== "string" ||
        !/^[1-9][0-9]*:[1-9][0-9]*$/.test(value.user),
    )
  )
    throw Error("pilot_service_user_invalid");
  if (
    !["postgres", "forgejo", "api", "worker", "runner", "web"].every((role) =>
      services.includes(role),
    ) ||
    new Set(services).size !== services.length ||
    services.some(
      (role) =>
        ![
          "postgres",
          "forgejo",
          "api",
          "worker",
          "runner",
          "web",
          "command-transport",
        ].includes(role),
    )
  )
    throw Error("pilot_service_set_invalid");
  if (
    new Set(expectedIds).size !== expectedIds.length ||
    expectedIds.some((id) => !/^[a-f0-9]{64}$/.test(id))
  )
    throw Error("pilot_container_ids_invalid");
  const projectIds = (
    await run([
      ...prefix,
      "container",
      "ls",
      "--all",
      "--no-trunc",
      "--filter",
      "label=com.docker.compose.project=concord-pilot",
      "--format",
      "{{.ID}}",
    ])
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .sort();
  if (
    action === "stop"
      ? expectedIds.some((id) => !projectIds.includes(id))
      : JSON.stringify(projectIds) !== JSON.stringify(expectedIds)
  )
    throw Error("pilot_project_ownership_changed");
  const inspect = async () => {
    const rows = JSON.parse(
      await run([...prefix, "container", "inspect", ...expectedIds]),
    );
    if (rows.length !== expectedIds.length)
      throw Error("pilot_container_missing");
    for (const row of rows) {
      const expected = configuration.containers.find(
        (value) => value.id === row.Id,
      );
      if (
        !expected ||
        row.Image !== expected.image ||
        row.Config.User !== expected.user ||
        row.Config.Labels?.["com.docker.compose.project"] !== "concord-pilot" ||
        row.Config.Labels?.["concord.installation"] !==
          configuration.installationId ||
        row.Config.Labels?.["com.docker.compose.service"] !==
          expected.service ||
        row.HostConfig.Privileged ||
        row.HostConfig.RestartPolicy.Name !== "no" ||
        containerConfiguration(row) !== expected.configurationHash
      )
        throw Error("pilot_container_configuration_changed");
    }
    return rows;
  };
  let rows = await inspect();
  if (action.startsWith("start_") || action === "verify_ready") await check();
  const checkedStart = async (args, ids) =>
    guardedStart(
      check,
      () => run(args),
      async () => {
        await run([...prefix, "container", "stop", "--time", "30", ...ids]);
      },
    );
  const directory = "/etc/concord/deployments/concord-pilot",
    snapshot = `/usr/local/libexec/concord-setup/${configuration.sourceHash}`;
  const compose = [
    ...prefix,
    "compose",
    "--project-name",
    "concord-pilot",
    "--env-file",
    `${directory}/pilot.env`,
    "--project-directory",
    snapshot,
    "-f",
    `${snapshot}/compose.yaml`,
    "-f",
    `${snapshot}/compose.runner-rootless.yaml`,
    "-f",
    `${directory}/pilot.override.yaml`,
  ];
  if (action === "start_infrastructure") {
    const roles = ["postgres", "forgejo"];
    const ids = configuration.containers
      .filter((row) => roles.includes(row.service))
      .map((row) => row.id);
    await checkedStart([...prefix, "container", "start", ...ids], ids);
    for (let attempt = 0; attempt < 120; attempt++) {
      await check();
      rows = await inspect();
      if (
        rows
          .filter((row) => ids.includes(row.Id))
          .every(
            (row) =>
              row.State.Running && row.State.Health?.Status === "healthy",
          )
      )
        return { infrastructureReady: true };
      await wait(500);
    }
    throw Error("pilot_infrastructure_not_ready");
  } else if (action === "verify_ready") {
    const required = rows.filter((row) =>
      ["api", "worker", "runner", "web"].includes(
        row.Config.Labels["com.docker.compose.service"],
      ),
    );
    if (
      required.some(
        (row) => !row.State.Running || row.State.Health?.Status !== "healthy",
      )
    )
      return { ready: false };
    const runner = configuration.containers.find(
      (row) => row.service === "runner",
    );
    const capabilities = JSON.parse(
      await run([
        ...prefix,
        "exec",
        "--user",
        runner.user,
        runner.id,
        "node",
        "scripts/concord-setup/capabilities-health.mjs",
      ]),
    );
    return {
      ready: capabilities.execution === true && capabilities.reason === "ready",
    };
  } else if (action === "start_runner") {
    if (
      rows.some(
        (row) =>
          ["api", "worker", "web", "command-transport"].includes(
            row.Config.Labels["com.docker.compose.service"],
          ) && row.State.Running,
      )
    ) {
      const ready = await serviceTask(
        configuration,
        "verify_ready",
        dependencies,
      );
      if (!ready.ready) throw Error("pilot_ingress_not_closed");
      return ready;
    }
    if (
      rows
        .filter((row) =>
          ["postgres", "forgejo"].includes(
            row.Config.Labels["com.docker.compose.service"],
          ),
        )
        .some(
          (row) => !row.State.Running || row.State.Health?.Status !== "healthy",
        )
    )
      throw Error("pilot_infrastructure_not_ready");
    await checkedStart(
      [
        ...compose,
        "up",
        "-d",
        "--no-deps",
        "--no-recreate",
        "--no-build",
        "--pull",
        "never",
        "runner",
      ],
      configuration.containers
        .filter((row) => row.service === "runner")
        .map((row) => row.id),
    );
    const runner = configuration.containers.find(
      (row) => row.service === "runner",
    );
    if (!runner) throw Error("pilot_runner_missing");
    let ready = false;
    const deadline = Date.now() + 620000;
    while (Date.now() < deadline) {
      await check();
      try {
        const result = JSON.parse(
          await run([
            ...prefix,
            "exec",
            "--user",
            runner.user,
            runner.id,
            "node",
            "scripts/concord-setup/capabilities-health.mjs",
          ]),
        );
        if (result.execution === true && result.reason === "ready") {
          ready = true;
          break;
        }
      } catch {}
      await wait(1000);
    }
    if (!ready) throw Error("pilot_runner_not_ready");
    rows = await inspect();
  } else if (action === "start_application") {
    await checkedStart(
      [
        ...compose,
        "up",
        "-d",
        "--no-deps",
        "--no-recreate",
        "--no-build",
        "--pull",
        "never",
        "api",
        "worker",
        "web",
      ],
      configuration.containers
        .filter((row) => ["api", "worker", "web"].includes(row.service))
        .map((row) => row.id),
    );
    rows = await inspect();
    if (
      rows
        .filter((row) =>
          ["api", "worker", "runner", "web"].includes(
            row.Config.Labels["com.docker.compose.service"],
          ),
        )
        .some((row) => !row.State.Running)
    )
      throw Error("pilot_application_not_started");
  }
  return {
    version: "concord-service-observation-v1",
    installationId: configuration.installationId,
    daemonId: info.ID,
    action,
    containers: rows.map((row) => ({
      id: row.Id,
      image: row.Image,
      service: row.Config.Labels["com.docker.compose.service"],
      running: row.State.Running,
      pid: row.State.Pid,
      startedAt: row.State.StartedAt,
      finishedAt: row.State.FinishedAt,
      configurationHash: containerConfiguration(row),
    })),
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
      if (size > 1048576) throw Error();
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    process.stdout.write(
      JSON.stringify(await serviceTask(input.configuration, input.action)) +
        "\n",
    );
  } catch {
    console.error("pilot_service_control_refused");
    process.exitCode = 3;
  }
}
