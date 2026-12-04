import { digest } from "./plan.mjs";
import { containerConfiguration } from "./pilot-service.mjs";
import { assertEmergencyOpen } from "./emergency-gate.mjs";

const pairs = (values) =>
  Object.fromEntries(
    (values ?? []).map((value) => {
      const index = value.indexOf("=");
      if (index < 1) throw Error("launch_environment_invalid");
      return [value.slice(0, index), value.slice(index + 1)];
    }),
  );
const empty = (value) =>
  value == null ||
  (Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0);

export async function dockerLaunchEngine(args, environment, run, emergency) {
  if (
    args[0] !== "--host" ||
    !args[1].startsWith("unix:///") ||
    args[2] !== "create"
  )
    throw Error("launch_command_invalid");
  const prefix = args.slice(0, 2),
    options = {
      labels: [],
      env: [],
      mounts: [],
      security: [],
      caps: [],
      tmpfs: [],
    };
  let index = 3;
  const fields = {
    "--name": "name",
    "--user": "user",
    "--network": "network",
    "--restart": "restart",
    "--log-driver": "log",
    "--entrypoint": "entrypoint",
    "--pull": "pull",
  };
  const lists = {
    "--label": "labels",
    "--env": "env",
    "--mount": "mounts",
    "--security-opt": "security",
    "--cap-drop": "caps",
    "--tmpfs": "tmpfs",
  };
  while (args[index]?.startsWith("--")) {
    const flag = args[index++];
    if (flag === "--read-only") {
      options.readonly = true;
      continue;
    }
    if (!fields[flag] && !lists[flag]) throw Error("launch_option_invalid");
    const value = args[index++];
    if (typeof value !== "string") throw Error("launch_option_invalid");
    if (lists[flag]) options[lists[flag]].push(value);
    else options[fields[flag]] = value;
  }
  const imageReference = args[index++],
    command = args.slice(index);
  const call = async (values) => {
    const result = await run([...prefix, ...values], environment);
    if (result.code !== 0) throw Error("launch_docker_failed");
    return result.stdout;
  };
  const images = JSON.parse(await call(["image", "inspect", imageReference]));
  if (
    images.length !== 1 ||
    !/^sha256:[a-f0-9]{64}$/.test(images[0].Id) ||
    !empty(images[0].Config?.Volumes)
  )
    throw Error("launch_image_invalid");
  const image = images[0];
  const variables = pairs(image.Config.Env);
  for (const variable of options.env) {
    const split = variable.indexOf("=");
    const name = split < 0 ? variable : variable.slice(0, split);
    const value = split < 0 ? environment[name] : variable.slice(split + 1);
    if (typeof value !== "string") throw Error("launch_environment_missing");
    variables[name] = value;
  }
  const expected = {
    name: options.name,
    image: image.Id,
    user: options.user,
    command: command.length ? command : image.Config.Cmd,
    entrypoint: options.entrypoint
      ? [options.entrypoint]
      : image.Config.Entrypoint,
    workingDir: image.Config.WorkingDir,
    environment: variables,
    labels: { ...image.Config.Labels, ...pairs(options.labels) },
    network: options.network,
    readonly: options.readonly === true,
    security: options.security,
    caps: options.caps,
    restart: options.restart ?? "no",
    log: options.log,
    mounts: options.mounts.map((text) =>
      pairs(
        text
          .split(",")
          .map((value) => (value === "readonly" ? "readonly=true" : value)),
      ),
    ),
    tmpfs: pairs(options.tmpfs.map((value) => value.replace(":", "="))),
  };
  expected.log ??= null;
  expected.command ??= null;
  expected.entrypoint ??= null;
  expected.workingDir ??= "";
  const verify = async (actor) => {
    const row = actor.row,
      host = row.HostConfig,
      config = row.Config;
    if (
      digest(config.Healthcheck ?? null) !==
      digest(image.Config.Healthcheck ?? null)
    )
      throw Error("launch_healthcheck_changed");
    if (
      row.Name?.replace(/^\//, "") !== expected.name ||
      row.Image !== expected.image ||
      config.User !== expected.user ||
      digest(config.Cmd) !== digest(expected.command) ||
      digest(config.Entrypoint) !== digest(expected.entrypoint) ||
      config.WorkingDir !== expected.workingDir ||
      config.Tty ||
      digest(pairs(config.Env)) !== digest(expected.environment) ||
      (config.Env ?? []).length !== Object.keys(expected.environment).length ||
      digest(config.Labels) !== digest(expected.labels) ||
      host.Privileged ||
      host.AutoRemove ||
      host.ReadonlyRootfs !== expected.readonly ||
      host.NetworkMode !== expected.network ||
      host.RestartPolicy?.Name !== expected.restart ||
      (expected.log && host.LogConfig?.Type !== expected.log) ||
      digest([...(host.SecurityOpt ?? [])].sort()) !==
        digest([...expected.security].sort()) ||
      digest([...(host.CapDrop ?? [])].sort()) !==
        digest([...expected.caps].sort()) ||
      host.PidMode ||
      host.UTSMode ||
      host.UsernsMode ||
      !["private", ""].includes(host.IpcMode) ||
      [
        "CapAdd",
        "GroupAdd",
        "Devices",
        "DeviceRequests",
        "Binds",
        "VolumesFrom",
        "Links",
        "ExtraHosts",
        "PortBindings",
      ].some((key) => !empty(host[key])) ||
      digest(host.Tmpfs ?? {}) !== digest(expected.tmpfs)
    )
      throw Error("launch_container_configuration_changed");
    if (
      row.Mounts?.length !== expected.mounts.length ||
      expected.mounts.some(
        (mount) =>
          row.Mounts.filter(
            (actual) =>
              actual.Type === "bind" &&
              actual.Source === mount.src &&
              actual.Destination === mount.dst &&
              actual.RW === (mount.readonly !== "true") &&
              actual.Propagation === "rprivate",
          ).length !== 1,
      )
    )
      throw Error("launch_container_mounts_changed");
  };
  const inspect = async (id) => {
    const rows = JSON.parse(await call(["container", "inspect", id]));
    if (rows.length !== 1 || !/^([a-f0-9]{64})$/.test(rows[0].Id))
      throw Error("launch_container_missing");
    const row = rows[0];
    if (row.State.Paused || row.State.Restarting || row.RestartCount !== 0)
      throw Error("launch_container_restarted");
    const phase = row.State.Running
      ? "running"
      : row.State.Status === "created"
        ? "created"
        : row.State.Status === "exited"
          ? "exited"
          : "invalid";
    return {
      identity: {
        id: row.Id,
        createdAt: row.Created,
        configurationHash: containerConfiguration(row),
      },
      phase,
      startedAt: row.State.StartedAt,
      row,
    };
  };
  return {
    configurationDigest: digest(expected),
    name: expected.name,
    image: expected.image,
    verify,
    inspect,
    check:
      emergency ??
      ((generation) =>
        assertEmergencyOpen(
          "/etc/concord/deployments/concord-pilot/maintenance/emergency",
          expected.labels["concord.installation"],
          generation,
        )),
    stop: async (id) => {
      await call(["container", "stop", "--time", "30", id]);
    },
    find: async (name) => {
      const ids = (
        await call([
          "container",
          "ls",
          "--all",
          "--no-trunc",
          "--filter",
          `name=^/${name}$`,
          "--format",
          "{{.ID}}",
        ])
      )
        .trim()
        .split("\n")
        .filter(Boolean);
      if (!ids.length) return null;
      if (ids.length !== 1) throw Error("launch_name_ambiguous");
      return inspect(ids[0]);
    },
    create: async () => {
      const result = await run(args, environment);
      if (result.code !== 0 || !/^[a-f0-9]{64}$/.test(result.stdout.trim()))
        throw Error("launch_create_unresolved");
      return inspect(result.stdout.trim());
    },
    start: async (id) => {
      await call(["container", "start", id]);
    },
  };
}
