import { beforeAll, afterAll, expect, test } from "vitest";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  commandExecutionRequestSchema,
  commandRequestSchema,
  commandLimits,
  commandSourcePreparationSchema,
  digestCommandRequest,
  digestCommandSourceDescriptor,
  type CommandExecutionRequest,
  type CommandResult,
} from "../../packages/contracts/src/index.js";
import { commandBodyDigest } from "../../packages/commands/src/protocol.js";
import { createCommandSources } from "../../apps/runner/src/command-sources.js";
import { createHostCommandRuntime } from "../../apps/runner/src/command-host-runtime.js";
import { readCommandPoolInventory } from "../../apps/runner/src/command-pool.js";
import {
  createCommandPodman,
  podmanRequest,
} from "../../apps/runner/src/command-podman.js";
import { createCommandAdmission } from "../../apps/runner/src/command-admission.js";
import { DatabaseSync } from "node:sqlite";
import { createCommandArtifactStore } from "../../packages/commands/src/artifact-store.js";
import {
  protectionWorkload,
  protectionRelease,
} from "./protection-fixture.mjs";
// This suite is a separate, mandatory acceptance gate. Missing prerequisites
// throw in setup; there is deliberately no environment-controlled skip.
let sources: Awaited<ReturnType<typeof createCommandSources>>;
let runtime: NonNullable<Awaited<ReturnType<typeof createHostCommandRuntime>>>;
let fixtureRoot: string,
  repository: string,
  revision: string,
  privateCanary: string;
const requests: CommandExecutionRequest[] = [];
const root = process.env.RUNNER_CHECKOUT_ROOT;

async function fixtureExec(
  name: string,
  command: string[],
  user = "1000:1000",
  input = Buffer.alloc(0),
) {
  const socket = process.env.RUNNER_ROOTLESS_SOCKET!;
  const container = await createCommandPodman(socket).inspect(name);
  if (
    !container ||
    container.Config.Labels["concord.pool"] !==
      process.env.RUNNER_ISOLATION_POOL_ID
  )
    throw new Error("fixture ownership invalid");
  const created = await podmanRequest({
    socket,
    method: "POST",
    path: `/containers/${container.Id}/exec`,
    body: {
      Cmd: command,
      User: user,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      Privileged: false,
    },
  });
  expect(created.status).toBe(201);
  const id = JSON.parse(created.body.toString()).Id;
  expect(id).toMatch(/^[0-9a-f]{64}$/);
  const result = await podmanRequest({
    socket,
    method: "POST",
    path: `/exec/${id}/start`,
    body: { Detach: false, Tty: false },
    input,
    maxBytes: 1048576,
  });
  const status = await podmanRequest({
    socket,
    method: "GET",
    path: `/exec/${id}/json`,
  });
  expect(JSON.parse(status.body.toString())).toMatchObject({
    Running: false,
    ExitCode: 0,
    ContainerID: container.Id,
  });
  return result.body;
}

function controlIdentity(request: CommandExecutionRequest) {
  const journal = new DatabaseSync(
    join(root!, "command-runtime/runtime.sqlite"),
    { readOnly: true },
  );
  try {
    const row = journal
      .prepare("SELECT token FROM executions WHERE id=?")
      .get(request.executionOperationId) as { token: string };
    return {
      version: "command-supervisor-v1",
      operation: request.executionOperationId,
      token: row.token,
    };
  } finally {
    journal.close();
  }
}

