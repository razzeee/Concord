import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDeployment } from "./compose.mjs";

test("pilot override replaces ports, database settings, users and secret-bearing healthchecks", () => {
  const id = "11111111-1111-4111-8111-111111111111",
    image = "sha256:" + "a".repeat(64);
  const result = renderDeployment({
    installationId: id,
    poolId: id,
    sourceStoreId: id,
    serviceUid: 999,
    serviceGid: 999,
    commandImage: "localhost/concord/command@sha256:" + "b".repeat(64),
    images: Object.fromEntries(
      ["api", "worker", "runner", "web", "postgres", "forgejo"].map((key) => [
        key,
        image,
      ]),
    ),
  });
  assert.match(
    result.compose,
    /ports: !override \["127\.0\.0\.1:14180:8080"\]/,
  );
  assert.match(
    result.compose,
    /ports: !override \["127\.0\.0\.1:13000:3000"\]/,
  );
  assert.equal(
    (result.compose.match(/ports: !override \[\]/g) ?? []).length,
    6,
  );
  assert.ok(
    result.services["runtime-tool"].volumes.some(
      (mount) => mount.source === "/etc/concord" && mount.read_only,
    ),
  );
  assert.equal(
    result.services["runtime-tool"].volumes.some(
      (mount) => mount.source === "/etc/concord/runner-pool.json",
    ),
    false,
  );
  for (const role of ["api", "worker", "runner"]) {
    const service = result.services[role];
    assert.ok(
      service.volumes.some(
        (mount) =>
          mount.source === "/var/lib/concord/app-data/artifacts" &&
          mount.target === service.environment.CONCORD_ARTIFACT_DIR &&
          mount.bind.selinux === "z" &&
          !mount.read_only,
      ),
    );
  }
  assert.match(result.compose, /user: "999:999"/);
  assert.match(result.compose, /user: "70:70"/);
  assert.doesNotMatch(
    result.compose,
    /postgres:\/\/concord:concord|Bearer \$|--password|--secret-key|privileged: true|:Z/,
  );
  for (const service of ["api", "worker", "runner"])
    assert.deepEqual(result.services[service].command, [
      "node",
      "scripts/concord-setup/service-entrypoint.mjs",
      service,
    ]);
  assert.equal(
    result.services.runner.environment.RUNNER_ALLOW_LOCAL_REPOSITORIES,
    "false",
  );
  assert.equal(
    result.services.api.environment.WEB_ORIGIN,
    "http://127.0.0.1:14180",
  );
  assert.equal(result.services.api.environment.COOKIE_SECURE, "false");
  assert.deepEqual(result.services.api.healthcheck.test, [
    "CMD",
    "node",
    "scripts/concord-setup/service-health.mjs",
    "api",
  ]);
  assert.equal(result.services.runner.restart, "no");
  assert.ok(
    result.services.runner.volumes.every(
      (mount) => mount.type === "bind" && mount.bind.create_host_path === false,
    ),
  );
});
