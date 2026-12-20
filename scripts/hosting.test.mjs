import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("published Compose installation and legacy upgrade", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "concord-hosting-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const options = {
    cwd,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    stdio: "pipe",
  };
  const file = join(cwd, ".env");
  const script = fileURLToPath(new URL("./init-env.sh", import.meta.url));
  const init = (...args) => execFileSync("bash", [script, ...args], options);
  const config = () =>
    JSON.parse(
      execFileSync(
        "docker",
        [
          "compose",
          "--env-file",
          file,
          "-f",
          fileURLToPath(new URL("../compose.yaml", import.meta.url)),
          "--profile",
          "*",
          "config",
          "--format",
          "json",
        ],
        options,
      ),
    ).services;

  const revision = "a".repeat(40);
  assert.throws(() => init("latest", "concord.example.org"));
  assert.throws(() => init(revision, "example.org\nCOOKIE_SECURE=false"));
  assert.equal(init(revision, "concord.example.org").length, 0);
  const original = readFileSync(file, "utf8");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => init("latest"));
  assert.equal(readFileSync(file, "utf8"), original);
  const services = config();
  assert.equal(services.web.image, `ghcr.io/razzeee/concord-web:${revision}`);
  const api = services.api.environment;
  assert.equal(api.WEB_ORIGIN, "https://concord.example.org");
  assert.equal(api.COOKIE_SECURE, "true");
  assert.equal(api.CONCORD_REGISTRATION_MODE, "closed");
  for (const service of Object.values(services)) {
    for (const port of service.ports ?? [])
      assert.equal(port.host_ip, "127.0.0.1");
  }
  const password = services.postgres.environment.POSTGRES_PASSWORD;
  assert.match(password, /^[0-9a-f]{64}$/);
  assert.equal(
    api.DATABASE_URL,
    `postgres://concord:${password}@postgres:5432/concord`,
  );
  assert.equal(services.worker.environment.DATABASE_URL, api.DATABASE_URL);
  assert.equal(services.runner.environment.DATABASE_URL, undefined);
  const penpot = services["penpot-backend"].environment;
  assert.match(penpot.PENPOT_DATABASE_PASSWORD, /^[0-9a-f]{64}$/);
  assert.match(penpot.PENPOT_SECRET_KEY, /^[0-9a-f]{64}$/);
  assert.notEqual(penpot.PENPOT_DATABASE_PASSWORD, password);
  assert.equal(
    penpot.PENPOT_DATABASE_PASSWORD,
    services["penpot-postgres"].environment.POSTGRES_PASSWORD,
  );
  assert.equal(
    penpot.PENPOT_SECRET_KEY,
    services["penpot-exporter"].environment.PENPOT_SECRET_KEY,
  );

  rmSync(file);
  init("latest");
  const local = config();
  assert.notEqual(local.postgres.environment.POSTGRES_PASSWORD, password);
  assert.equal(local.api.environment.COOKIE_SECURE, "false");
  writeFileSync(
    file,
    "REPOSITORY_ENCRYPTION_KEY=fixture\nRUNNER_TOKEN=fixture\nPOSTGRES_PORT=15432\n",
  );
  const legacy = config();
  assert.equal(legacy.postgres.environment.POSTGRES_PASSWORD, "");
  assert.equal(legacy.postgres.ports[0].published, "15432");
  assert.equal(
    legacy.api.environment.DATABASE_URL,
    "postgres://concord:concord@postgres:5432/concord",
  );
  assert.equal(
    legacy.worker.environment.DATABASE_URL,
    legacy.api.environment.DATABASE_URL,
  );
});