beforeAll(async () => {
  if (
    !root ||
    !process.env.RUNNER_POOL_CONFIG ||
    !process.env.RUNNER_ISOLATION_POOL_ID
  )
    throw new Error(
      "Isolation requires an administrator-designated rootless XFS test pool",
    );
  const inventory = await readCommandPoolInventory(
    process.env.RUNNER_POOL_CONFIG,
  );
  if (inventory.poolId !== process.env.RUNNER_ISOLATION_POOL_ID)
    throw new Error("Isolation pool confirmation does not match inventory");
  fixtureRoot = await mkdtemp(join(root, "isolation-"));
  repository = join(fixtureRoot, "repository");
  await mkdir(repository);
  const git = (...args: string[]) =>
    promisify(execFile)("git", args, { cwd: repository, timeout: 30000 });
  await git("init", "--initial-branch=main");
  await git("config", "user.name", "Isolation fixture");
  await git("config", "user.email", "isolation@example.test");
  await writeFile(join(repository, "original"), "exact\n");
  for (const file of [
    "draft-preview.html",
    "draft-preview.mjs",
    "concord-draft-preview.json",
  ]) {
    await writeFile(
      join(repository, file),
      await readFile(new URL(file, import.meta.url)),
    );
  }
  await git("add", ".");
  await git("commit", "-m", "Pinned isolation input");
  revision = (await git("rev-parse", "HEAD")).stdout.trim();
  privateCanary = join(fixtureRoot, "not-mounted");
  await writeFile(privateCanary, "private-host-canary");
  sources = await createCommandSources(join(root, "command-sources"), {
    localRepository: () => repository,
  });
  runtime = (await createHostCommandRuntime({ root, sources }))!;
  if (!runtime) throw new Error("Rootless runtime is not configured");
  await expect
    .poll(() => runtime.available(), { timeout: 600000, interval: 500 })
    .toBe(true);
}, 650000);

afterAll(async () => {
  try {
    if (runtime) {
      for (const request of requests) {
        const result = await finish(request);
        expect(result.cleanup).toBe("completed");
        expect(result.sourceCleanup).toBe("completed");
      }
    }
  } finally {
    await runtime?.close();
    await sources?.close();
    if (fixtureRoot) await rm(fixtureRoot, { recursive: true });
  }
}, 650000);

async function start(script: string | string[], workingDirectory = ".") {
  const id = crypto.randomUUID();
  const preparationId = crypto.randomUUID();
  const command = commandRequestSchema.parse({
    version: "command-request-v1",
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    generation: 1,
    command: {
      executable: "node",
      arguments: typeof script === "string" ? ["-e", script] : script,
      workingDirectory,
    },
    sources: [
      {
        kind: "context",
        availability: "unavailable",
        connectionId: null,
        sourceGeneration: null,
        snapshotId: null,
        revision: null,
      },
      {
        kind: "code",
        availability: "available",
        connectionId: id,
        sourceGeneration: 1,
        snapshotId: id,
        revision,
      },
    ],
    limits: commandLimits,
    network: "none",
    secrets: [],
    resultContractVersion: "command-result-v1",
  });
  const request = commandExecutionRequestSchema.parse({
    version: "command-execution-v1",
    requestOperationId: id,
    executionOperationId: id,
    executionId: id,
    command,
    commandDigest: await digestCommandRequest(command),
    policyDecisionId: id,
    policy: {
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.local-tool-review",
      reason: "local_tool_requires_review",
      limits: commandLimits,
    },
    reviewId: id,
    objectPrefix: `workspaces/${id}/sessions/${id}/commands/${id}/executions/${id}`,
  });
  const descriptor = {
    version: "command-source-descriptor-v1" as const,
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    executionId: id,
    executionOperationId: id,
    sources: command.sources.map((pin) =>
      pin.availability === "available"
        ? { ...pin, url: "https://isolation.example.test/repository.git" }
        : pin,
    ),
  };
  const signed = new DatabaseSync(
    join(root!, "command-state", "operations.sqlite"),
  );
  try {
    await createCommandAdmission(root!).admit(
      signed,
      {
        ...request,
        executionBodyDigest: commandBodyDigest(JSON.stringify(request)),
      },
      () => {
        signed
          .prepare(
            "INSERT INTO operations(id,execution_id,action,digest,body) VALUES(?,?,'execute',?,?)",
          )
          .run(
            id,
            id,
            commandBodyDigest(JSON.stringify(request)),
            JSON.stringify(request),
          );
      },
    );
  } finally {
    signed.close();
  }
  const prepared = await sources.prepare(
    commandSourcePreparationSchema.parse({
      version: "command-source-preparation-v1",
      requestOperationId: preparationId,
      executionOperationId: id,
      policyDecisionId: id,
      commandDigest: request.commandDigest,
      executionBodyDigest: commandBodyDigest(JSON.stringify(request)),
      descriptor,
      descriptorDigest: await digestCommandSourceDescriptor(descriptor),
      credentials: [],
    }),
  );
  await expect
    .poll(() => runtime.available(), { timeout: 600000, interval: 500 })
    .toBe(true);
  requests.push(request);
  // Approved runtime test seam: the source guard is real; PostgreSQL authority
  // and signatures have their own runner/API integration tests.
  await runtime
    .execute(request, "a".repeat(64), prepared, (create) =>
      sources.lock(id, async () => {
        if (!(await sources.recoverExecution(request, true)))
          throw new Error("source guard failed");
        return create();
      }),
    )
    .catch((error) => {
      if (error.message !== "command_runtime_pending") throw error;
    });
  return request;
}
async function finish(request: CommandExecutionRequest) {
  let result: CommandResult | null = null;
  await expect
    .poll(
      async () => {
        result = await runtime.recover(request, "a".repeat(64));
        return result !== null;
      },
      { timeout: 650000, interval: 500 },
    )
    .toBe(true);
  return result! as CommandResult;
}

