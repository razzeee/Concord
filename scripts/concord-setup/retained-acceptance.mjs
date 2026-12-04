import { spawn } from "node:child_process";
import { access, lstat, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { parsePilotFixture } from "../../tests/fixtures/concord-pilot.mjs";
import { readProcessIdentity } from "./physical-entrypoint.mjs";
import { canonical } from "./plan.mjs";
import { launchOwnedActor } from "./owned-launch.mjs";
import { dockerLaunchEngine } from "./docker-launch.mjs";
import { containerConfiguration } from "./pilot-service.mjs";

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const LEVELS = new Set(["physical", "browser"]);
const ROOT_RPC = new Set([
  "journal",
  "publication",
  "identity",
  "secret",
  "maintenance",
  "report",
  "reclaim",
  "prepare-browser",
  "resume-browser",
  "launch",
]);
const SAFE_ENV =
  /^(CONCORD_|RUNNER_|PLAYWRIGHT_BASE_URL$|FORGEJO_INTERNAL_URL$|FORGEJO_REPOSITORY_ORIGIN$|COMMAND_PROXY_URL$|ACCEPTANCE_PROXY_TOKEN$|NODE_ENV$)/;

const isUuid = (value) => typeof value === "string" && UUID.test(value);
const isHash = (value) => typeof value === "string" && HASH.test(value);
const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const refusal = (reason) => Object.assign(new Error(reason), { code: reason });

function absolutePath(value) {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value
      .split("/")
      .slice(1)
      .some((part) => !part || part === "." || part === "..")
  );
}

function relativePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("/") &&
    !value.split("/").some((part) => !part || part === "." || part === "..")
  );
}

function assertContext(context, level) {
  const required = [
    "plan",
    "installationId",
    "sourceHash",
    "snapshotRoot",
    "deploymentDir",
    "identities",
    "receipts",
    "effects",
    "mode",
    "verifyOnly",
  ];
  if (!isObject(context) || required.some((key) => !(key in context)))
    throw refusal("retained_context_invalid");
  if (
    !LEVELS.has(level) ||
    !isUuid(context.installationId) ||
    !isHash(context.sourceHash)
  )
    throw refusal("retained_context_identity_invalid");
  if (
    !absolutePath(context.snapshotRoot) ||
    !absolutePath(context.deploymentDir)
  )
    throw refusal("retained_context_path_invalid");
  if (!isObject(context.plan) || context.plan.fixture?.retained !== true)
    throw refusal("retained_fixture_not_retained");
  if (
    !isObject(context.identities) ||
    !isObject(context.receipts) ||
    !isObject(context.effects)
  )
    throw refusal("retained_context_records_invalid");
  if (
    typeof context.verifyOnly !== "boolean" ||
    typeof context.mode !== "string"
  )
    throw refusal("retained_context_mode_invalid");
  if (
    (context.acceptanceId !== undefined && !isUuid(context.acceptanceId)) ||
    (context.fixtureId !== undefined && !isUuid(context.fixtureId))
  )
    throw refusal("retained_acceptance_identity_invalid");
}

function operationIds(context) {
  const candidates = [
    context.receipts.operations,
    context.receipts.scope?.operations,
    context.receipts.fixture?.operations,
    context.plan.fixture?.operations,
    context.plan.fixture?.operationIds,
  ].find(Array.isArray);
  if (!candidates?.length) throw refusal("retained_operation_scope_missing");
  const ids = candidates.map((value) =>
    typeof value === "string" ? value : (value?.operationId ?? value?.id),
  );
  if (ids.some((id) => !isUuid(id)) || new Set(ids).size !== ids.length)
    throw refusal("retained_operation_scope_invalid");
  return ids;
}

function scopesFor(context, level, ids) {
  const scopes =
    context.receipts.scope ??
    context.receipts.fixture?.scopes ??
    context.plan.fixture?.scopes;
  if (!isObject(scopes)) throw refusal("retained_scope_missing");
  if (level === "physical") {
    const values = scopes.physical?.operationIds ?? scopes.physical;
    if (!Array.isArray(values) || !values.length)
      throw refusal("retained_physical_scope_invalid");
    const selected = values.map((value) =>
      typeof value === "string" ? value : value?.operationId,
    );
    if (
      selected.some((id) => !isUuid(id) || !ids.includes(id)) ||
      new Set(selected).size !== selected.length
    )
      throw refusal("retained_physical_scope_invalid");
    return selected.map((operationId) => ({ name: "physical", operationId }));
  }
  if (!isObject(scopes.browser))
    throw refusal("retained_browser_scope_invalid");
  const cases = ["desktop", "narrow"].map((name) => {
    const value = scopes.browser[name];
    const operationId = typeof value === "string" ? value : value?.operationId;
    const workspaceId =
      typeof value === "object" ? value.workspaceId : undefined;
    if (
      !isUuid(operationId) ||
      !ids.includes(operationId) ||
      !isUuid(workspaceId)
    )
      throw refusal("retained_browser_scope_invalid");
    return { name, operationId, workspaceId };
  });
  if (
    new Set(cases.map((value) => value.operationId)).size !== cases.length ||
    new Set(cases.map((value) => value.workspaceId)).size !== cases.length
  )
    throw refusal("retained_browser_scope_invalid");
  return cases;
}

async function rootCall(rpc, kind, data) {
  if (!ROOT_RPC.has(kind)) throw refusal("retained_root_rpc_kind_invalid");
  return rpc(kind, data);
}

function assertMaintenance(result, phase, owner) {
  if (!isObject(result) || result.phase !== phase)
    throw refusal(`retained_maintenance_${phase}_unverified`);
  if (
    owner !== undefined &&
    (owner === null
      ? result.owner !== null
      : !result.owner ||
        ["bootId", "pid", "startTime", "pidNamespace"].some(
          (key) => result.owner[key] !== owner[key],
        ))
  )
    throw refusal(`retained_maintenance_${phase}_unverified`);
  if (phase === "normal" && result.owner !== null)
    throw refusal("retained_maintenance_normal_unverified");
  if (["restoring", "normal"].includes(phase) && result.verified !== true)
    throw refusal(`retained_maintenance_${phase}_unverified`);
  return result;
}

