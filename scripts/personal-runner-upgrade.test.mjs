import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

function installation(t) {
  const root = mkdtempSync(join(tmpdir(), "runner-upgrade-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const scripts = join(root, "scripts");
  mkdirSync(scripts);
  symlinkSync(new URL("../packages", import.meta.url), join(root, "packages"));
  symlinkSync(
    new URL("../node_modules", import.meta.url),
    join(root, "node_modules"),
  );
  const cli = join(scripts, "personal-runner.mjs");
  const next = readFileSync(
    new URL("./personal-runner.mjs", import.meta.url),
    "utf8",
  );
  const original = next
    .replace("version = 3;", "version = 2;")
    .replace(
      'name: "werkli-personal-runner"',
      'name: "concord-personal-runner"',
    )
    .replace('[path, "--version", "--werkli"]', '[path, "--version"]');
  writeFileSync(cli, original);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(
    join(scripts, "personal-runner.pub"),
    publicKey.export({ type: "spki", format: "pem" }),
  );
  const candidate = join(root, "release.mjs");
  function publish(source) {
    writeFileSync(candidate, source);
    writeFileSync(
      `${candidate}.sig`,
      sign(null, Buffer.from(source), privateKey),
    );
  }
  publish(next);
  const options = {
    cwd: root,
    env: { XDG_STATE_HOME: root, HOME: root, RUNNER_CHECKOUT_ROOT: root },
    encoding: "utf8",
    timeout: 40000,
  };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], options);
  return {
    root,
    options,
    cli,
    original,
    candidate,
    next,
    run,
    publish,
    pin: join(scripts, "personal-runner.pin"),
  };
}

test("a model needs a built agent package before pairing", (t) => {
  const { root, options, run } = installation(t);
  const packages = join(root, "packages");
  rmSync(packages);
  mkdirSync(packages);
  symlinkSync(
    new URL("../packages/contracts", import.meta.url),
    join(packages, "contracts"),
  );
  options.env.WERKLI_RUNNER_MODEL = "fixture";
  options.env.WERKLI_RUNNER_MODEL_URL = "http://127.0.0.1:8080/v1";
  const result = run("pair", "http://127.0.0.1:1");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pnpm --filter @werkli\/agents\.\.\. build/);
});

test("after a failed and successful offline upgrade the original device can sign a reconnect", async (t) => {
  const { root, options, cli, original, candidate, next, run } =
    installation(t);
  let pulse;
  const server = createServer(async (req, res) => {
    if (req.url === "/api/runner-devices/connect") {
      let body = "";
      for await (const chunk of req) body += chunk;
      pulse = JSON.parse(body);
    }
    res.writeHead(403).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const id = randomUUID();
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const state = join(root, "concord", "runners");
  mkdirSync(state, { recursive: true });
  const device = JSON.stringify({
    origin: `http://127.0.0.1:${server.address().port}`,
    localKey: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  writeFileSync(join(state, id), device, { mode: 0o600 });
  mkdirSync(join(root, "command-state"));
  mkdirSync(join(root, "command-runtime"));
  const operations = join(root, "command-state", "operations.sqlite");
  const runtime = join(root, "command-runtime", "runtime.sqlite");
  writeFileSync(operations, "pending request");
  writeFileSync(runtime, "pending execution");
  function checkState() {
    assert.equal(readFileSync(join(state, id), "utf8"), device);
    assert.equal(readFileSync(operations, "utf8"), "pending request");
    assert.equal(readFileSync(runtime, "utf8"), "pending execution");
  }
  writeFileSync(candidate, next + "\n");
  const altered = run("upgrade", candidate);
  assert.equal(altered.status, 1);
  assert.match(altered.stderr, /signature/);
  assert.equal(readFileSync(cli, "utf8"), original);
  checkState();
  writeFileSync(candidate, next);
  const result = run("upgrade", candidate);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(cli, "utf8"), next);
  assert.deepEqual(JSON.parse(run("--version").stdout), {
    name: "werkli-personal-runner",
    platform: "linux",
    protocol: 1,
    version: 3,
  });
  assert.match(run("upgrade", candidate).stderr, /newer/);
  checkState();
  await assert.rejects(
    promisify(execFile)(process.execPath, [cli, "connect", id], options),
    /Connection denied/,
  );
  assert.equal(pulse.id, id);
  assert.ok(
    verify(
      null,
      Buffer.from(JSON.stringify(["https", id, null, pulse.at])),
      publicKey,
      Buffer.from(pulse.signature, "base64url"),
    ),
  );
});

test("reconnect uses the keyring attributes for the device's state directory", (t) => {
  const { root, options, candidate, run } = installation(t);
  assert.equal(run("upgrade", candidate).status, 0);
  options.env.DBUS_SESSION_BUS_ADDRESS = "fixture";
  options.env.PATH = root;
  writeFileSync(
    join(root, "secret-tool"),
    '#!/bin/sh\nprintf "%s" "$*" > "$HOME/lookup"\nexit 1\n',
    { mode: 0o700 },
  );
  const origin = "https://werkli.example.org";
  const id = randomUUID();
  for (const prefix of ["werkli", "concord"]) {
    const state = join(root, prefix, "runners");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, id), JSON.stringify({ origin }));
    assert.equal(run("connect", id).status, 1);
    assert.equal(
      readFileSync(join(root, "lookup"), "utf8"),
      `lookup ${prefix}-origin ${origin} ${prefix}-runner ${id}`,
    );
    if (prefix === "werkli") rmSync(join(state, id));
  }
  writeFileSync(
    join(root, "werkli", "runners", id),
    JSON.stringify({ origin }),
  );
  rmSync(join(root, "lookup"));
  assert.equal(run("connect", id).status, 1);
  assert.throws(() => readFileSync(join(root, "lookup")), { code: "ENOENT" });
});

test("the operator must change a version pin before upgrading", (t) => {
  const { cli, original, candidate, run, pin } = installation(t);
  writeFileSync(pin, "2\n");
  const blocked = run("upgrade", candidate);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /pin/i);
  assert.equal(readFileSync(pin, "utf8"), "2\n");
  assert.equal(readFileSync(cli, "utf8"), original);
  writeFileSync(pin, "3\n");
  const allowed = run("upgrade", candidate);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(readFileSync(pin, "utf8"), "3\n");
});

test("a signed incompatible release leaves the working CLI in place", (t) => {
  const { cli, original, candidate, next, run, publish } = installation(t);
  publish(next.replace("protocol = 1;", "protocol = 2;"));
  const result = run("upgrade", candidate);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /incompatible/i);
  assert.equal(readFileSync(cli, "utf8"), original);
  assert.equal(JSON.parse(run("--version").stdout).version, 2);
});

test("a broken pin link cannot silently unpin the installation", (t) => {
  const { cli, original, candidate, run, pin } = installation(t);
  symlinkSync("absent", pin);
  assert.equal(run("upgrade", candidate).status, 1);
  assert.equal(readFileSync(cli, "utf8"), original);
});

test("the CLI rejects an untrusted signer, a replay and a release that cannot start", (t) => {
  const { cli, original, candidate, run, publish } = installation(t);
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(
    `${candidate}.sig`,
    sign(null, readFileSync(candidate), privateKey),
  );
  assert.match(run("upgrade", candidate).stderr, /signature/);
  publish(original);
  assert.match(run("upgrade", candidate).stderr, /newer/);
  publish('throw new Error("Missing dependency");');
  assert.match(run("upgrade", candidate).stderr, /Cannot start/);
  assert.equal(readFileSync(cli, "utf8"), original);
});