test("exact bases, isolated writable files and protected supervisor survive hostile local code", async () => {
  const forbidden = [
    privateCanary,
    process.cwd(),
    `${root}/command-state/operations.sqlite`,
    process.env.RUNNER_WORKSPACE_ROOT!,
    process.env.RUNNER_ROOTLESS_SOCKET!,
    "/var/run/docker.sock",
    "/proc/1/environ",
    "/proc/1/mem",
    "/proc/1/fd/0",
    "/inputs/context",
  ];
  const request = await start(
    `const fs=require('node:fs'),a=require('node:assert/strict');a.equal(fs.readFileSync('/inputs/code/original','utf8'),'exact\\n');a.throws(()=>fs.writeFileSync('/inputs/code/original','wrong'));for(const p of ${JSON.stringify(forbidden)})a.throws(()=>fs.closeSync(fs.openSync(p,'r')));for(const k of Object.keys(process.env))a.ok(!/TOKEN|SECRET|DATABASE|S3_|PROXY/.test(k));process.kill(1,'SIGSEGV');process.kill(1,'SIGTERM');fs.writeFileSync('changed',Buffer.from([0,1,255]));console.log('isolated');`,
  );
  const result = await finish(request);
  expect(result).toMatchObject({
    state: "completed",
    exitCode: 0,
    cleanup: "completed",
    sourceCleanup: "completed",
  });
  expect(result.stdout.head).toContain("isolated");
  expect(result.changedFiles.files).toEqual([
    { path: "changed", change: "added" },
  ]);
  expect(await readFile(privateCanary, "utf8")).toBe("private-host-canary");
  expect(await readFile(join(repository, "original"), "utf8")).toBe("exact\n");
}, 650000);

test.each([
  [
    "persistent",
    "available",
    "Passed",
    "The submitted draft is listed after reload.",
  ],
  ["transient", "available", "Failed", "The list is empty after reload."],
  ["rejected", "available", "Failed", "The list is empty after reload."],
  ["missing", "available", "Blocked", "The contributor fixture is missing."],
  [
    "missing",
    "screenshot",
    "Passed",
    "The preview viewport was captured as a PNG.",
  ],
  [
    "preexisting",
    "available",
    "Blocked",
    "A draft with the confirmed name already exists. Choose another name.",
  ],
  [
    "large-capture",
    "optional",
    "Passed",
    "The submitted draft is listed after reload.",
  ],
  [
    "large-capture",
    "required",
    "Blocked",
    "The required screenshot could not be captured.",
  ],
])(
  "browser observes the pinned %s draft fixture with %s capture",
  async (fixture, capture, outcome, observation) => {
    const screenshotOnly = capture === "screenshot";
    const id = crypto.randomUUID();
    const viewport =
      fixture === "large-capture"
        ? { width: 2048, height: 1536 }
        : { width: 390, height: 844 };
    const request = await start([
      "/opt/concord/browser-qa/draft-preview-check.mjs",
      fixture,
      screenshotOnly ? "required" : capture,
      JSON.stringify({
        id,
        revision,
        ...viewport,
        expectedListState: screenshotOnly ? null : "listed",
        ...(screenshotOnly ? { mode: "screenshot" } : {}),
      }),
      "Submit a named draft and reload.",
      "The submitted draft is listed after reload.",
      fixture === "preexisting"
        ? "Disposable contributor  draft "
        : "Disposable contributor draft",
    ]);
    expect(request.command.sources).toContainEqual(
      expect.objectContaining({ kind: "code", revision }),
    );
    const result = await finish(request);
    expect(result).toMatchObject({
      state: "completed",
      exitCode: 0,
      cleanup: "completed",
    });
    expect(result.stdout.artifact).not.toBeNull();
    const output = await createCommandArtifactStore()!.get(
      result.stdout.artifact!,
    );
    const record = JSON.parse(output.toString("utf8"));
    if (screenshotOnly) {
      expect(record.mode).toBe("screenshot");
      expect(record).not.toHaveProperty("submissionStatus");
      expect(record).not.toHaveProperty("draftName");
    }
    if (fixture === "rejected") expect(record.submissionStatus).toBe(422);
    expect(record).toMatchObject({
      id,
      revision,
      outcome,
      observation,
      viewport,
    });
    if (capture !== "available" && !screenshotOnly) {
      expect(record.screenshot).toBeNull();
      return;
    }
    const png = Buffer.from(record.screenshot, "base64");
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 844]);
  },
  650000,
);