function assertStoppedWriters(result) {
  const writers = result.stoppedWriters ?? result.writers;
  if (
    !Array.isArray(writers) ||
    writers.length === 0 ||
    writers.some(
      (writer) =>
        !isObject(writer) ||
        !CONTAINER_ID.test(writer.id) ||
        typeof writer.finishedAt !== "string" ||
        Number.isNaN(Date.parse(writer.finishedAt)) ||
        writer.running === true ||
        writer.pid !== 0 ||
        writer.state === "running",
    )
  )
    throw refusal("retained_writers_unverified");
  if (Array.isArray(result.cancelled) && result.cancelled.length)
    throw refusal("retained_unrelated_work_cancelled");
  return writers;
}

function fixtureFrom(context) {
  const value =
    context.receipts.fixture ??
    context.receipts.pilotFixture ??
    context.fixture;
  if (!isObject(value)) throw refusal("retained_fixture_missing");
  try {
    return parsePilotFixture(value);
  } catch {
    throw refusal("retained_fixture_invalid");
  }
}

async function fixtureIdentity(context, rpc, fixture) {
  const supplied =
    context.fixtureId ??
    context.acceptanceId ??
    context.identities.fixtureId ??
    fixture.fixtureId;
  if (!isUuid(supplied) || supplied !== fixture.fixtureId)
    throw refusal("retained_fixture_identity_invalid");
  if (
    context.identities.fixtureId !== undefined &&
    context.identities.fixtureId !== supplied
  )
    throw refusal("retained_fixture_identity_changed");
  if (context.fixtureId !== undefined || context.acceptanceId !== undefined)
    return supplied;
  if (context.identities.fixtureId === undefined) {
    const observed = await rootCall(rpc, "identity", {
      name: "fixtureId",
      installationId: context.installationId,
    });
    if (observed !== supplied)
      throw refusal("retained_fixture_identity_changed");
  }
  return supplied;
}

function acceptanceConfig(context, level) {
  const value =
    context.receipts[level] ??
    context.receipts[`${level}Acceptance`] ??
    context.plan.acceptance?.[level];
  if (!isObject(value)) throw refusal(`retained_${level}_prerequisite_missing`);
  return value;
}

function assertReport(report, level) {
  if (!isObject(report)) throw refusal(`retained_${level}_report_missing`);
  if (level === "physical") {
    if (
      report.success !== true ||
      !Number.isSafeInteger(report.numTotalTests) ||
      report.numTotalTests < 1 ||
      report.numFailedTests !== 0 ||
      report.numPassedTests !== report.numTotalTests
    )
      throw refusal("retained_physical_report_failed");
    return {
      total: report.numTotalTests,
      passed: report.numPassedTests,
      failed: report.numFailedTests,
      skipped: report.numPendingTests ?? 0,
    };
  }
  const stats = report.stats;
  if (
    !isObject(stats) ||
    !Number.isSafeInteger(stats.expected) ||
    stats.expected < 1 ||
    stats.unexpected !== 0 ||
    stats.flaky !== 0 ||
    stats.skipped !== 0
  )
    throw refusal("retained_browser_report_failed");
  return {
    total: stats.expected,
    passed: stats.expected,
    failed: stats.unexpected,
    skipped: stats.skipped,
  };
}

function testHook(context) {
  if (context.mode !== "test") return undefined;
  const hook = context.testHooks?.runProcess;
  if (typeof hook !== "function") throw refusal("retained_test_runner_missing");
  return hook;
}

function runProcess(command, args, options, hook) {
  if (hook) return hook(command, args, options);
  return new Promise((resolveProcess, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [],
      stderr = [];
    let stdoutBytes = 0,
      stderrBytes = 0,
      settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolveProcess(result);
    };
    const timer = setTimeout(
      () => child.kill("SIGTERM"),
      options.timeout ?? 900000,
    );
    child.stdout.on("data", (bytes) => {
      stdoutBytes += bytes.length;
      if (stdoutBytes <= 8 * 1024 * 1024) stdout.push(bytes);
    });
    child.stderr.on("data", (bytes) => {
      stderrBytes += bytes.length;
      if (stderrBytes <= 8 * 1024 * 1024) stderr.push(bytes);
    });
    child.once("error", (error) => finish(error));
    child.once("close", (code, signal) =>
      finish(null, {
        code,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdoutBytes,
        stderrBytes,
      }),
    );
  });
}

function dockerSettings(config) {
  if (
    !isObject(config) ||
    typeof config.endpoint !== "string" ||
    !config.endpoint.startsWith("unix:///") ||
    typeof config.image !== "string" ||
    !/^(sha256:[a-f0-9]{64}|[-a-z0-9./:_]+@sha256:[a-f0-9]{64})$/.test(
      config.image,
    ) ||
    !Number.isSafeInteger(config.uid) ||
    config.uid < 1 ||
    !Number.isSafeInteger(config.gid) ||
    config.gid < 1
  )
    throw refusal("retained_physical_configuration_invalid");
  return config;
}

function launchReceipt(context, level, fixtureId) {
  const found = Object.values(context.effects)
    .map((effect) => effect.receipt)
    .filter(
      (receipt) =>
        receipt?.kind === "acceptance-launch" &&
        receipt.fixtureId === fixtureId &&
        receipt.level === level,
    );
  if (
    found.length > 1 ||
    found.some((receipt) => receipt.sourceHash !== context.sourceHash)
  )
    throw refusal("retained_launch_lineage_changed");
  return found[0]?.state;
}

