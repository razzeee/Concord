import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRetainedAcceptance } from "./retained-acceptance.mjs";
import { readProcessIdentity } from "./physical-entrypoint.mjs";

const ids = {
  installation: "11111111-1111-4111-8111-111111111111",
  physical: "22222222-2222-4222-8222-222222222222",
  desktop: "33333333-3333-4333-8333-333333333333",
  narrow: "44444444-4444-4444-8444-444444444444",
  desktopWorkspace: "55555555-5555-4555-8555-555555555555",
  narrowWorkspace: "66666666-6666-4666-8666-666666666666",
  fixture: "77777777-7777-4777-8777-777777777777",
};
const containerId = "a".repeat(64);

function pilotFixture() {
  return {
    version: "concord-pilot-fixture-v1",
    installationId: ids.installation,
    planHash: "b".repeat(64),
    poolId: ids.installation,
    fixtureId: ids.fixture,
    origin: "http://127.0.0.1:14180",
    databaseIdentity: { database: "concord", oid: "1", systemIdentifier: "2" },
    imagesHash: "c".repeat(64),
    configHash: "d".repeat(64),
    credentials: {
      administrator: "/etc/concord/deployments/concord-pilot/administrator",
      reviewer: "/etc/concord/deployments/concord-pilot/reviewer",
      transport: "/etc/concord/deployments/concord-pilot/transport",
    },
    workspaces: [ids.desktopWorkspace, ids.narrowWorkspace],
    repositories: [],
    operations: [ids.physical, ids.desktop, ids.narrow],
    transport: {
      origin: "http://127.0.0.1:14103",
      operationIds: [ids.physical, ids.desktop, ids.narrow],
    },
    cleanup: [],
    scopes: {
      physical: { operationIds: [ids.physical] },
      browser: {
        desktop: {
          operationId: ids.desktop,
          workspaceId: ids.desktopWorkspace,
        },
        narrow: { operationId: ids.narrow, workspaceId: ids.narrowWorkspace },
      },
    },
  };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "retained-acceptance-test-"));
  const fixture = pilotFixture();
  const fixturePath = join(root, "fixture.json");
  const configPath = join(root, "playwright.config.ts");
  const cli = join(root, "playwright-cli.js");
  const physicalReport = join(root, "fixture-root", "physical-report.json");
  const browserReport = join(root, "browser-report.json");
  await writeFile(fixturePath, JSON.stringify(fixture));
  await writeFile(configPath, "export default {};");
  await writeFile(cli, "");
  const fixtureRoot = join(root, "fixture-root");
  await mkdir(fixtureRoot);
  await writeFile(
    join(fixtureRoot, ".concord-pilot-fixture.json"),
    JSON.stringify({
      fixtureId: ids.fixture,
      installationId: ids.installation,
    }),
  );
  const context = {
    plan: { fixture: { retained: true, scopes: fixture.scopes } },
    installationId: ids.installation,
    sourceHash: "e".repeat(64),
    snapshotRoot: root,
    deploymentDir: root,
    identities: { fixtureId: ids.fixture },
    receipts: {
      operations: fixture.operations,
      fixture,
      fixturePath,
      scope: fixture.scopes,
      physical: {
        endpoint: "unix:///run/test.sock",
        image: `runner@sha256:${"f".repeat(64)}`,
        uid: 1000,
        gid: 1000,
        fixtureRoot,
        reportPath: physicalReport,
      },
      browser: {
        configPath,
        cli,
        fixturePath,
        reportPath: browserReport,
        forgejoOrigin: "http://127.0.0.1:13000",
      },
    },
    effects: {},
    mode: "test",
    verifyOnly: false,
  };
  return { root, context, fixture };
}

function rpcRecorder() {
  const calls = [];
  let phase = "normal",
    owner = null;
  const rpc = async (kind, data) => {
    calls.push({ kind, data });
    if (kind === "maintenance" && data.phase === "status")
      return { phase, owner };
    if (kind === "maintenance") {
      phase = data.phase;
      owner = data.owner ?? null;
    }
    if (kind === "maintenance" && data.phase === "draining")
      return {
        phase: "draining",
        owner: null,
        stoppedWriters: [
          {
            id: containerId,
            finishedAt: "2026-09-10T00:00:00.000Z",
            running: false,
            pid: 0,
          },
        ],
      };
    if (kind === "maintenance")
      return {
        phase: data.phase,
        owner: data.owner ?? null,
        verified: ["reclaiming", "restoring", "normal"].includes(data.phase),
      };
    if (kind === "publication") return { published: true };
    if (kind === "secret") return "acceptance-control-token";
    return { verified: true };
  };
  return { calls, rpc };
}