test("public, Compose, DNS and metadata destinations cannot be reached", async () => {
  const request = await start(
    `const net=require('node:net'),dns=require('node:dns').promises;Promise.all([['1.1.1.1',443],['169.254.169.254',80],['api',4100],['postgres',5432]].map(([host,port])=>new Promise((resolve,reject)=>{const s=net.connect({host,port});s.setTimeout(1000);s.on('connect',()=>{s.destroy();reject(Error('network accessible'))});s.on('error',resolve);s.on('timeout',()=>{s.destroy();resolve()})})).concat([Promise.race([dns.lookup('example.com').then(()=>{throw Error('DNS accessible')}),new Promise(r=>setTimeout(r,2000))]).catch(e=>{if(e.message==='DNS accessible')throw e})])).then(()=>console.log('network denied')).catch(()=>process.exitCode=1);`,
  );
  expect(await finish(request)).toMatchObject({
    state: "completed",
    exitCode: 0,
  });
}, 650000);

test.each(["stdout", "stderr"])(
  "%s is capped at the real ten-MiB boundary",
  async (stream) => {
    const result = await finish(
      await start(
        `process.${stream}.write(Buffer.alloc(10485761,97));setInterval(()=>{},1000);`,
      ),
    );
    expect(result).toMatchObject({
      state: "failed",
      reason: `${stream}_limit`,
      cleanup: "completed",
    });
    expect(result[stream as "stdout" | "stderr"].artifact?.bytes).toBe(
      10485760,
    );
  },
  650000,
);

test("nonzero exit retains a complete result", async () => {
  expect(
    await finish(await start("console.log('partial');process.exitCode=7")),
  ).toMatchObject({ state: "completed", exitCode: 7, cleanup: "completed" });
}, 650000);

test("workload TRACEME and SIGSTOP produce an actual terminal exit, not a stopped receipt", async () => {
  const request = await start(
    "process.execve('/usr/local/bin/concord-supervisor',['concord-supervisor','traceme-stop'],process.env)",
  );
  const result = await finish(request);
  expect(result).toMatchObject({
    state: "completed",
    reason: "process_exited",
    exitCode: 7,
    signal: null,
    cleanup: "completed",
  });
  expect(result.stdout.head).toBe("before stop\nafter stop\n");
}, 650000);

test("the five-minute deadline is enforced without runner polling", async () => {
  const request = await start(
    "console.log('before timeout');setInterval(()=>{},1000)",
  );
  await runtime.close();
  await delay(365000);
  runtime = (await createHostCommandRuntime({ root: root!, sources }))!;
  expect(await finish(request)).toMatchObject({
    state: "timed_out",
    reason: "wall_time_limit",
    cleanup: "completed",
  });
}, 650000);

