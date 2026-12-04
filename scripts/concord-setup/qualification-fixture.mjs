import { bytesDigest, digest, operationIds } from "./plan.mjs";
import {
  executionPhases,
  applicationIntervals,
  qualificationInputHash,
} from "./qualification.mjs";
export function artifactStorageFixture() {
  const filesystemId = "058c3fb3-73bb-4306-8ca1-7ac43a3077a1";
  const acl = [
    "user::rwx",
    "user:999:rwx",
    "group::---",
    "mask::rwx",
    "other::---",
    "default:user::rwx",
    "default:user:1000:rwx",
    "default:user:999:rwx",
    "default:group::---",
    "default:mask::rwx",
    "default:other::---",
  ];
  return {
    applicationFilesystemId: filesystemId,
    artifactDirectory: { filesystemId, owner: 1000, acl },
  };
}
export function outputFixture(value, framed = true) {
  const body = Buffer.from(JSON.stringify(value)),
    header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  const bytes = framed ? Buffer.concat([header, body]) : body;
  return {
    base64: bytes.toString("base64"),
    bytes: bytes.length,
    sha256: bytesDigest(bytes),
    limitBytes: 1048576,
    truncated: false,
  };
}
export function evidenceFixture(q) {
  // Synthetic captured records, never a production recipe or execution result.
  if (!q.packages.length)
    q.packages = [
      {
        name: "podman",
        nevra: "podman-5.8.4-1.x86_64",
        sha256: "d".repeat(64),
        repository: "fixture",
        signer: "abcd",
      },
    ];
  q.writeBudgets["application-data"] ??= { role: "application", bytes: 2 };
  const stamp = Object.fromEntries(
    ["dev", "ino", "mode", "uid", "gid", "nlink", "mtimeNs", "ctimeNs"].map(
      (k) => [k, "1"],
    ),
  );
  q.provenance = {
    rpmdbHash: digest(q.packages.map((p) => `${p.name}\t${p.nevra}`).sort()),
    repositories: [...new Set(q.packages.map((p) => p.repository))].map(
      (id) => ({
        id,
        repomd: { sha256: "1".repeat(64), bytes: 10, stamp },
        primary: { sha256: "2".repeat(64), bytes: 20, stamp },
        payloads: q.packages
          .filter((p) => p.repository === id)
          .map((p) => {
            const text = `Header RSA Signature, key ID ${p.signer}: OK\n`;
            return {
              ...p,
              payloadBytes: 100,
              signature: {
                text,
                sha256: bytesDigest(text),
                argv: [
                  "/usr/bin/rpm",
                  "--checksig",
                  "--verbose",
                  "/proc/self/fd/3",
                ],
                exitCode: 0,
              },
            };
          }),
      }),
    ),
  };
  const e = {
    version: "concord-qualification-evidence-v4",
    sourceHash: q.sourceHash,
    inputHash: qualificationInputHash(q),
    profile: `fedora-${q.release}-${q.architecture}-preinstalled`,
    runId: "a".repeat(64),
    planHash: "b".repeat(64),
    hostHash: "c".repeat(64),
    manifestHash: "f".repeat(64),
    host: {
      machineId: "fixture-machine",
      bootId: "fixture-boot",
      kernel: "fixture-kernel",
      cpus: 2,
      memoryBytes: 8192,
    },
    runs: [],
    events: [],
    measurements: {},
    sentinel: {},
  };
  e.hostHash = digest(e.host);
  const work = {
    workspaceId: "fixture-workspace",
    identity: { workspace: { id: "fixture-workspace", role: "admin" } },
  };
  work.dataHash = digest(work.identity);
  const stopped = {
    Id: "e".repeat(64),
    Image: "image",
    configurationHash: "d".repeat(64),
    State: { Running: false, Pid: 0 },
  };
  e.runs = executionPhases.map((operation, i) => {
    const result =
      operation === "boot-observation"
        ? {
            kind: "boot",
            verified: true,
            states: ["active"],
            mounts: ["fixture mountinfo"],
            containers: [{ ...stopped, State: { Running: true, Pid: 3 } }],
          }
        : operation === "boot"
          ? { ok: true, installed: true, ready: true }
          : operation.includes("operator-work")
            ? work
            : operation === "mount-loss" || operation === "socket-loss"
              ? {
                  kind: operation,
                  verified: true,
                  states: ["inactive"],
                  before: [{ ...stopped, State: { Running: true, Pid: 3 } }],
                  containers: [stopped],
                }
              : {
                  ok: true,
                  installed: true,
                  physical_acceptance_passed: true,
                  sourceHash: e.sourceHash,
                  planHash: e.planHash,
                  hostHash: e.hostHash,
                };
    const interrupted = operation === "interrupt";
    return {
      id: `invocation-${i}`,
      operation,
      binding: {
        sourceHash: e.sourceHash,
        planHash: e.planHash,
        inputHash: e.inputHash,
        hostHash: e.hostHash,
        machineId: e.host.machineId,
        bootId: i ? "second-boot" : e.host.bootId,
      },
      startedNs: String((i + 1) * 1000),
      endedNs: String((i + 1) * 1000 + 900),
      argv: ["/fixture/helper", operation],
      exitCode: interrupted ? 3 : 0,
      reason: interrupted ? "intentional_interruption" : null,
      stdout: interrupted
        ? {
            base64: "",
            bytes: 0,
            sha256: bytesDigest(""),
            limitBytes: 1048576,
            truncated: false,
          }
        : outputFixture(
            result,
            ![
              "boot-observation",
              "mount-loss",
              "socket-loss",
              "operator-work",
              "operator-work-verify",
            ].includes(operation),
          ),
      stderr: {
        base64: "",
        bytes: 0,
        sha256: bytesDigest(""),
        limitBytes: 1048576,
        truncated: false,
      },
    };
  });
  const event = (phase, value) => {
    const run = e.runs.find((r) => r.operation === phase);
    return {
      version: "concord-qualification-event-v1",
      launchHash: e.runId,
      planHash: e.planHash,
      sourceHash: e.sourceHash,
      bootId: run.binding.bootId,
      invocationId: run.id,
      atNs: String(BigInt(run.startedNs) + 850n),
      event: value,
    };
  };
  const physical = {
    version: "concord-retained-acceptance-result-v2",
    sourceHash: e.manifestHash,
    level: "physical",
    status: "passed",
    tests: { total: 15, passed: 15, failed: 0, skipped: 0 },
    restored: true,
    execution: { exitCode: 0, signal: null },
  };
  const browser = {
    version: "concord-retained-acceptance-result-v2",
    sourceHash: e.manifestHash,
    level: "browser",
    status: "passed",
    tests: { total: 4, passed: 4, failed: 0, skipped: 0 },
    normalVerified: true,
    reclaimed: true,
    records: ["desktop", "narrow"].map((name) => ({
      case: name,
      execution: { code: 0, signal: null },
    })),
  };
  const receipt = (id, phase) => {
    const value = structuredClone(
      id === "physical_acceptance"
        ? physical
        : id === "browser_acceptance"
          ? browser
          : id === "packages"
            ? {
                noop: true,
                installed: q.packages.map((p) => `${p.name}\t${p.nevra}`),
              }
            : {},
    );
    if (value.level)
      value.fixtureId =
        phase === "apply"
          ? "11111111-1111-4111-8111-111111111111"
          : "22222222-2222-4222-8222-222222222222";
    return value;
  };
  e.events = operationIds.map((id) =>
    event("apply", {
      kind: "stage",
      id,
      mode: "apply",
      status: "passed",
      receipt: receipt(id, "apply"),
    }),
  );
  e.events.push(
    ...["physical_acceptance", "onboarding", "browser_acceptance"].map((id) =>
      event("retained", {
        kind: "stage",
        id,
        mode: "acceptance",
        status: "passed",
        receipt: receipt(id, "retained"),
      }),
    ),
  );
  e.events.push(
    event("interrupt", {
      kind: "interruption",
      observation: { phase: "physical" },
    }),
  );
  e.events.push(
    event("apply", {
      kind: "invocation",
      stage: "images",
      observation: {
        argv: ["/usr/bin/podman", "build"],
        exitCode: 0,
        signal: null,
        stdout: {
          bytes: 0,
          sha256: bytesDigest(""),
          limitBytes: 8388608,
          truncated: false,
        },
        stderr: {
          bytes: 0,
          sha256: bytesDigest(""),
          limitBytes: 8388608,
          truncated: false,
        },
      },
    }),
  );
  for (const [step, b] of Object.entries(q.writeBudgets)) {
    const intervals = (
      step === "application-data" ? applicationIntervals : ["apply"]
    ).map((phase) => {
      const run = e.runs.find((r) => r.operation === phase);
      const m = {
        role: b.role,
        filesystem: "fixture-fs",
        baselineAvailable: 100,
        minimumAvailable: 99,
        peakBytes: 1,
        samples: 2,
        intervalMs: 50,
        method: "sampled-filesystem-available",
        startedNs: String(BigInt(run.startedNs) + 100n),
        endedNs: String(BigInt(run.startedNs) + 800n),
        invocationId: run.id,
      };
      e.events.push(
        event(phase, { kind: "measurement", step, measurement: m }),
      );
      return m;
    });
    e.measurements[step] = {
      scope: step,
      role: b.role,
      filesystem: "fixture-fs",
      peakBytes: 1,
      marginBytes: 1,
      intervals,
    };
  }
  const sentinel = {
    containerId: "1".repeat(64),
    configurationHash: "2".repeat(64),
    dataHash: "3".repeat(64),
  };
  e.sentinel = { before: sentinel, after: { ...sentinel } };
  // Independent collector fixtures only. The live driver cannot emit these
  // until its boot sampler/start barriers have been implemented and observed.
  e.bootMeasurements = [0, 1].map((i) => ({
    version: "concord-independent-boot-measurement-v1",
    source: "systemd-before-application-writers",
    binding: structuredClone((i ? e.runs[1] : e.runs[0]).binding),
    process: { pid: 123, startTime: "1", executableDigest: "1".repeat(64) },
    startedNs: "1",
    endedNs: i ? "5000" : "2000",
    firstWriterStartNs: "100",
    writerIds: ["a".repeat(64)],
    measurement: {
      role: "application",
      filesystem: "fixture-fs",
      baselineAvailable: 100,
      minimumAvailable: 99,
      peakBytes: 1,
      samples: 3,
      intervalMs: 50,
    },
    stopReceipt: i
      ? null
      : { ok: true, stopped: ["a".repeat(64)], atNs: "1950" },
  }));
  return e;
}