async function dockerProcess(
  context,
  config,
  fixtureId,
  operationIds,
  hook,
  rpc,
) {
  const settings = dockerSettings(config);
  const network =
    config.network ??
    (context.mode === "test" ? "concord-pilot_default" : undefined);
  if (
    context.mode !== "test" &&
    network !== `${context.plan.deployment.project}_default`
  )
    throw refusal("retained_physical_network_invalid");
  const root = config.fixtureRoot ?? context.receipts.fixtureRoot;
  const report = config.reportPath ?? join(root ?? "", "physical-report.json");
  const cleanupReceipt =
    config.cleanupReceipt ?? join(root ?? "", "physical-cleanup.json");
  const publicationDirectory =
    config.publicationDirectory ?? join(context.deploymentDir, "maintenance");
  const publicationContainerDirectory =
    config.publicationContainerDirectory ?? "/run/concord/control";
  const publicationName =
    config.publicationName ?? `physical-${fixtureId}.json`;
  if (
    !absolutePath(root) ||
    !absolutePath(report) ||
    !report.startsWith(`${root}/`) ||
    !absolutePath(cleanupReceipt) ||
    !cleanupReceipt.startsWith(`${root}/`) ||
    !absolutePath(publicationDirectory) ||
    !relativePath(publicationName)
  )
    throw refusal("retained_physical_path_invalid");
  const sourceRoot = config.sourceRoot ?? context.snapshotRoot;
  if (!absolutePath(sourceRoot))
    throw refusal("retained_physical_source_invalid");
  const fixtureFile = config.fixtureFile ?? context.receipts.fixturePath;
  if (!fixtureFile || !absolutePath(fixtureFile))
    throw refusal("retained_physical_fixture_file_invalid");
  const labelPrefix = `concord.acceptance.fixture=${fixtureId}`;
  const name = `concord-retained-${fixtureId}`;
  const environment = {
    CONCORD_PHYSICAL_PUBLICATION_DIR: publicationContainerDirectory,
    CONCORD_PHYSICAL_PUBLICATION_NAME: publicationName,
    CONCORD_INSTALLATION_ID: context.installationId,
    CONCORD_PILOT_FIXTURE: "/run/concord/fixture.json",
    CONCORD_PHYSICAL_FIXTURE_ROOT: root,
    CONCORD_PHYSICAL_REPORT: `${root}/physical-report.json`,
    CONCORD_PHYSICAL_CLEANUP_RECEIPT: `${root}/physical-cleanup.json`,
    ...config.environment,
  };
  if (
    Object.keys(environment).some(
      (key) =>
        !SAFE_ENV.test(key) ||
        typeof environment[key] !== "string" ||
        /TOKEN|SECRET|PASSWORD|DATABASE_URL/.test(key),
    )
  )
    throw refusal("retained_physical_environment_invalid");
  const mounts = [
    ["type=bind", `src=${root}`, `dst=${root}`],
    [
      "type=bind",
      `src=${publicationDirectory}`,
      `dst=${publicationContainerDirectory}`,
      "readonly",
    ],
  ];
  if (fixtureFile)
    mounts.push([
      "type=bind",
      `src=${fixtureFile}`,
      "dst=/run/concord/fixture.json",
      "readonly",
    ]);
  for (const mount of config.mounts ?? []) {
    if (
      !isObject(mount) ||
      !absolutePath(mount.source) ||
      !absolutePath(mount.target) ||
      typeof mount.readonly !== "boolean"
    )
      throw refusal("retained_physical_mount_invalid");
    mounts.push([
      "type=bind",
      `src=${mount.source}`,
      `dst=${mount.target}`,
      ...(mount.readonly ? ["readonly"] : []),
    ]);
  }
  const args = [
    "--host",
    settings.endpoint,
    "create",
    "--name",
    name,
    "--user",
    `${settings.uid}:${settings.gid}`,
    "--label",
    `concord.installation=${context.installationId}`,
    "--label",
    labelPrefix,
    "--label",
    `concord.acceptance.operations=${operationIds.join(",")}`,
    "--security-opt",
    "no-new-privileges",
    "--security-opt",
    "label=type:concord_runner.process",
    "--cap-drop",
    "ALL",
    "--read-only",
    "--network",
    network,
    "--tmpfs",
    "/tmp:rw,nosuid,nodev",
    ...mounts.flatMap((mount) => ["--mount", mount.join(",")]),
    ...Object.entries(environment).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    "--entrypoint",
    "node",
    settings.image,
    "scripts/concord-setup/physical-entrypoint.mjs",
    "node_modules/vitest/vitest.mjs",
    "run",
    "tests/isolation/command-runtime.test.ts",
    "--pool=threads",
    "--maxWorkers=1",
    "--no-file-parallelism",
    "--no-cache",
    "--reporter=json",
    `--outputFile=${root}/physical-report.json`,
  ];
  const dockerEnvironment = {
    PATH: "/usr/bin:/bin",
    LANG: "C",
    DOCKER_CONFIG:
      config.dockerConfig ?? join(context.deploymentDir, "docker-client"),
  };
  const engine = await dockerLaunchEngine(
    args,
    dockerEnvironment,
    (args, env) =>
      runProcess(
        "/usr/bin/docker",
        args,
        { cwd: "/", env, timeout: 120000 },
        hook,
      ),
    context.mode === "test" ? async () => 0 : undefined,
  );
  const launched = await launchOwnedActor(
    {
      level: "physical",
      fixtureId,
      sourceHash: context.sourceHash,
      name,
      image: engine.image,
      configurationDigest: engine.configurationDigest,
    },
    launchReceipt(context, "physical", fixtureId),
    engine,
    (state) => rootCall(rpc, "launch", { level: "physical", fixtureId, state }),
  );
  const containerId = launched.actor.identity.id;
  const inspect = async () => {
    const result = await runProcess(
      "/usr/bin/docker",
      ["--host", settings.endpoint, "container", "inspect", containerId],
      { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
      hook,
    );
    if (result.code !== 0)
      throw refusal("retained_physical_container_inspect_failed");
    let rows;
    try {
      rows = JSON.parse(result.stdout);
    } catch {
      throw refusal("retained_physical_container_inspect_failed");
    }
    const row = rows?.length === 1 ? rows[0] : undefined;
    if (
      !row ||
      row.Id !== containerId ||
      row.Config?.Labels?.["concord.installation"] !== context.installationId ||
      row.Config?.Labels?.["concord.acceptance.fixture"] !== fixtureId ||
      row.Config?.User !== `${settings.uid}:${settings.gid}` ||
      row.HostConfig?.Privileged !== false ||
      !row.HostConfig?.SecurityOpt?.includes("no-new-privileges")
    )
      throw refusal("retained_physical_container_ownership_changed");
    await engine.verify({ row });
    if (
      digest((await engine.inspect(containerId)).identity) !==
      digest(launched.state.identity)
    )
      throw refusal("retained_physical_container_ownership_changed");
    return row;
  };
  const logs = async () =>
    (
      await runProcess(
        "/usr/bin/docker",
        ["--host", settings.endpoint, "logs", containerId],
        { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
        hook,
      )
    ).stdout;
  let row = await inspect();
  if (
    !row.State?.Running ||
    !Number.isSafeInteger(row.State.Pid) ||
    row.State.Pid < 1
  )
    throw refusal("retained_physical_container_not_running");
  let output = "";
  let identity;
  for (let attempt = 0; attempt < 120; attempt++) {
    output = await logs();
    const line = output
      .split("\n")
      .find((value) =>
        value.startsWith('{"version":"concord-physical-entrypoint-v1"'),
      );
    if (line) {
      try {
        identity = JSON.parse(line).identity;
      } catch {
        throw refusal("retained_physical_owner_invalid");
      }
      break;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  if (
    !isObject(identity) ||
    !isUuid(identity.bootId) ||
    identity.pid !== 1 ||
    !/^\d+$/.test(identity.startTime ?? "") ||
    !/^\d+$/.test(identity.pidNamespace ?? "")
  )
    throw refusal("retained_physical_owner_invalid");
  const hostPid = row.State.Pid;
  const hostBootId = (
    await readFile("/proc/sys/kernel/random/boot_id", "utf8")
  ).trim();
  const hostProcessStat = await readFile(`/proc/${hostPid}/stat`, "utf8");
  const hostStartTime = hostProcessStat
    .slice(hostProcessStat.lastIndexOf(")") + 2)
    .split(" ")[19];
  const hostPidNamespace = (await stat(`/proc/${hostPid}/ns/pid`)).ino;
  if (
    !isUuid(hostBootId) ||
    !/^\d+$/.test(hostStartTime ?? "") ||
    !Number.isSafeInteger(hostPidNamespace) ||
    hostPidNamespace < 1 ||
    identity.bootId !== hostBootId ||
    identity.startTime !== hostStartTime ||
    identity.pidNamespace !== String(hostPidNamespace)
  )
    throw refusal("retained_physical_host_identity_invalid");
  const owner = identity;
  const hostObservation = {
    id: row.Id,
    pid: hostPid,
    bootId: hostBootId,
    startTime: hostStartTime,
    pidNamespace: String(hostPidNamespace),
    startedAt: row.State.StartedAt,
  };
  await launched.save({ owner, host: hostObservation });
  return {
    containerId,
    owner,
    hostObservation,
    cleanupReceipt,
    inspect: async () => {
      const current = await inspect();
      return {
        id: current.Id,
        pid: current.State?.Pid,
        startedAt: current.State?.StartedAt,
        finishedAt: current.State?.FinishedAt,
        running: current.State?.Running,
      };
    },
    publication: {
      directory: publicationDirectory,
      containerDirectory: publicationContainerDirectory,
      name: publicationName,
    },
    report,
    name,
    wait: async () => {
      const live = await inspect();
      if (live.State?.StartedAt !== hostObservation.startedAt)
        throw refusal("retained_physical_process_identity_changed");
      if (live.State?.Running) {
        const liveStat = await readFile(
          `/proc/${hostObservation.pid}/stat`,
          "utf8",
        );
        const liveStartTime = liveStat
          .slice(liveStat.lastIndexOf(")") + 2)
          .split(" ")[19];
        if (
          live.State.Pid !== hostObservation.pid ||
          liveStartTime !== hostObservation.startTime
        )
          throw refusal("retained_physical_process_identity_changed");
      } else if (live.State?.Pid !== 0 || live.State?.Status !== "exited")
        throw refusal("retained_physical_process_identity_changed");
      const waited = await runProcess(
        "/usr/bin/docker",
        ["--host", settings.endpoint, "wait", containerId],
        { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 900000 },
        hook,
      );
      row = await inspect();
      const exitCode = Number(waited.stdout.trim());
      if (
        waited.code !== 0 ||
        !Number.isSafeInteger(exitCode) ||
        row.State?.ExitCode !== exitCode ||
        row.State?.Running !== false ||
        row.State?.Pid !== 0 ||
        typeof row.State?.FinishedAt !== "string" ||
        Number.isNaN(Date.parse(row.State.FinishedAt))
      )
        throw refusal("retained_physical_container_exit_unverified");
      return {
        exitCode,
        signal: row.State?.OOMKilled ? "SIGKILL" : null,
        output,
        finishedAt: row.State?.FinishedAt,
      };
    },
    readLogs: logs,
    remove: async () => {
      const removed = await runProcess(
        "/usr/bin/docker",
        ["--host", settings.endpoint, "rm", containerId],
        { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
        hook,
      );
      if (removed.code !== 0)
        throw refusal("retained_physical_container_cleanup_failed");
      const gone = await runProcess(
        "/usr/bin/docker",
        ["--host", settings.endpoint, "container", "inspect", containerId],
        { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
        hook,
      );
      if (gone.code === 0)
        throw refusal("retained_physical_container_retained");
    },
  };
}

async function readJson(path, reason) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw refusal(reason);
  }
}

async function requireNewReport(path) {
  try {
    await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw refusal("retained_report_already_exists");
}

async function newReport(context, rpc, name, path) {
  if (context.mode === "test") return requireNewReport(path);
  const result = await rootCall(rpc, "report", { name, probe: true });
  if (result.exists !== false) throw refusal("retained_report_already_exists");
}

async function readReport(context, rpc, name, path) {
  if (context.mode === "test") return readJson(path, "retained_report_missing");
  const result = await rootCall(rpc, "report", { name });
  if (!isHash(result.sha256) || !result.identity || !isObject(result.value))
    throw refusal("retained_report_identity_invalid");
  return result.value;
}

async function runPhysical(context, rpc, scopes, fixture) {
  const config = acceptanceConfig(context, "physical");
  const fixtureId = await fixtureIdentity(context, rpc, fixture);
  const ids = scopes.map((scope) => scope.operationId);
  const fixtureRoot = config.fixtureRoot ?? context.receipts.fixtureRoot;
  if (!absolutePath(fixtureRoot))
    throw refusal("retained_physical_path_invalid");
  const saved = Object.entries(context.effects).find(
    ([key, effect]) =>
      (key.startsWith("operator:physical_acceptance:") ||
        key.startsWith(
          `acceptance:${context.acceptanceId}:physical_acceptance:`,
        )) &&
      effect.phase === "verified" &&
      effect.receipt?.kind === "physical" &&
      effect.receipt.fixtureId === fixtureId,
  )?.[1].receipt;
  if (saved) {
    if (canonical(saved.operations) !== canonical(ids))
      throw refusal("retained_operation_scope_invalid");
    return finishPhysical(context, rpc, fixture, config, saved, true);
  }
  const ownerReceipt = context.effects["maintenance:host-owner"]?.receipt;
  if (
    ownerReceipt?.fixtureId === fixtureId &&
    ownerReceipt.sourceHash === context.sourceHash
  ) {
    const recovered = await recoverPhysicalResult(
      context,
      rpc,
      config,
      fixtureId,
      ids,
      ownerReceipt,
    );
    for (const operationId of ids)
      await rootCall(rpc, "journal", {
        operationId,
        phase: "verified",
        receipt: recovered,
      });
    return finishPhysical(context, rpc, fixture, config, recovered, true);
  }
  const pendingLaunch = launchReceipt(context, "physical", fixtureId);
  if (!pendingLaunch) {
    await newReport(
      context,
      rpc,
      "physical-report.json",
      config.reportPath ?? join(fixtureRoot, "physical-report.json"),
    );
    await newReport(
      context,
      rpc,
      "physical-cleanup.json",
      config.cleanupReceipt ?? join(fixtureRoot, "physical-cleanup.json"),
    );
    const draining = await rootCall(rpc, "maintenance", {
      phase: "draining",
      owner: null,
      operations: ids,
      stopNormal: true,
      installationId: context.installationId,
      fixtureId,
    });
    assertMaintenance(draining, "draining");
    assertStoppedWriters(draining);
  } else {
    const status = await rootCall(rpc, "maintenance", {
      phase: "status",
      fixtureId,
    });
    if (!["draining", "physical"].includes(status.phase))
      throw refusal("retained_launch_maintenance_changed");
    if (
      status.phase === "physical" &&
      (!pendingLaunch.owner ||
        canonical(status.owner) !== canonical(pendingLaunch.owner))
    )
      throw refusal("retained_launch_owner_changed");
  }
  let owner;
  let held = false;
  let cleaned = false;
  let driver;
  let original;
  try {
    const intent = {
      kind: "physical",
      fixtureId,
      operations: ids,
      containerName: `concord-retained-${fixtureId}`,
      image: config.image,
      sourceHash: context.sourceHash,
      command:
        "node_modules/vitest/vitest.mjs run tests/isolation/command-runtime.test.ts --pool=threads --maxWorkers=1",
      report: config.reportPath ?? join(fixtureRoot, "physical-report.json"),
    };
    for (const operationId of ids)
      await rootCall(rpc, "journal", {
        operationId,
        phase: "intent",
        receipt: intent,
      });
    driver = await dockerProcess(
      context,
      config,
      fixtureId,
      ids,
      testHook(context),
      rpc,
    );
    owner = driver.owner;
    const physical = await rootCall(rpc, "maintenance", {
      phase: "physical",
      owner,
      host: driver.hostObservation,
      operations: ids,
      installationId: context.installationId,
      fixtureId,
    });
    assertMaintenance(physical, "physical", owner);
    held = true;
    await rootCall(rpc, "publication", {
      name: driver.publication.name,
      content: JSON.stringify({
        version: "concord-physical-owner-v1",
        installationId: context.installationId,
        fixtureId,
        owner,
      }),
      secret: false,
    });
    const execution = await driver.wait();
    if (execution.exitCode !== 0 || execution.signal !== null)
      throw refusal("retained_physical_process_failed");
    const report = await readReport(
      context,
      rpc,
      "physical-report.json",
      driver.report,
    );
    const tests = assertReport(report, "physical");
    original = {
      kind: "physical",
      fixtureId,
      operations: ids,
      owner,
      containerId: driver.containerId,
      host: driver.hostObservation,
      execution,
      tests,
      report: {
        digest: digest(report),
        total: tests.total,
        passed: tests.passed,
        failed: tests.failed,
        skipped: tests.skipped,
      },
    };
    for (const operationId of ids)
      await rootCall(rpc, "journal", {
        operationId,
        phase: "verified",
        receipt: original,
      });
    await driver.remove();
    cleaned = true;
    return await finishPhysical(context, rpc, fixture, config, original, false);
  } catch (error) {
    // Keep the exact actor until its result has a durable receipt. A failed
    // publication response must not delete the only recovery identity.
    if (held && cleaned && !original) {
      try {
        await rootCall(rpc, "maintenance", {
          phase: "blocked",
          owner,
          operations: ids,
          installationId: context.installationId,
          fixtureId,
          reason: error.code ?? "retained_physical_failed",
        });
      } catch {
        /* fail closed if the boundary cannot be published */
      }
    }
    throw error;
  }
}

async function finishPhysical(
  context,
  rpc,
  fixture,
  config,
  original,
  resumed,
) {
  const fixtureId = fixture.fixtureId;
  const fixtureRoot = config.fixtureRoot ?? context.receipts.fixtureRoot;
  const report = await readReport(
    context,
    rpc,
    "physical-report.json",
    config.reportPath ?? join(fixtureRoot, "physical-report.json"),
  );
  const tests = assertReport(report, "physical");
  if (
    digest(report) !== original.report?.digest ||
    original.execution?.exitCode !== 0 ||
    canonical(tests) !== canonical(original.tests)
  )
    throw refusal("retained_report_changed");
  if (resumed) {
    if (!CONTAINER_ID.test(original.containerId))
      throw refusal("retained_physical_container_identity_invalid");
    const inspected = await runProcess(
      "/usr/bin/docker",
      ["--host", config.endpoint, "container", "inspect", original.containerId],
      { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
      testHook(context),
    );
    if (inspected.code === 0) {
      const rows = JSON.parse(inspected.stdout),
        row = rows?.length === 1 && rows[0];
      if (
        !row ||
        row.Id !== original.containerId ||
        row.Config?.Labels?.["concord.acceptance.fixture"] !== fixtureId ||
        row.Config?.Labels?.["concord.installation"] !==
          context.installationId ||
        row.State?.Running !== false ||
        row.State?.Pid !== 0 ||
        row.State?.ExitCode !== 0 ||
        row.State?.FinishedAt !== original.execution.finishedAt
      )
        throw refusal("retained_physical_exit_changed");
      const removed = await runProcess(
        "/usr/bin/docker",
        ["--host", config.endpoint, "rm", original.containerId],
        { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
        testHook(context),
      );
      if (removed.code !== 0)
        throw refusal("retained_physical_container_cleanup_failed");
    }
  }
  const cleanup = await readReport(
    context,
    rpc,
    "physical-cleanup.json",
    config.cleanupReceipt ?? join(fixtureRoot, "physical-cleanup.json"),
  );
  if (
    cleanup.fixtureId !== fixtureId ||
    cleanup.state !== "verified" ||
    cleanup.sourceCleanup !== "completed" ||
    cleanup.workspaceCleanup !== "completed" ||
    !Array.isArray(cleanup.operations) ||
    !cleanup.operations.length ||
    cleanup.operations.some(
      (id) => !fixture.scopes.physical.operationIds.includes(id),
    )
  )
    throw refusal("retained_physical_cleanup_unverified");
  if (context.mode === "test") {
    const marker = await readJson(
      join(fixtureRoot, ".concord-pilot-fixture.json"),
      "retained_physical_fixture_identity_missing",
    );
    if (
      marker.fixtureId !== fixtureId ||
      marker.installationId !== context.installationId
    )
      throw refusal("retained_physical_fixture_identity_changed");
  } else if (
    (await rootCall(rpc, "reclaim", { level: "physical", fixtureId }))
      ?.state !== "verified"
  )
    throw refusal("retained_physical_cleanup_unverified");
  const phase = resumed
    ? (await rootCall(rpc, "maintenance", { phase: "status", fixtureId })).phase
    : "physical";
  if (!["physical", "restoring", "normal"].includes(phase))
    throw refusal("retained_maintenance_phase_invalid");
  if (phase !== "normal") {
    const restoring = await rootCall(rpc, "maintenance", {
      phase: "restoring",
      owner: original.owner,
      cleanup,
      operations: original.operations,
      installationId: context.installationId,
      fixtureId,
    });
    assertMaintenance(restoring, "restoring", original.owner);
  }
  const normal = await rootCall(rpc, "maintenance", {
    phase: "normal",
    owner: null,
    operations: [],
    installationId: context.installationId,
    fixtureId,
  });
  assertMaintenance(normal, "normal", null);
  const artifact = await publishResult(
    context,
    rpc,
    fixtureId,
    "physical",
    original,
  );
  return {
    fixtureId,
    artifact,
    records: [original],
    restored: true,
    tests,
    execution: original.execution,
  };
}

async function recoverPhysicalResult(
  context,
  rpc,
  config,
  fixtureId,
  operations,
  recorded,
) {
  const id = recorded.host?.id;
  if (!CONTAINER_ID.test(id ?? ""))
    throw refusal("retained_physical_container_identity_invalid");
  const result = await runProcess(
    "/usr/bin/docker",
    ["--host", config.endpoint, "container", "inspect", id],
    { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
    testHook(context),
  );
  let rows;
  try {
    rows = JSON.parse(result.stdout);
  } catch {
    throw refusal("retained_physical_container_inspect_failed");
  }
  const row = rows?.length === 1 && rows[0];
  const launch = launchReceipt(context, "physical", fixtureId);
  if (
    !launch ||
    launch.identity?.id !== id ||
    launch.identity.createdAt !== row?.Created ||
    launch.identity.configurationHash !== containerConfiguration(row) ||
    launch.startedAt !== row.State?.StartedAt
  )
    throw refusal("retained_physical_launch_changed");
  if (
    result.code !== 0 ||
    !row ||
    row.Id !== id ||
    row.Config?.Labels?.["concord.installation"] !== context.installationId ||
    row.Config?.Labels?.["concord.acceptance.fixture"] !== fixtureId ||
    row.Config?.User !== `${config.uid}:${config.gid}` ||
    (config.image.startsWith("sha256:")
      ? row.Image !== config.image
      : row.Config?.Image !== config.image)
  )
    throw refusal("retained_physical_container_ownership_changed");
  if (row.State?.Running || row.State?.Pid !== 0)
    throw refusal("retained_physical_owner_running");
  if (
    row.State.ExitCode !== 0 ||
    row.State.OOMKilled ||
    !Number.isFinite(Date.parse(row.State.FinishedAt))
  )
    throw refusal("retained_physical_process_failed");
  const report = await readReport(
    context,
    rpc,
    "physical-report.json",
    config.reportPath ?? join(config.fixtureRoot, "physical-report.json"),
  );
  const tests = assertReport(report, "physical");
  return {
    kind: "physical",
    fixtureId,
    operations,
    owner: recorded.owner,
    containerId: id,
    host: recorded.host,
    execution: {
      exitCode: row.State.ExitCode,
      signal: null,
      finishedAt: row.State.FinishedAt,
    },
    tests,
    report: {
      digest: digest(report),
      total: tests.total,
      passed: tests.passed,
      failed: tests.failed,
      skipped: tests.skipped,
    },
  };
}

async function browserEnvironment(context, fixture, fixtureId, config, rpc) {
  const tokenResult = await rootCall(rpc, "secret", {
    action: "read",
    name: config.transportSecret ?? "transport",
    reference: fixture.credentials.transport,
    installationId: context.installationId,
    fixtureId,
  });
  const token =
    typeof tokenResult === "string" ? tokenResult : tokenResult?.value;
  if (
    typeof token !== "string" ||
    !token.length ||
    // oxlint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(token)
  )
    throw refusal("retained_browser_transport_secret_missing");
  const env = {
    ...config.environment,
    CONCORD_INSTALLATION_ID: context.installationId,
    CONCORD_PILOT_FIXTURE: config.fixturePath ?? context.receipts.fixturePath,
    PLAYWRIGHT_BASE_URL: config.origin ?? fixture.origin,
    COMMAND_PROXY_URL: config.transportOrigin ?? fixture.transport.origin,
    ACCEPTANCE_PROXY_TOKEN: token,
    FORGEJO_INTERNAL_URL: config.forgejoOrigin,
    FORGEJO_REPOSITORY_ORIGIN: config.repositoryOrigin ?? "http://forgejo:3000",
  };
  if (
    typeof env.CONCORD_PILOT_FIXTURE !== "string" ||
    !absolutePath(env.CONCORD_PILOT_FIXTURE) ||
    typeof env.PLAYWRIGHT_BASE_URL !== "string" ||
    typeof env.COMMAND_PROXY_URL !== "string" ||
    typeof env.FORGEJO_INTERNAL_URL !== "string"
  )
    throw refusal("retained_browser_environment_invalid");
  if (
    Object.keys(env).some(
      (key) => !SAFE_ENV.test(key) || typeof env[key] !== "string",
    )
  )
    throw refusal("retained_browser_environment_invalid");
  return env;
}

async function runBrowser(context, rpc, scopes, fixture) {
  const config = acceptanceConfig(context, "browser");
  const fixtureId = await fixtureIdentity(context, rpc, fixture);
  const saved = Object.entries(context.effects).find(
    ([key, effect]) =>
      (key.startsWith("operator:browser_acceptance:") ||
        key.startsWith(
          `acceptance:${context.acceptanceId}:browser_acceptance:`,
        )) &&
      effect.phase === "verified" &&
      effect.receipt?.kind === "browser" &&
      effect.receipt.fixtureId === fixtureId,
  )?.[1].receipt;
  if (saved) {
    if (canonical(saved.cases) !== canonical(scopes))
      throw refusal("retained_operation_scope_invalid");
    const { operationId: _operationId, ...receipt } = saved;
    return finishBrowser(context, rpc, scopes, fixtureId, config, receipt);
  }
  const env = await browserEnvironment(
    context,
    fixture,
    fixtureId,
    config,
    rpc,
  );
  const configPath =
    config.configPath ??
    join(context.snapshotRoot, "playwright.command-runtime.config.ts");
  const cli =
    config.cli ??
    join(context.snapshotRoot, "node_modules/@playwright/test/cli.js");
  if (!absolutePath(configPath) || !absolutePath(cli))
    throw refusal("retained_browser_path_invalid");
  if (context.mode === "test") {
    await access(configPath, constants.R_OK);
    await access(cli, constants.R_OK);
  }
  await access(env.CONCORD_PILOT_FIXTURE, constants.R_OK);
  const reportPath =
    config.reportPath ??
    join(context.deploymentDir, `browser-${fixtureId}.json`);
  if (!absolutePath(reportPath))
    throw refusal("retained_browser_report_path_invalid");
  const pendingLaunch = launchReceipt(context, "browser", fixtureId);
  if (!pendingLaunch) {
    await newReport(context, rpc, "browser-report.json", reportPath);
    if (context.mode !== "test")
      await rootCall(rpc, "prepare-browser", { fixtureId });
  } else if (context.mode !== "test")
    await rootCall(rpc, "resume-browser", { fixtureId });
  const ids = scopes.map((scope) => scope.operationId);
  const normal = await rootCall(rpc, "maintenance", {
    phase: "normal",
    owner: null,
    operations: [],
    installationId: context.installationId,
    fixtureId,
  });
  assertMaintenance(normal, "normal", null);
  env.CONCORD_BROWSER_REPORT = reportPath;
  const command =
    context.mode === "test"
      ? [
          process.execPath,
          cli,
          "test",
          "--config",
          configPath,
          "--project=desktop",
          "--project=narrow",
        ]
      : [
          "node",
          "scripts/concord-setup/browser-entrypoint.mjs",
          "test",
          "--config",
          "/app/playwright.command-runtime.config.ts",
          "--project=desktop",
          "--project=narrow",
        ];
  const receiptSeed = {
    kind: "browser",
    fixtureId,
    cases: scopes,
    operations: ids,
    command,
  };
  for (const operationId of ids)
    await rootCall(rpc, "journal", {
      operationId,
      phase: "intent",
      receipt: { ...receiptSeed, operationId },
    });
  // Report validation/publication may be retried against this same launch.
  // Reclaiming before a receipt would destroy its recovery evidence.
  const result =
    context.mode === "test"
      ? await runProcess(
          process.execPath,
          [
            cli,
            "test",
            "--config",
            configPath,
            "--project=desktop",
            "--project=narrow",
          ],
          {
            cwd: context.snapshotRoot,
            env: { PATH: "/usr/bin:/bin", LANG: "C", ...env },
            timeout: config.timeout ?? 900000,
          },
          testHook(context),
        )
      : await runBrowserContainer(context, config, fixtureId, env, rpc);
  if (result.code !== 0) throw refusal("retained_browser_process_failed");
  const report = await readReport(
    context,
    rpc,
    "browser-report.json",
    reportPath,
  );
  const tests = assertReport(report, "browser");
  const receipt = {
    ...receiptSeed,
    execution: {
      code: result.code,
      signal: result.signal,
      ...(result.containerId
        ? {
            containerId: result.containerId,
            image: result.image,
            finishedAt: result.finishedAt,
          }
        : {}),
    },
    tests,
    report: {
      digest: digest(report),
      total: tests.total,
      passed: tests.passed,
      failed: tests.failed,
      skipped: tests.skipped,
    },
  };
  for (const operationId of ids) {
    await rootCall(rpc, "journal", {
      operationId,
      phase: "verified",
      receipt: { ...receipt, operationId },
    });
  }
  return await finishBrowser(context, rpc, scopes, fixtureId, config, receipt);
}

async function finishBrowser(context, rpc, scopes, fixtureId, config, receipt) {
  const report = await readReport(
    context,
    rpc,
    "browser-report.json",
    config.reportPath,
  );
  const tests = assertReport(report, "browser");
  if (
    digest(report) !== receipt.report?.digest ||
    receipt.execution?.code !== 0 ||
    canonical(tests) !== canonical(receipt.tests)
  )
    throw refusal("retained_report_changed");
  const reclaimed = await rootCall(rpc, "maintenance", {
    phase: "reclaiming",
    fixtureId,
    operations: receipt.operations,
    workspaces: scopes.map((scope) => scope.workspaceId),
    installationId: context.installationId,
  });
  if (
    !isObject(reclaimed) ||
    reclaimed.verified !== true ||
    reclaimed.quarantine?.length
  )
    throw refusal("retained_browser_cleanup_unverified");
  const artifact = await publishResult(
    context,
    rpc,
    fixtureId,
    "browser",
    receipt,
  );
  if (receipt.execution.containerId) {
    const container = receipt.execution.containerId;
    if (!CONTAINER_ID.test(container))
      throw refusal("retained_browser_container_identity_invalid");
    const found = await runProcess(
      "/usr/bin/docker",
      [
        "--host",
        config.endpoint,
        "container",
        "ls",
        "--all",
        "--no-trunc",
        "--filter",
        `id=${container}`,
        "--format",
        "{{.ID}}",
      ],
      { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
    );
    if (found.code !== 0)
      throw refusal("retained_browser_container_inspect_failed");
    if (found.stdout.trim()) {
      if (found.stdout.trim() !== container)
        throw refusal("retained_browser_container_identity_invalid");
      const removed = await runProcess(
        "/usr/bin/docker",
        ["--host", config.endpoint, "container", "rm", container],
        { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
      );
      if (removed.code !== 0)
        throw refusal("retained_browser_container_cleanup_failed");
    }
  }
  return {
    fixtureId,
    artifact,
    records: scopes.map((scope) => ({
      ...receipt,
      case: scope.name,
      operationId: scope.operationId,
    })),
    tests,
    normalVerified: true,
    reclaimed: true,
  };
}

async function runBrowserContainer(context, config, fixtureId, env, rpc) {
  dockerSettings(config);
  const reportRoot = config.reportPath.slice(
    0,
    config.reportPath.lastIndexOf("/"),
  );
  if (!absolutePath(reportRoot))
    throw refusal("retained_browser_report_path_invalid");
  const fixtureDirectory = env.CONCORD_PILOT_FIXTURE.slice(
    0,
    env.CONCORD_PILOT_FIXTURE.lastIndexOf("/"),
  );
  const mounts = [
    fixtureDirectory,
    `${context.deploymentDir}/credentials`,
    reportRoot,
  ].flatMap((source) => [
    "--mount",
    `type=bind,src=${source},dst=${source}${source === reportRoot ? "" : ",readonly"}`,
  ]);
  mounts.push(
    "--mount",
    `type=bind,src=${context.deploymentDir}/maintenance,dst=/run/concord/control,readonly`,
  );
  const environment = {
    PATH: "/usr/bin:/bin",
    LANG: "C",
    HOME: "/tmp",
    ...env,
  };
  const args = [
    "--host",
    config.endpoint,
    "create",
    "--name",
    `concord-browser-${fixtureId}`,
    "--user",
    `${config.uid}:${config.gid}`,
    "--restart",
    "no",
    "--log-driver",
    "none",
    "--pull",
    "never",
    "--label",
    `concord.installation=${context.installationId}`,
    "--label",
    `concord.acceptance.fixture=${fixtureId}`,
    "--security-opt",
    "no-new-privileges",
    "--cap-drop",
    "ALL",
    "--read-only",
    "--network",
    "host",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev",
    ...mounts,
    ...Object.keys(env).flatMap((name) => ["--env", name]),
    "--env",
    "HOME",
    config.image,
    "test",
    "--config",
    "/app/playwright.command-runtime.config.ts",
    "--project=desktop",
    "--project=narrow",
  ];
  const engine = await dockerLaunchEngine(args, environment, (args, env) =>
    runProcess("/usr/bin/docker", args, { cwd: "/", env, timeout: 120000 }),
  );
  const launched = await launchOwnedActor(
    {
      level: "browser",
      fixtureId,
      sourceHash: context.sourceHash,
      name: `concord-browser-${fixtureId}`,
      image: engine.image,
      configurationDigest: engine.configurationDigest,
    },
    launchReceipt(context, "browser", fixtureId),
    engine,
    (state) => rootCall(rpc, "launch", { level: "browser", fixtureId, state }),
  );
  const id = launched.actor.identity.id;
  const waited = await runProcess(
    "/usr/bin/docker",
    ["--host", config.endpoint, "wait", id],
    {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin" },
      timeout: config.timeout ?? 900000,
    },
  );
  const inspected = await runProcess(
    "/usr/bin/docker",
    ["--host", config.endpoint, "container", "inspect", id],
    { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 120000 },
  );
  let rows;
  try {
    rows = JSON.parse(inspected.stdout);
  } catch {
    throw refusal("retained_browser_exit_unverified");
  }
  const row = rows?.length === 1 && rows[0];
  if (row) await engine.verify({ row });
  const terminal = await engine.inspect(id);
  if (
    digest(terminal.identity) !== digest(launched.state.identity) ||
    terminal.startedAt !== launched.state.startedAt
  )
    throw refusal("retained_browser_container_replaced");
  await launched.save({ phase: "exited" });
  if (
    waited.code !== 0 ||
    inspected.code !== 0 ||
    !row ||
    row.Id !== id ||
    row.Image !== config.image ||
    row.Config?.User !== `${config.uid}:${config.gid}` ||
    row.Config?.Labels?.["concord.installation"] !== context.installationId ||
    row.Config?.Labels?.["concord.acceptance.fixture"] !== fixtureId ||
    row.State?.Running !== false ||
    row.State?.Pid !== 0 ||
    !Number.isSafeInteger(row.State?.ExitCode) ||
    String(row.State.ExitCode) !== waited.stdout.trim() ||
    !Number.isFinite(Date.parse(row.State?.FinishedAt)) ||
    row.HostConfig?.Privileged !== false ||
    row.HostConfig?.AutoRemove !== false
  )
    throw refusal("retained_browser_exit_unverified");
  return {
    code: row.State.ExitCode,
    signal: row.State.OOMKilled ? "SIGKILL" : null,
    containerId: id,
    image: row.Image,
    finishedAt: row.State.FinishedAt,
  };
}

async function publishResult(context, rpc, fixtureId, level, records) {
  const name = `acceptance/${fixtureId}/${level}.json`;
  const content = canonical({
    version: "concord-retained-acceptance-v2",
    fixtureId,
    installationId: context.installationId,
    sourceHash: context.sourceHash,
    level,
    records,
  });
  const result = await rootCall(rpc, "publication", {
    name,
    content,
    secret: false,
  });
  if (
    !isObject(result) ||
    (result.published !== true &&
      result.verified !== true &&
      result.accepted !== true)
  )
    throw refusal("retained_result_publication_unverified");
  return {
    name,
    digest: digest(content),
    result: {
      published: result.published === true,
      verified: result.verified === true,
    },
  };
}

export async function runRetainedAcceptance(context, rootRpc, level) {
  assertContext(context, level);
  if (typeof rootRpc !== "function") throw refusal("retained_rpc_invalid");
  const ids = operationIds(context);
  const scopes = scopesFor(context, level, ids);
  if (context.verifyOnly)
    return {
      version: "concord-retained-acceptance-result-v2",
      level,
      status: "blocked",
      reason: "retained_acceptance_verify_only",
      sourceHash: context.sourceHash,
    };
  const fixture = fixtureFrom(context);
  const result =
    level === "physical"
      ? await runPhysical(context, rootRpc, scopes, fixture)
      : await runBrowser(context, rootRpc, scopes, fixture);
  return {
    version: "concord-retained-acceptance-result-v2",
    level,
    status: "passed",
    sourceHash: context.sourceHash,
    ...result,
  };
}

export { operationIds as retainedOperationIds, readProcessIdentity };