test("cancellation kills detached descendants and recovery does not launch again", async () => {
  const request = await start(
    "const fs=require('node:fs');const child=require('node:child_process').spawn(process.execPath,['-e',\"setInterval(()=>{},1000)\"],{detached:true,stdio:'ignore'});child.unref();console.log('before cancellation');fs.writeFileSync('ready',String(child.pid));setInterval(()=>{},1000)",
  );
  const podman = createCommandPodman(process.env.RUNNER_ROOTLESS_SOCKET!);
  await expect
    .poll(
      async () =>
        fixtureExec(`concord-command-${request.executionOperationId}`, [
          "/usr/local/bin/node",
          "-e",
          "process.exit(require('node:fs').existsSync('/workspace/repo/ready')?0:1)",
        ]).then(
          () => true,
          () => false,
        ),
      { timeout: 60000, interval: 250 },
    )
    .toBe(true);
  const childPid = Number(
    (
      await fixtureExec(`concord-command-${request.executionOperationId}`, [
        "/usr/local/bin/node",
        "-e",
        "process.stdout.write(require('node:fs').readFileSync('/workspace/repo/ready'))",
      ])
    ).toString(),
  );
  await runtime.close();
  try {
    const identity = controlIdentity(request),
      name = `concord-command-${request.executionOperationId}`;
    expect(
      JSON.parse(
        (
          await podman.control(name, { ...identity, action: "cancel" })
        ).toString(),
      ).accepted,
    ).toBe(true);
    await expect
      .poll(
        async () =>
          JSON.parse(
            (
              await podman.control(
                name,
                { ...identity, action: "status" },
                48 * 1024 * 1024,
              )
            ).toString(),
          ).state,
        { timeout: 60000, interval: 250 },
      )
      .toBe("terminal");
    expect((await podman.inspect(name))?.State.Running).toBe(true);
    expect(
      JSON.parse(
        (
          await podman.control(name, {
            ...identity,
            action: "collection-quiescence",
          })
        ).toString(),
      ),
    ).toEqual({ verified: true });
    await fixtureExec(
      name,
      [
        "/usr/local/bin/node",
        "-e",
        `if(require('node:fs').existsSync('/proc/${childPid}'))process.exit(1)`,
      ],
      "1001:1001",
    );
  } finally {
    runtime = (await createHostCommandRuntime({ root: root!, sources }))!;
  }
  const result = await finish(request);
  expect(result).toMatchObject({ state: "cancelled", cleanup: "completed" });
  expect(result.stdout.head).toContain("before cancellation");
  expect(
    await podman.inspect(`concord-command-${request.executionOperationId}`),
  ).toBeNull();
  expect(await runtime.recover(request, "a".repeat(64))).toEqual(result);
}, 650000);

test("runner replacement recovers the same execution and original attestation", async () => {
  const request = await start(
    "setTimeout(()=>{console.log('recovered');process.exitCode=9},15000)",
  );
  await runtime.close();
  runtime = (await createHostCommandRuntime({ root: root!, sources }))!;
  const result = await finish(request);
  expect(result).toMatchObject({
    state: "completed",
    exitCode: 9,
    verificationDigest: "a".repeat(64),
  });
  expect(result.stdout.head).toContain("recovered");
}, 650000);

test("aggregate disk quota is independent of memory and cannot be escaped across files", async () => {
  const request = await start(
    `const fs=require('node:fs'),a=require('node:assert/strict'),b=Buffer.alloc(1048576,90);let n=0;const f=[fs.openSync('a','w'),fs.openSync('b','w')];try{for(;n<=1024;n++){fs.writeSync(f[n%2],b);fs.fsyncSync(f[n%2]);}throw Error('unbounded disk')}catch(e){a.equal(e.code,'EDQUOT');a.ok(n>512&&n<=1024);console.log('quota '+n)}finally{f.forEach(fs.closeSync)}`,
  );
  const result = await finish(request);
  expect(result.stdout.head).toMatch(/quota (?:[5-9][0-9]{2}|10[0-2][0-9])/);
  expect(result.reason).toBe("disk_limit");
  expect(result.cleanup).toBe("completed");
}, 650000);