function runnerHook(root, report) {
  let waited = false;
  let removed = false,
    created = false,
    started = false;
  const work = join(root, "fixture-root");
  const row = () => ({
    Id: containerId,
    Name: `/concord-retained-${ids.fixture}`,
    Created: "2026-09-10T00:00:00.000Z",
    Image: `sha256:${"f".repeat(64)}`,
    RestartCount: 0,
    Config: {
      Image: `runner@sha256:${"f".repeat(64)}`,
      User: "1000:1000",
      WorkingDir: "/app",
      Entrypoint: ["node"],
      Cmd: [
        "scripts/concord-setup/physical-entrypoint.mjs",
        "node_modules/vitest/vitest.mjs",
        "run",
        "tests/isolation/command-runtime.test.ts",
        "--pool=threads",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "--no-cache",
        "--reporter=json",
        `--outputFile=${work}/physical-report.json`,
      ],
      Labels: {
        "concord.installation": ids.installation,
        "concord.acceptance.fixture": ids.fixture,
        "concord.acceptance.operations": ids.physical,
      },
      Env: [
        `CONCORD_PHYSICAL_PUBLICATION_DIR=/run/concord/control`,
        `CONCORD_PHYSICAL_PUBLICATION_NAME=physical-${ids.fixture}.json`,
        `CONCORD_INSTALLATION_ID=${ids.installation}`,
        "CONCORD_PILOT_FIXTURE=/run/concord/fixture.json",
        `CONCORD_PHYSICAL_FIXTURE_ROOT=${work}`,
        `CONCORD_PHYSICAL_REPORT=${work}/physical-report.json`,
        `CONCORD_PHYSICAL_CLEANUP_RECEIPT=${work}/physical-cleanup.json`,
      ],
    },
    HostConfig: {
      Privileged: false,
      AutoRemove: false,
      ReadonlyRootfs: true,
      NetworkMode: "concord-pilot_default",
      RestartPolicy: { Name: "no" },
      PidMode: "",
      IpcMode: "private",
      SecurityOpt: ["no-new-privileges", "label=type:concord_runner.process"],
      CapDrop: ["ALL"],
      Tmpfs: { "/tmp": "rw,nosuid,nodev" },
    },
    Mounts: [
      {
        Type: "bind",
        Source: work,
        Destination: work,
        RW: true,
        Propagation: "rprivate",
      },
      {
        Type: "bind",
        Source: join(root, "maintenance"),
        Destination: "/run/concord/control",
        RW: false,
        Propagation: "rprivate",
      },
      {
        Type: "bind",
        Source: join(root, "fixture.json"),
        Destination: "/run/concord/fixture.json",
        RW: false,
        Propagation: "rprivate",
      },
    ],
    State: {
      Status: waited ? "exited" : started ? "running" : "created",
      Running: started && !waited,
      Pid: started && !waited ? process.pid : 0,
      StartedAt: started ? "2026-09-10T00:00:00.000Z" : "0001-01-01T00:00:00Z",
      FinishedAt: waited ? "2026-09-10T00:00:01.000Z" : "0001-01-01T00:00:00Z",
      ExitCode: 0,
      OOMKilled: false,
    },
  });
  return async (command, args, options) => {
    if (
      command === "/usr/bin/docker" &&
      args.includes("image") &&
      args.includes("inspect")
    )
      return {
        code: 0,
        stdout: JSON.stringify([
          {
            Id: `sha256:${"f".repeat(64)}`,
            Config: {
              Env: [],
              Labels: {},
              Volumes: null,
              WorkingDir: "/app",
              Cmd: [],
              Entrypoint: null,
            },
          },
        ]),
      };
    if (command === "/usr/bin/docker" && args.includes("ls"))
      return { code: 0, stdout: created && !removed ? containerId + "\n" : "" };
    if (command === "/usr/bin/docker" && args.includes("create")) {
      created = true;
      return { code: 0, stdout: containerId + "\n" };
    }
    if (command === "/usr/bin/docker" && args.includes("start")) {
      started = true;
      return { code: 0, stdout: containerId + "\n" };
    }
    if (
      removed &&
      command === "/usr/bin/docker" &&
      args.includes("container") &&
      args.includes("inspect")
    )
      return {
        code: 1,
        signal: null,
        stdout: "",
        stderr: "",
        stdoutBytes: 0,
        stderrBytes: 0,
      };
    if (command === "/usr/bin/docker" && args.includes("run"))
      return {
        code: 0,
        signal: null,
        stdout: `${containerId}\n`,
        stderr: "",
        stdoutBytes: 65,
        stderrBytes: 0,
      };
    if (command === "/usr/bin/docker" && args.includes("logs"))
      return {
        code: 0,
        signal: null,
        stdout: `${JSON.stringify({ version: "concord-physical-entrypoint-v1", identity: { ...(await readProcessIdentity()), pid: 1 } })}\n`,
        stderr: "",
        stdoutBytes: 100,
        stderrBytes: 0,
      };
    if (command === "/usr/bin/docker" && args.includes("wait")) {
      waited = true;
      await writeFile(
        join(root, "fixture-root", "physical-report.json"),
        JSON.stringify(report),
      );
      await writeFile(
        join(root, "fixture-root", "physical-cleanup.json"),
        JSON.stringify({
          fixtureId: ids.fixture,
          state: "verified",
          sourceCleanup: "completed",
          workspaceCleanup: "completed",
          operations: [ids.physical],
        }),
      );
      return {
        code: 0,
        signal: null,
        stdout: "0\n",
        stderr: "",
        stdoutBytes: 2,
        stderrBytes: 0,
      };
    }
    if (
      command === "/usr/bin/docker" &&
      args.includes("container") &&
      args.includes("inspect")
    )
      return {
        code: 0,
        signal: null,
        stdout: JSON.stringify([row()]),
        stderr: "",
        stdoutBytes: 1,
        stderrBytes: 0,
      };
    if (command === "/usr/bin/docker" && args.includes("rm")) {
      removed = true;
      return {
        code: 0,
        signal: null,
        stdout: "",
        stderr: "",
        stdoutBytes: 0,
        stderrBytes: 0,
      };
    }
    await writeFile(options.env.CONCORD_BROWSER_REPORT, JSON.stringify(report));
    return {
      code: 0,
      signal: null,
      stdout: "",
      stderr: "",
      stdoutBytes: 0,
      stderrBytes: 0,
    };
  };
}

