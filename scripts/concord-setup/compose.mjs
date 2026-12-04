import { artifactDirectory } from "./plan.mjs";

const deployment = "/etc/concord/deployments/concord-pilot";
const bind = (source, target = source, read_only = false) => ({
  type: "bind",
  source,
  target,
  read_only,
  bind: { create_host_path: false },
});
const health = (role) => ({
  test: ["CMD", "node", "scripts/concord-setup/service-health.mjs", role],
  interval: "3s",
  timeout: "3s",
  retries: 40,
});

export function renderDeployment(input) {
  if (
    ![input.installationId, input.poolId, input.sourceStoreId].every(
      (value) => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value),
    ) ||
    ![input.serviceUid, input.serviceGid].every(
      (value) => Number.isInteger(value) && value > 0,
    ) ||
    !/^[-a-z0-9./:_]+@sha256:[a-f0-9]{64}$/.test(input.commandImage)
  )
    throw Error("deployment_identity_invalid");
  if (
    !["api", "worker", "runner", "web", "postgres", "forgejo"].every((role) =>
      /^(sha256:[a-f0-9]{64}|[-a-z0-9./:_]+@sha256:[a-f0-9]{64})$/.test(
        input.images[role] ?? "",
      ),
    )
  )
    throw Error("deployment_image_unpinned");
  const common = {
    restart: "no",
    labels: { "concord.installation": input.installationId },
    security_opt: ["no-new-privileges:true"],
    cap_drop: ["ALL"],
  };
  const app = (role, uid = 1000, gid = 1000) => ({
    ...common,
    image: input.images[role],
    user: `${uid}:${gid}`,
    group_add: [String(input.serviceGid)],
    entrypoint: [],
    command: ["node", "scripts/concord-setup/service-entrypoint.mjs", role],
    environment: {
      CONCORD_INSTALLATION_ID: input.installationId,
      CONCORD_POOL_ID: input.poolId,
    },
    ports: [],
    volumes: [
      bind(
        `${deployment}/services/${role}.json`,
        "/run/concord/service.json",
        true,
      ),
      bind(`${deployment}/maintenance`, "/run/concord/control", true),
      bind(`${deployment}/maintenance`, `${deployment}/maintenance`, true),
    ],
    healthcheck: health(role),
  });
  const storage = { CONCORD_ARTIFACT_DIR: "/var/lib/concord-artifacts" };
  const services = {
    postgres: {
      ...common,
      image: input.images.postgres,
      user: "70:70",
      environment: {
        POSTGRES_DB: "concord",
        POSTGRES_USER: "concord_install",
        POSTGRES_PASSWORD_FILE: "/run/concord/database-admin",
      },
      ports: [],
      volumes: [
        {
          type: "volume",
          source: "postgres-data",
          target: "/var/lib/postgresql/data",
        },
        bind(
          `${deployment}/services/database-admin`,
          "/run/concord/database-admin",
          true,
        ),
      ],
      healthcheck: {
        test: ["CMD", "pg_isready", "-U", "concord_install", "-d", "concord"],
        interval: "2s",
        timeout: "3s",
        retries: 40,
      },
    },
    forgejo: {
      ...common,
      image: input.images.forgejo,
      user: "1000:1000",
      entrypoint: ["/usr/local/bin/forgejo"],
      command: ["--config", "/run/concord/app.ini", "web"],
      environment: { USER: "git", HOME: "/data/git", GITEA_WORK_DIR: "/data" },
      ports: ["127.0.0.1:13000:3000"],
      volumes: [
        { type: "volume", source: "forgejo-data", target: "/data" },
        bind(
          `${deployment}/services/forgejo.ini`,
          "/run/concord/app.ini",
          true,
        ),
      ],
      healthcheck: {
        test: ["CMD", "curl", "-f", "http://127.0.0.1:3000/api/healthz"],
        interval: "3s",
        timeout: "3s",
        retries: 40,
      },
    },
    api: app("api"),
    worker: app("worker"),
    runner: app("runner", input.serviceUid, input.serviceGid),
    web: {
      ...common,
      image: input.images.web,
      user: "101:101",
      group_add: [String(input.serviceGid)],
      entrypoint: [
        "/usr/bin/flock",
        "--shared",
        "--nonblock",
        "--no-fork",
        "/run/concord/control/ownership.lock",
        "/bin/sh",
        "-ec",
      ],
      command: [
        `test "$(cat /run/concord/control/startup-web)" = "normal:$(cat /proc/sys/kernel/random/boot_id):${input.installationId}"; exec nginx -c /run/concord/nginx.conf -g 'daemon off;'`,
      ],
      environment: {},
      ports: ["127.0.0.1:14180:8080"],
      tmpfs: ["/tmp:rw,nosuid,nodev,mode=1777"],
      volumes: [
        bind(`${deployment}/nginx.conf`, "/run/concord/nginx.conf", true),
        bind(`${deployment}/maintenance`, "/run/concord/control", true),
      ],
    },
  };
  for (const role of ["api", "worker", "runner"]) {
    const mount = bind(artifactDirectory, storage.CONCORD_ARTIFACT_DIR);
    mount.bind.selinux = "z";
    services[role].volumes.push(mount);
  }
  Object.assign(services.api.environment, storage, {
    API_PORT: "4100",
    RUNNER_URL: "http://runner:4102",
    PROVISIONING_FORGEJO_URL: "http://forgejo:3000",
    PUBLIC_API_URL: "http://api:4100",
    WEB_ORIGIN: "http://127.0.0.1:14180",
    COOKIE_SECURE: "false",
  });
  services.web.command[0] =
    'test -f /run/concord/control/emergency/scope.json || exit 1; last=""; for event in /run/concord/control/emergency/stop-*; do if test -f "$event"; then last="${event##*stop-}"; fi; done; if test -n "$last"; then test -f "/run/concord/control/emergency/clear-$last" || exit 1; fi; ' +
    services.web.command[0];
  for (const name of ["forgejo-secret-key", "forgejo-internal", "forgejo-jwt"])
    services.forgejo.volumes.push(
      bind(`${deployment}/services/${name}`, `/run/concord/${name}`, true),
    );
  Object.assign(services.worker.environment, storage, {
    WORKER_PORT: "4101",
    RUNNER_URL: "http://runner:4102",
    RUNNER_SIGNING_KEY_ID: "v1",
    PROVISIONING_FORGEJO_URL: "http://forgejo:3000",
    PUBLIC_API_URL: "http://api:4100",
  });
  Object.assign(services.runner.environment, storage, {
    RUNNER_HOST: "0.0.0.0",
    RUNNER_PORT: "4102",
    INTERNAL_API_URL: "http://api:4100",
    RUNNER_SIGNING_KEY_ID: "v1",
    RUNNER_ROOTLESS_SOCKET: `/run/user/${input.serviceUid}/podman/podman.sock`,
    RUNNER_POOL_CONFIG: "/etc/concord/runner-pool.json",
    RUNNER_WORKSPACE_ROOT: "/srv/concord-workspaces",
    RUNNER_SOURCE_ROOT: "/srv/concord-runner/command-sources",
    RUNNER_CHECKOUT_ROOT: "/srv/concord-runner",
    RUNNER_COMMAND_IMAGE: input.commandImage,
    RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS: "http://forgejo:3000",
    RUNNER_ALLOW_LOCAL_REPOSITORIES: "false",
  });
  services.runner.security_opt = [
    "no-new-privileges:true",
    "label=type:concord_runner.process",
  ];
  services.runner.volumes.push(
    bind(deployment, deployment, true),
    bind(`/run/user/${input.serviceUid}/podman/podman.sock`),
    bind(
      "/etc/concord/runner-pool.json",
      "/etc/concord/runner-pool.json",
      true,
    ),
    bind("/srv/concord-runner"),
    bind("/srv/concord-runner/command-sources"),
    bind("/srv/concord-workspaces"),
  );
  Object.assign(services.runner.environment, {
    CONCORD_SOURCE_STORE_ID: input.sourceStoreId,
    RUNNER_ISOLATION_POOL_ID: input.poolId,
  });
  services["command-transport"] = {
    ...app("runner"),
    image: input.images.runner,
    user: "1000:1000",
    profiles: ["acceptance"],
    command: [
      "node",
      "scripts/concord-setup/service-entrypoint.mjs",
      "command-transport",
    ],
    environment: {
      CONCORD_INSTALLATION_ID: input.installationId,
      CONCORD_POOL_ID: input.poolId,
      TARGET_RUNNER_URL: "http://runner:4102",
    },
    ports: ["127.0.0.1:14103:4103"],
    volumes: [
      bind(
        `${deployment}/services/command-transport.json`,
        "/run/concord/service.json",
        true,
      ),
      bind(`${deployment}/maintenance`, "/run/concord/control", true),
      bind(`${deployment}/maintenance`, `${deployment}/maintenance`, true),
    ],
    healthcheck: health("command-transport"),
  };
  services["pilot-tool"] = {
    ...app("worker"),
    image: input.images.worker,
    profiles: ["bootstrap"],
    command: ["node", "scripts/concord-setup/application-tool.mjs"],
    environment: { CONCORD_INSTALLATION_ID: input.installationId },
    ports: [],
    volumes: [
      bind(
        `${deployment}/services/pilot-tool.json`,
        "/run/concord/service.json",
        true,
      ),
      bind(`${deployment}/maintenance`, "/run/concord/control", true),
    ],
    healthcheck: { disable: true },
  };
  services["runtime-tool"] = {
    ...services.runner,
    profiles: ["bootstrap"],
    command: ["node", "scripts/concord-setup/runtime-tool.mjs"],
    ports: [],
    volumes: [
      bind(
        `${deployment}/services/runner.json`,
        "/run/concord/service.json",
        true,
      ),
      bind("/etc/concord", "/etc/concord", true),
      bind(`/run/user/${input.serviceUid}/podman/podman.sock`),
      bind("/srv/concord-runner"),
      bind("/srv/concord-runner/command-sources"),
      bind("/srv/concord-workspaces"),
    ],
    healthcheck: { disable: true },
  };
  let compose = "services:\n";
  for (const [role, service] of Object.entries(services)) {
    compose += `  ${role}:\n    build: !reset null\n`;
    for (const [key, value] of Object.entries(service))
      compose += `    ${key}: ${["ports", "volumes", "environment", "entrypoint", "command", "security_opt", "cap_drop", "healthcheck"].includes(key) ? "!override " : ""}${JSON.stringify(value)}\n`;
  }
  compose += `networks:\n  default:\n    labels: ${JSON.stringify({ "concord.installation": input.installationId })}\n`;
  compose += "volumes:\n";
  for (const role of ["postgres", "forgejo"])
    compose += `  ${role}-data:\n    driver: local\n    driver_opts: ${JSON.stringify({ type: "none", o: "bind", device: `/var/lib/concord/app-data/${role}` })}\n    labels: ${JSON.stringify({ "concord.installation": input.installationId })}\n`;
  const environment =
    "REPOSITORY_ENCRYPTION_KEY=loaded-from-protected-file\nRUNNER_TOKEN=loaded-from-protected-file\n" +
    Object.entries({
      RUNNER_SERVICE_UID: input.serviceUid,
      RUNNER_SERVICE_GID: input.serviceGid,
      RUNNER_ROOTLESS_SOCKET: `/run/user/${input.serviceUid}/podman/podman.sock`,
      RUNNER_POOL_CONFIG: "/etc/concord/runner-pool.json",
      RUNNER_WORKSPACE_ROOT: "/srv/concord-workspaces",
      RUNNER_SOURCE_ROOT: "/srv/concord-runner/command-sources",
      RUNNER_CHECKOUT_ROOT: "/srv/concord-runner",
      RUNNER_COMMAND_IMAGE: input.commandImage,
    })
      .map(([key, value]) => `${key}=${value}\n`)
      .join("");
  const nginx =
    "pid /tmp/nginx.pid;\nevents { worker_connections 1024; }\nhttp { include /etc/nginx/mime.types; client_body_temp_path /tmp/client; proxy_temp_path /tmp/proxy; fastcgi_temp_path /tmp/fastcgi; uwsgi_temp_path /tmp/uwsgi; scgi_temp_path /tmp/scgi; include /etc/nginx/conf.d/default.conf; }\n";
  return { compose, environment, nginx, services };
}