test("kernel access checks protect client startup stdin, supervisor memory and terminal output", async () => {
  const barrier = `concord-protection-${crypto.randomUUID()}`;
  const request = await start(protectionWorkload(barrier));
  const podman = createCommandPodman(process.env.RUNNER_ROOTLESS_SOCKET!);
  const name = `concord-command-${request.executionOperationId}`;
  await expect
    .poll(
      () =>
        fixtureExec(name, [
          "/usr/local/bin/node",
          "-e",
          "process.exit(require('node:fs').existsSync('/workspace/repo/protection-ready')?0:1)",
        ]).then(
          () => true,
          () => false,
        ),
      { timeout: 60000, interval: 100 },
    )
    .toBe(true);
  await runtime.close();
  try {
    const identity = controlIdentity(request);
    expect(
      JSON.parse(
        (
          await podman.control(name, { ...identity, action: "status" })
        ).toString(),
      ).state,
    ).toBe("running");
    await fixtureExec(
      name,
      ["/usr/local/bin/node", "-e", protectionRelease(barrier)],
      "1001:1001",
    );
    await expect
      .poll(
        async () =>
          JSON.parse(
            (
              await podman.control(
                name,
                { ...identity, action: "status" },
                48 * 1024 * 1024,
              )
            ).toString(),
          ).state,
        { timeout: 60000, interval: 250 },
      )
      .toBe("terminal");
    const hostile = await fixtureExec(
      name,
      ["/usr/local/bin/concord-supervisor", "security-probe"],
      "1000:1000",
      Buffer.from(JSON.stringify(identity)),
    );
    expect(hostile.toString()).toContain("security denied");
    const denied = await podman.control(name, {
      ...identity,
      token: "0".repeat(64),
      action: "ack-collected",
    });
    expect(denied.length).toBe(0);
    const forged = await podman.control(name, {
      ...identity,
      action: "publish-result",
      result: { state: "completed", exitCode: 99 },
    });
    expect(forged.length).toBe(0);
    const held = fixtureExec(
      name,
      ["/usr/local/bin/concord-supervisor", "startup-canary"],
      "1001:1001",
      Buffer.from("private-startup-canary"),
    );
    try {
      await expect
        .poll(
          () =>
            fixtureExec(name, [
              "/usr/local/bin/concord-supervisor",
              "startup-attack",
            ]).then(
              (bytes) => bytes.toString(),
              () => "not observed",
            ),
          { timeout: 2500, interval: 100 },
        )
        .toContain("startup stdin denied");
    } finally {
      await held;
    }
    const output = await podman.control(name, {
      ...identity,
      action: "read-artifact",
      artifact: "stdout",
      offset: 0,
    });
    expect(output.toString()).toBe("authentic output\n");
  } finally {
    runtime = (await createHostCommandRuntime({ root: root!, sources }))!;
  }
  expect(await finish(request)).toMatchObject({
    state: "completed",
    exitCode: 0,
    stdout: { head: "authentic output\n" },
  });
}, 650000);

test("repository-root substitution is a collection failure, never an empty successful diff", async () => {
  const request = await start(
    "const fs=require('node:fs');fs.renameSync('/workspace/repo','/workspace/hidden');fs.symlinkSync('/inputs/code','/workspace/repo');console.log('retained')",
  );
  expect(await finish(request)).toMatchObject({
    state: "failed",
    reason: "collection_failed",
    stdout: { head: "retained\n" },
    cleanup: "completed",
  });
}, 650000);

test("setup and special-file collection failures still reclaim their leases", async () => {
  expect(
    await finish(
      await start("console.log('must not run')", "missing-directory"),
    ),
  ).toMatchObject({
    state: "failed",
    reason: "sandbox_setup_failed",
    cleanup: "completed",
  });
  expect(
    await finish(
      await start(
        "console.log('partial');require('node:child_process').execFileSync('mkfifo',['special'])",
      ),
    ),
  ).toMatchObject({
    state: "failed",
    reason: "collection_failed",
    stdout: { head: "partial\n" },
    cleanup: "completed",
  });
}, 650000);

test.each([
  [
    "memory_limit",
    "const pages=[];for(;;)pages.push(Buffer.alloc(8388608,90))",
  ],
  [
    "process_limit",
    "for(let i=0;i<150;i++)require('node:child_process').spawn('/bin/sleep',['30'],{stdio:'ignore'}).on('error',()=>{});setTimeout(()=>process.exit(0),1000)",
  ],
])(
  "%s is observable from actual cgroup enforcement",
  async (reason, script) => {
    expect(await finish(await start(script))).toMatchObject({
      state: "failed",
      reason,
      cleanup: "completed",
    });
  },
  650000,
);