test("physical acceptance executes the paused Docker/Vitest path and journals actual report evidence", async () => {
  const { root, context } = await setup();
  const { calls, rpc } = rpcRecorder();
  context.testHooks = {
    runProcess: runnerHook(root, {
      success: true,
      numTotalTests: 3,
      numPassedTests: 3,
      numFailedTests: 0,
      numPendingTests: 0,
    }),
  };
  try {
    const result = await runRetainedAcceptance(context, rpc, "physical");
    assert.equal(result.status, "passed");
    assert.equal(result.tests.total, 3);
    assert.equal(
      calls.some((call) => call.kind === "effect"),
      false,
    );
    assert.equal(calls.filter((call) => call.kind === "journal").length, 2);
    assert.deepEqual(
      calls
        .filter((call) => call.kind === "maintenance")
        .map((call) => call.data.phase),
      ["draining", "physical", "restoring", "normal"],
    );
    assert.match(
      calls.find((call) => call.kind === "journal").data.receipt.command,
      /vitest/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("browser acceptance requires an actual Playwright JSON report and reclaims only the retained scope", async () => {
  const { root, context } = await setup();
  const { calls, rpc } = rpcRecorder();
  context.testHooks = {
    runProcess: runnerHook(root, {
      stats: { expected: 4, unexpected: 0, flaky: 0, skipped: 0 },
    }),
  };
  try {
    const result = await runRetainedAcceptance(context, rpc, "browser");
    assert.equal(result.status, "passed");
    assert.equal(result.tests.total, 4);
    assert.equal(result.reclaimed, true);
    assert.deepEqual(
      calls
        .filter((call) => call.kind === "maintenance")
        .map((call) => call.data.phase),
      ["normal", "reclaiming"],
    );
    assert.equal(
      calls.some((call) => call.kind === "effect"),
      false,
    );
    assert.deepEqual(
      calls
        .filter((call) => call.kind === "journal")
        .map((call) => call.data.phase),
      ["intent", "intent", "verified", "verified"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("missing physical prerequisites refuse before maintenance and never report a synthetic pass", async () => {
  const { root, context } = await setup();
  const { calls, rpc } = rpcRecorder();
  delete context.receipts.physical;
  try {
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "physical"),
      /retained_physical_prerequisite_missing/,
    );
    assert.equal(calls.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a passing report cannot hide a nonzero physical process exit", async () => {
  const { root, context } = await setup();
  const { calls, rpc } = rpcRecorder();
  const run = runnerHook(root, {
    success: true,
    numTotalTests: 3,
    numPassedTests: 3,
    numFailedTests: 0,
  });
  context.testHooks = {
    runProcess: async (...args) => {
      const result = await run(...args);
      if (args[1].includes("wait")) result.stdout = "1\n";
      if (
        args[1].includes("container") &&
        args[1].includes("inspect") &&
        result.code === 0
      ) {
        const rows = JSON.parse(result.stdout);
        rows[0].State.ExitCode = 1;
        result.stdout = JSON.stringify(rows);
      }
      return result;
    },
  };
  try {
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "physical"),
      /retained_physical_process_failed/,
    );
    assert.equal(
      calls.some(
        (call) => call.kind === "journal" && call.data.phase === "verified",
      ),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("retained browser acceptance refuses a preexisting report before maintenance", async () => {
  const { root, context } = await setup();
  const { calls, rpc } = rpcRecorder();
  await writeFile(
    context.receipts.browser.reportPath,
    JSON.stringify({
      stats: { expected: 4, unexpected: 0, flaky: 0, skipped: 0 },
    }),
  );
  context.testHooks = { runProcess: async () => ({ code: 0, signal: null }) };
  try {
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "browser"),
      /retained_report_already_exists/,
    );
    assert.equal(
      calls.some((call) => call.kind === "maintenance"),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("physical owner namespace must match the inspected host process", async () => {
  const { root, context } = await setup();
  const { calls, rpc } = rpcRecorder();
  const run = runnerHook(root, {
    success: true,
    numTotalTests: 3,
    numPassedTests: 3,
    numFailedTests: 0,
  });
  context.testHooks = {
    runProcess: async (...args) => {
      const result = await run(...args);
      if (args[1].includes("logs")) {
        const message = JSON.parse(result.stdout);
        message.identity.pidNamespace = "34";
        result.stdout = JSON.stringify(message);
      }
      return result;
    },
  };
  try {
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "physical"),
      /retained_physical_host_identity_invalid/,
    );
    assert.equal(
      calls.some(
        (call) => call.kind === "maintenance" && call.data.phase === "physical",
      ),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resume verifies the recorded report and finishes restoration without executing the fixture again", async () => {
  const { root, context } = await setup();
  const recorder = rpcRecorder();
  let interrupt = true,
    starts = 0;
  const run = runnerHook(root, {
    success: true,
    numTotalTests: 3,
    numPassedTests: 3,
    numFailedTests: 0,
    numPendingTests: 0,
  });
  context.testHooks = {
    runProcess: async (...args) => {
      if (args[1].includes("start")) starts++;
      return run(...args);
    },
  };
  const rpc = async (kind, data) => {
    const result = await recorder.rpc(kind, data);
    if (kind === "journal" && data.phase === "verified")
      context.effects[
        `operator:physical_acceptance:acceptance:${data.operationId}`
      ] = { phase: "verified", receipt: data.receipt };
    if (kind === "maintenance" && data.phase === "restoring" && interrupt) {
      interrupt = false;
      throw Error("interrupted");
    }
    return result;
  };
  try {
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "physical"),
      /interrupted/,
    );
    assert.equal(
      (await runRetainedAcceptance(context, rpc, "physical")).status,
      "passed",
    );
    assert.equal(starts, 1);
    await writeFile(
      context.receipts.physical.reportPath,
      JSON.stringify({
        success: true,
        numTotalTests: 4,
        numPassedTests: 4,
        numFailedTests: 0,
      }),
    );
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "physical"),
      /retained_report_changed/,
    );
    assert.equal(starts, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("browser resume retains report identity and repeats no browser effects after a lost publication response", async () => {
  const { root, context } = await setup();
  const recorder = rpcRecorder(),
    publications = new Map();
  let interrupt = true,
    starts = 0;
  const run = runnerHook(root, {
    stats: { expected: 4, unexpected: 0, flaky: 0, skipped: 0 },
  });
  context.testHooks = {
    runProcess: async (...args) => {
      starts++;
      return run(...args);
    },
  };
  const rpc = async (kind, data) => {
    const result = await recorder.rpc(kind, data);
    if (kind === "journal" && data.phase === "verified")
      context.effects[
        `operator:browser_acceptance:acceptance:${data.operationId}`
      ] = { phase: "verified", receipt: data.receipt };
    if (kind === "publication") {
      if (publications.has(data.name))
        assert.equal(data.content, publications.get(data.name));
      publications.set(data.name, data.content);
      if (interrupt) {
        interrupt = false;
        throw Error("response_lost");
      }
    }
    return result;
  };
  try {
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "browser"),
      /response_lost/,
    );
    assert.equal(
      (await runRetainedAcceptance(context, rpc, "browser")).status,
      "passed",
    );
    assert.equal(starts, 1);
    await writeFile(
      context.receipts.browser.reportPath,
      JSON.stringify({
        stats: { expected: 5, unexpected: 0, flaky: 0, skipped: 0 },
      }),
    );
    await assert.rejects(
      runRetainedAcceptance(context, rpc, "browser"),
      /retained_report_changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
