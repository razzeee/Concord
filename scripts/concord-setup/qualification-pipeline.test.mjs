import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { mkdtemp, open, rm, symlink, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  digest,
  bytesDigest,
  planInstallation,
  validatePlan,
} from "./plan.mjs";
import { requiredWriteSteps, runBuildTool } from "./images.mjs";
import {
  validateInputs,
  resolveInstalled,
  resolveCandidate,
  openRegular,
  rpmdbHash,
} from "./qualification-resolver.mjs";
import {
  validateLaunch,
  qemuArguments,
  runGuestProtocol,
  launchVm,
  shutdownVm,
  processIdentity,
} from "./qualification-launch.mjs";
import { planGuest } from "./qualification-guest-plan.mjs";
import { reviewRecipe } from "./qualification-review.mjs";
import {
  artifactStorageFixture,
  evidenceFixture,
  outputFixture,
} from "./qualification-fixture.mjs";
import { decodedResult } from "./qualification.mjs";

function fixture() {
  const images = Object.fromEntries(
    ["postgres", "forgejo", "node", "nginx", "rust", "playwright"].map((k) => [
      k,
      `${k}@sha256:${"a".repeat(64)}`,
    ]),
  );
  const writeBudgets = Object.fromEntries(
    Object.entries(requiredWriteSteps(images)).map(([k, role]) => [
      k,
      { role, bytes: 100 },
    ]),
  );
  const inputs = {
    version: "concord-qualification-inputs-v1",
    images,
    repositories: [
      {
        id: "fedora",
        repomd: "/cache/repomd.xml",
        primary: "/cache/primary.xml",
        payloads: ["/cache/podman.rpm"],
      },
    ],
    writeBudgets,
    marginBytes: 10,
  };
  const source = {
    root: "/source",
    dirty: false,
    manifest: [
      { path: "Dockerfile", sha256: "a".repeat(64), bytes: 1, mode: 420 },
    ],
    helperDigest: "b".repeat(64),
  };
  const packages = [{ name: "podman", nevra: "podman-5.8.4-1.x86_64" }],
    fs = { filesystem: "fixture-fs", available: 1024 ** 4 };
  const facts = {
    os: "fedora",
    release: "44",
    architecture: "x64",
    kernel: "fixture-kernel",
    memoryBytes: 8192,
    cpus: 2,
    systemd: true,
    cgroupV2: true,
    selinux: "Enforcing",
    machineId: "fixture-machine",
    bootId: "fixture-boot",
    operator: {
      uid: 1000,
      gid: 1000,
      name: "concord-qualifier",
      home: "/home/concord-qualifier",
      groups: [1000],
    },
    docker: {
      id: "fixture-daemon",
      endpoint: "unix:///run/docker.sock",
      compose: "2.24.4",
      root: "/var/lib/docker",
    },
    accounts: { users: [], groups: [], subuids: [], subgids: [] },
    packages,
    privilegedInspection: { selinuxPolicyDigest: "c".repeat(64) },
    filesystems: { backing: fs, source: fs, build: fs, application: fs },
    blockers: [],
  };
  Object.assign(facts, artifactStorageFixture());
  const totals = (role) =>
    Object.values(writeBudgets)
      .filter((b) => b.role === role)
      .reduce((n, b) => n + b.bytes, 0);
  const candidate = {
    version: "concord-qualified-input-candidate-v1",
    sourceHash: digest(source.manifest),
    inputsHash: digest(inputs),
    rpmdbHash: digest(packages),
    repositories: [],
    observations: [],
    recipe: {
      version: "concord-fedora-qualification-v1",
      release: "44",
      architecture: "x64",
      podman: "5.8.4",
      crun: "1.28",
      sourceHash: digest(source.manifest),
      buildBytes: totals("build"),
      applicationBytes: totals("application"),
      writeBudgets,
      images,
      packages: packages.map((p) => ({
        ...p,
        sha256: "d".repeat(64),
        repository: "fedora",
        signer: "abc",
      })),
      selinuxPolicyDigest: "c".repeat(64),
      evidence: null,
    },
    executable: false,
  };
  candidate.rpmdbHash = rpmdbHash(packages);
  const proofRecipe = structuredClone(candidate.recipe);
  evidenceFixture(proofRecipe);
  candidate.repositories = proofRecipe.provenance.repositories;
  candidate.recipe.provenance = {
    rpmdbHash: candidate.rpmdbHash,
    repositories: candidate.repositories,
  };
  const guest = planGuest(facts, source, candidate, inputs);
  const launch = {
    version: "concord-qualification-launch-v1",
    runId: "11111111-1111-4111-8111-111111111111",
    definition: {
      cpus: 2,
      memoryMiB: 8192,
      diskBytes: 64 * 1024 ** 3,
      machine: "q35",
      cpu: "max",
      network: "none",
      diskFormat: "raw",
    },
    sourceHash: candidate.sourceHash,
    helperDigest: source.helperDigest,
    bundleDigest: "e".repeat(64),
    imageDigest: "f".repeat(64),
    imageBytes: 1024,
    inputs,
  };
  return { inputs, guest, launch, packages };
}
test("candidate derivation cannot pass public installer validation", () => {
  const { guest } = fixture();
  assert.equal(guest.plan.executable, true);
  assert.throws(() => validatePlan(guest.plan));
  assert.equal(
    planInstallation(
      guest.plan.host,
      { recipes: [guest.candidate.recipe] },
      guest.plan.source,
    ).executable,
    false,
  );
});
test("VM arguments have only inherited owned file descriptors and no host networking", () => {
  const { launch } = fixture(),
    args = qemuArguments(launch);
  assert.ok(args.includes("none"));
  assert.ok(
    args.includes(
      "if=none,id=owned,format=raw,file=/proc/self/fd/3,cache=none",
    ),
  );
  assert.ok(
    !args.some(
      (a) =>
        a.includes("/dev/") || a.includes("virtfs") || a.includes("hostfwd"),
    ),
  );
  for (const change of [
    { cpus: 1 },
    { cpu: "host" },
    { network: "bridge" },
    { diskFormat: "qcow2" },
    { diskBytes: 1 },
    { path: "/dev/sda" },
  ])
    assert.throws(() =>
      validateLaunch({
        ...launch,
        definition: { ...launch.definition, ...change },
      }),
    );
});
test("driver records the exact plan before separate execution approval and retains failed stage", async () => {
  const { launch, guest } = fixture(),
    calls = [];
  const replies = [
    { type: "plan", launchHash: digest(launch), guest },
    {
      type: "failed",
      launchHash: digest(launch),
      planHash: guest.planHash,
      sequence: 0,
      qualified: false,
    },
  ];
  const result = await runGuestProtocol(
    launch,
    {
      read: async () => {
        calls.push("read");
        return replies.shift();
      },
      write: async (value) => {
        calls.push(["execute", value]);
      },
    },
    {
      record: async (name) => calls.push(name),
      confirm: async (phrase) => {
        calls.push(["confirm", phrase]);
        return true;
      },
    },
  );
  assert.equal(result.type, "failed");
  assert.deepEqual(
    calls.map((c) => (Array.isArray(c) ? c[0] : c)),
    ["read", "guest-plan.json", "confirm", "execute", "read", "event-0.json"],
  );
});
test("declined execution sends no command; cross-run plans refuse before approval", async () => {
  const { launch, guest } = fixture();
  let writes = 0,
    confirms = 0;
  const channel = {
    read: async () => ({ type: "plan", launchHash: digest(launch), guest }),
    write: async () => {
      writes++;
    },
  };
  const hooks = {
    record: async () => {},
    confirm: async () => {
      confirms++;
      return false;
    },
  };
  assert.equal(
    (await runGuestProtocol(launch, channel, hooks)).type,
    "declined",
  );
  assert.equal(writes, 0);
  channel.read = async () => ({
    type: "plan",
    launchHash: "a".repeat(64),
    guest,
  });
  await assert.rejects(runGuestProtocol(launch, channel, hooks));
  assert.equal(confirms, 1);
});
test("RPM resolver requires unique matching signed cached payload identity", () => {
  const { packages } = fixture();
  const payload = {
    ...packages[0],
    sha256: "a".repeat(64),
    repository: "fedora",
    signer: "key",
  };
  assert.deepEqual(
    resolveInstalled(packages, packages, [{ payloads: [payload] }]),
    [payload],
  );
  for (const rows of [
    [],
    [{ payloads: [payload, payload] }],
    [{ payloads: [{ ...payload, nevra: "other" }] }],
  ])
    assert.throws(() => resolveInstalled(packages, packages, rows));
});
test("complete candidate resolver uses only read queries and refuses inaccessible provenance", async () => {
  const { guest, inputs } = fixture(),
    calls = [];
  const query = (argv) => {
    calls.push(argv);
    let text;
    if (argv[0] === "/usr/bin/podman") text = "podman version 5.8.4";
    else if (argv[0] === "/usr/bin/crun") text = "crun version 1.28";
    else if (argv[0] === "/usr/bin/node") text = "v24.1.0";
    else if (argv[0] === "/usr/bin/docker")
      text = JSON.stringify([
        {
          Os: "linux",
          Architecture: "amd64",
          Id: `sha256:${"a".repeat(64)}`,
          RepoDigests: [argv.at(-1)],
        },
      ]);
    else if (argv.includes("--requires")) text = "cap-one\nrpmlib(Foo) <= 1";
    else text = "podman\tpodman-5.8.4-1.x86_64\n";
    return {
      argv,
      exitCode: 0,
      error: null,
      stdout: { text, truncated: false },
      stderr: { truncated: false },
    };
  };
  const repository = async () => ({
    id: "fedora",
    payloads: guest.candidate.recipe.packages,
  });
  const result = await resolveCandidate(
    guest.plan.source,
    guest.plan.host,
    inputs,
    { query, repository },
  );
  assert.equal(result.executable, false);
  assert.equal(result.recipe.evidence, null);
  assert.equal(result.recipe.selinuxPolicyDigest, null);
  assert.ok(
    calls.some(
      (a) =>
        a.includes("--whatprovides") &&
        a.at(-2) === "--" &&
        a.at(-1) === "cap-one",
    ),
  );
  assert.ok(
    calls.every(
      (a) =>
        !a.some((v) =>
          ["install", "pull", "refresh", "dnf", "dnf5"].includes(v),
        ),
    ),
  );
  await assert.rejects(
    resolveCandidate(guest.plan.source, guest.plan.host, inputs, {
      query,
      repository: async () => {
        throw Object.assign(Error("cache_read_denied"), { code: "EACCES" });
      },
    }),
    /cache_read_denied/,
  );
});
test("input schema rejects missing budgets and arbitrary fields", () => {
  const { inputs } = fixture();
  validateInputs(inputs);
  assert.throws(() => validateInputs({ ...inputs, refresh: true }));
  delete inputs.writeBudgets["build:api"];
  assert.throws(() => validateInputs(inputs));
});
test("read-only descriptors reject symlink payloads", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-resolver-"));
  try {
    await symlink("/etc/passwd", join(root, "payload"));
    await assert.rejects(openRegular(join(root, "payload")));
  } finally {
    await rm(root, { recursive: true });
  }
});
test("launch rejects a hardlinked target disk before confirmation or QEMU", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-target-"));
  let confirms = 0;
  try {
    const f = await open(join(root, "foreign"), "wx", 0o600);
    await f.close();
    await link(join(root, "foreign"), join(root, "guest.raw"));
    await assert.rejects(
      launchVm(root, async () => {
        confirms++;
        return false;
      }),
      /qualification_owned_file_invalid/,
    );
    assert.equal(confirms, 0);
  } finally {
    await rm(root, { recursive: true });
  }
});
test("shutdown rejects a replayed process generation before connecting or confirming", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-shutdown-"));
  const { launch } = fixture();
  let confirms = 0;
  try {
    for (const [name, data] of [
      ["launch.json", launch],
      [
        "launched.json",
        {
          launchHash: digest(launch),
          process: {
            pid: process.pid,
            startTime: "0",
            bootId: "wrong",
            executable: "/wrong",
          },
        },
      ],
    ]) {
      const f = await open(join(root, name), "wx", 0o600);
      await f.writeFile(JSON.stringify(data));
      await f.close();
    }
    await assert.rejects(
      shutdownVm(root, async () => {
        confirms++;
        return false;
      }),
      /qualification_qemu_process_changed/,
    );
    assert.equal(confirms, 0);
  } finally {
    await rm(root, { recursive: true });
  }
});
test("startup failure can stop only its recorded live fake child without QMP", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-starting-")),
    { launch } = fixture();
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
    stdio: "ignore",
  });
  const exited = new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  try {
    await new Promise((ok, no) => {
      child.once("spawn", ok);
      child.once("error", no);
    });
    const identity = await processIdentity(child.pid);
    for (const [name, value] of [
      ["launch.json", launch],
      ["starting.json", { process: identity, launchHash: digest(launch) }],
    ]) {
      const f = await open(join(root, name), "wx", 0o600);
      await f.writeFile(JSON.stringify(value));
      await f.close();
    }
    const result = await shutdownVm(root, async (phrase) =>
      phrase.startsWith("shutdown-starting "),
    );
    assert.equal(result.starting, true);
    assert.equal((await exited).signal, "SIGKILL");
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exited;
    await rm(root, { recursive: true });
  }
});
test("build observer receives actual nonzero child exit and bounded output before rejection", async () => {
  const records = [];
  await assert.rejects(
    runBuildTool(
      "/usr/bin/false",
      [],
      { PATH: "/usr/bin" },
      undefined,
      async (r) => records.push(r),
    ),
    /image_tool_failed/,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].exitCode, 1);
  assert.equal(records[0].stdout.bytes, 0);
  assert.equal(records[0].stdout.sha256, bytesDigest(""));
});
test("cached XML parser verifies compressed-file digest without writing cache", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-primary-"));
  const files = [];
  try {
    const primary =
      '<metadata xmlns="http://linux.duke.edu/metadata/common"><package><name>podman</name><arch>x86_64</arch><version epoch="0" ver="5.8.4" rel="1"/><checksum type="sha256">' +
      "a".repeat(64) +
      "</checksum></package></metadata>";
    const compressed = gzipSync(primary);
    const repomd =
      '<repomd xmlns="http://linux.duke.edu/metadata/repo"><data type="primary"><checksum type="sha256">' +
      bytesDigest(compressed) +
      "</checksum></data></repomd>";
    for (const [name, text] of [
      ["repomd", repomd],
      ["primary", compressed],
    ]) {
      const f = await open(join(root, name), "wx+", 0o600);
      await f.writeFile(text);
      files.push(f);
    }
    const run = () =>
      spawnSync(
        "/usr/bin/python3",
        ["-I", "-S", "scripts/concord-setup/cached-primary.py"],
        {
          stdio: ["ignore", "pipe", "pipe", ...files.map((f) => f.fd)],
          encoding: "utf8",
        },
      );
    const success = run();
    assert.equal(success.status, 0);
    assert.equal(
      JSON.parse(success.stdout).packages[0].nevra,
      "podman-5.8.4-1.x86_64",
    );
    await files[1].write("x", 0, "utf8");
    assert.notEqual(run().status, 0);
  } finally {
    for (const f of files) await f.close();
    await rm(root, { recursive: true });
  }
});
test("guest bootstrap tests run without root or a VM", () => {
  const r = spawnSync(
    "/usr/bin/python3",
    ["-I", "-B", "scripts/concord-setup/qualification-guest.test.py"],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
});

function traceFixture() {
  const { launch, guest } = fixture(),
    launchHash = digest(launch),
    bootId = "second-boot",
    q = structuredClone(guest.candidate.recipe),
    e = evidenceFixture(q);
  guest.candidate.repositories = q.provenance.repositories;
  guest.candidate.rpmdbHash = q.provenance.rpmdbHash;
  const host = Object.fromEntries(
    ["machineId", "bootId", "kernel", "cpus", "memoryBytes"].map((k) => [
      k,
      guest.plan.host[k],
    ]),
  );
  for (const r of e.runs) {
    r.binding = {
      ...r.binding,
      sourceHash: launch.sourceHash,
      planHash: guest.planHash,
      hostHash: digest(host),
      machineId: guest.plan.host.machineId,
    };
    if (r.operation !== "interrupt") {
      const value = decodedResult(r);
      if (value.sourceHash) {
        value.sourceHash = launch.sourceHash;
        value.planHash = guest.planHash;
        value.hostHash = digest(host);
      }
      r.stdout = outputFixture(
        value,
        ![
          "boot-observation",
          "mount-loss",
          "socket-loss",
          "operator-work",
          "operator-work-verify",
        ].includes(r.operation),
      );
    }
  }
  for (const n of e.events) {
    n.launchHash = launchHash;
    n.planHash = guest.planHash;
    n.sourceHash = launch.sourceHash;
    if (n.event.receipt?.sourceHash)
      n.event.receipt.sourceHash = digest(guest.plan.source.manifest);
  }
  e.bootMeasurements.forEach((m, i) => {
    m.binding = structuredClone(e.runs[i ? 1 : 0].binding);
  });
  const events = e.runs.map((r, sequence) => ({
    type: "stage",
    id: r.operation,
    sequence,
    launchHash,
    planHash: guest.planHash,
    result:
      r.operation === "interrupt" ? { interrupted: true } : decodedResult(r),
  }));
  events.push({
    type: "stage",
    id: "unrelated-state",
    sequence: events.length,
    launchHash,
    planHash: guest.planHash,
    result: e.sentinel.after,
  });
  events.push({
    type: "result",
    sequence: events.length,
    launchHash,
    planHash: guest.planHash,
    status: "executed-awaiting-review",
    nativeEvents: e.events,
    invocations: e.runs,
    bootId,
    sentinel: e.sentinel,
    bootMeasurements: e.bootMeasurements,
  });
  return { launch, guest, events };
}
test("review preserves actual receipts and repository provenance without promoting a production recipe", () => {
  const f = traceFixture();
  const review = reviewRecipe(f.launch, f.guest, f.events);
  assert.equal(
    review.recipe.evidence.version,
    "concord-qualification-evidence-v4",
  );
  assert.deepEqual(review.recipe.evidence.events, f.events.at(-1).nativeEvents);
  assert.deepEqual(
    review.recipe.provenance.repositories,
    f.guest.candidate.repositories,
  );
  assert.equal(f.guest.candidate.recipe.evidence, null);
});
for (const [name, change] of Object.entries({
  replay: (f) => {
    f.events[1].sequence = 0;
  },
  failure: (f) => {
    f.events.at(-1).invocations[0].exitCode = 1;
  },
  skipped: (f) => {
    f.events
      .at(-1)
      .nativeEvents.find(
        (n) => n.event.id === "physical_acceptance",
      ).event.receipt.tests.skipped = 1;
  },
  unmeasured: (f) => {
    f.events.at(-1).nativeEvents = f.events
      .at(-1)
      .nativeEvents.filter((n) => n.event.step !== "build:api");
  },
  retainedUnmeasured: (f) => {
    const final = f.events.at(-1),
      id = final.invocations.find((r) => r.operation === "retained").id;
    final.nativeEvents = final.nativeEvents.filter(
      (n) => !(n.event.step === "application-data" && n.invocationId === id),
    );
  },
  overbudget: (f) => {
    const m = f.events
      .at(-1)
      .nativeEvents.find((n) => n.event.step === "build:api").event.measurement;
    m.baselineAvailable = 1000;
    m.peakBytes = 901;
  },
  wronghost: (f) => {
    f.events.at(-1).nativeEvents[0].bootId = "other";
  },
  failedcommand: (f) => {
    f.events
      .at(-1)
      .nativeEvents.find(
        (n) => n.event.kind === "invocation",
      ).event.observation.exitCode = 7;
  },
  provenance: (f) => {
    f.guest.candidate.repositories = [];
  },
  missingBoot: (f) => {
    delete f.events.at(-1).bootMeasurements;
  },
  concealedBootPeak: (f) => {
    const m = f.events.at(-1).bootMeasurements[1].measurement;
    m.minimumAvailable = 0;
    m.peakBytes = 100;
  },
}))
  test(`review refuses ${name}`, () => {
    const f = traceFixture();
    change(f);
    assert.throws(() => reviewRecipe(f.launch, f.guest, f.events));
  });
