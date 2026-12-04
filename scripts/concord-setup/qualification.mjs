import { imageRoles } from "./images.mjs";
import { bytesDigest, digest, operationIds } from "./plan.mjs";

export const qualificationStages = Object.freeze([
  "packages",
  "storage",
  "selinux",
  "oci",
  "boot",
  "physical",
  "browser-desktop",
  "browser-narrow",
  "retained",
  "unrelated-state",
]);
export const executionPhases = Object.freeze([
  "apply",
  "boot-observation",
  "boot",
  "post-boot-resume",
  "mount-loss",
  "mount-loss-resume",
  "socket-loss",
  "socket-loss-resume",
  "operator-work",
  "interrupt",
  "retained",
  "operator-work-verify",
]);
export const applicationIntervals = Object.freeze([
  "apply",
  "post-boot-resume",
  "operator-work",
  "interrupt",
  "retained",
]);
const fail = () => {
  throw Error("qualification_evidence_invalid");
};
const requireFact = (ok) => {
  if (!ok) fail();
};
const keys = (v, names) =>
  requireFact(
    v &&
      Object.getPrototypeOf(v) === Object.prototype &&
      Object.keys(v).sort().join("\0") === [...names].sort().join("\0"),
  );
const hash = (v) =>
  requireFact(typeof v === "string" && /^[a-f0-9]{64}$/.test(v));
const text = (v) =>
  requireFact(
    typeof v === "string" &&
      v.length > 0 &&
      Buffer.byteLength(v) <= 4096 &&
      !v.includes("\0"),
  );
const integer = (v) => requireFact(Number.isSafeInteger(v) && v >= 0);
const time = (v) => {
  requireFact(typeof v === "string" && /^(0|[1-9][0-9]{0,24})$/.test(v));
  return BigInt(v);
};
export const qualificationInputHash = (q) =>
  digest(
    Object.fromEntries(Object.entries(q).filter(([k]) => k !== "evidence")),
  );
export function capturedBytes(stream) {
  keys(stream, ["base64", "bytes", "sha256", "limitBytes", "truncated"]);
  integer(stream.bytes);
  integer(stream.limitBytes);
  requireFact(typeof stream.base64 === "string");
  const bytes = Buffer.from(stream.base64, "base64");
  requireFact(
    bytes.toString("base64") === stream.base64 &&
      bytes.length === stream.bytes &&
      stream.limitBytes > 0 &&
      stream.limitBytes <= 16777216 &&
      bytes.length <= stream.limitBytes &&
      stream.truncated === false &&
      bytesDigest(bytes) === stream.sha256,
  );
  return bytes;
}
export function decodedResult(run) {
  const bytes = capturedBytes(run.stdout);
  if (
    [
      "boot-observation",
      "mount-loss",
      "socket-loss",
      "operator-work",
      "operator-work-verify",
    ].includes(run.operation)
  )
    return JSON.parse(bytes.toString("utf8"));
  requireFact(bytes.length >= 4 && bytes.readUInt32BE(0) === bytes.length - 4);
  return JSON.parse(bytes.subarray(4).toString("utf8"));
}
export function validateNativeObservation(value) {
  keys(value, ["argv", "exitCode", "signal", "stdout", "stderr"]);
  requireFact(
    value.exitCode === 0 &&
      value.signal === null &&
      Array.isArray(value.argv) &&
      value.argv.length > 0 &&
      value.argv.length <= 128 &&
      value.argv[0].startsWith("/"),
  );
  value.argv.forEach(text);
  for (const stream of [value.stdout, value.stderr]) {
    keys(stream, ["bytes", "sha256", "limitBytes", "truncated"]);
    integer(stream.bytes);
    integer(stream.limitBytes);
    hash(stream.sha256);
    requireFact(
      stream.limitBytes > 0 &&
        stream.limitBytes <= 8388608 &&
        stream.bytes <= stream.limitBytes &&
        stream.truncated === false,
    );
  }
  return value;
}
function provenance(q) {
  const p = q.provenance;
  keys(p, ["rpmdbHash", "repositories"]);
  hash(p.rpmdbHash);
  requireFact(
    Array.isArray(p.repositories) &&
      p.repositories.length > 0 &&
      p.repositories.length <= 64,
  );
  const ids = new Set(),
    payloads = [];
  for (const r of p.repositories) {
    keys(r, ["id", "repomd", "primary", "payloads"]);
    text(r.id);
    requireFact(!ids.has(r.id));
    ids.add(r.id);
    for (const m of [r.repomd, r.primary]) {
      keys(m, ["sha256", "bytes", "stamp"]);
      hash(m.sha256);
      integer(m.bytes);
      requireFact(m.bytes > 0);
      keys(m.stamp, [
        "dev",
        "ino",
        "mode",
        "uid",
        "gid",
        "nlink",
        "mtimeNs",
        "ctimeNs",
      ]);
      Object.values(m.stamp).forEach(time);
    }
    requireFact(Array.isArray(r.payloads) && r.payloads.length > 0);
    for (const x of r.payloads) {
      keys(x, [
        "name",
        "nevra",
        "sha256",
        "repository",
        "signer",
        "payloadBytes",
        "signature",
      ]);
      keys(x.signature, ["text", "sha256", "argv", "exitCode"]);
      text(x.signature.text);
      hash(x.signature.sha256);
      integer(x.payloadBytes);
      requireFact(
        x.signature.exitCode === 0 &&
          digest(x.signature.argv) ===
            digest([
              "/usr/bin/rpm",
              "--checksig",
              "--verbose",
              "/proc/self/fd/3",
            ]) &&
          x.payloadBytes > 0 &&
          x.repository === r.id &&
          bytesDigest(x.signature.text) === x.signature.sha256 &&
          !/NOT OK|NOKEY|NOTTRUSTED/.test(x.signature.text),
      );
      text(x.signer);
      requireFact(
        x.signer
          .split(",")
          .every(
            (s) =>
              /^[a-f0-9]+$/.test(s) &&
              x.signature.text.includes(`Signature, key ID ${s}: OK`),
          ),
      );
      payloads.push(x);
    }
  }
  for (const p of q.packages)
    requireFact(
      payloads.filter((x) =>
        ["name", "nevra", "sha256", "repository", "signer"].every(
          (k) => x[k] === p[k],
        ),
      ).length === 1,
    );
}
function acceptance(r, level, e) {
  requireFact(
    r?.version === "concord-retained-acceptance-result-v2" &&
      r.status === "passed" &&
      r.level === level &&
      r.sourceHash === e.manifestHash,
  );
  requireFact(
    typeof r.fixtureId === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        r.fixtureId,
      ),
  );
  const t = r.tests;
  keys(t, ["total", "passed", "failed", "skipped"]);
  Object.values(t).forEach(integer);
  requireFact(
    t.total > 0 && t.total === t.passed && t.failed === 0 && t.skipped === 0,
  );
  if (level === "physical")
    requireFact(
      r.restored === true &&
        r.execution?.exitCode === 0 &&
        r.execution.signal === null,
    );
  else
    requireFact(
      r.reclaimed === true &&
        r.normalVerified === true &&
        Array.isArray(r.records) &&
        r.records.length === 2 &&
        ["desktop", "narrow"].every(
          (k) =>
            r.records.filter(
              (x) =>
                x.case === k &&
                x.execution?.code === 0 &&
                x.execution.signal === null,
            ).length === 1,
        ),
    );
}
function loss(result) {
  requireFact(
    result.verified === true &&
      Array.isArray(result.states) &&
      result.states.length > 0 &&
      result.states.every((v) => v === "inactive") &&
      Array.isArray(result.before) &&
      result.before.length > 0 &&
      Array.isArray(result.containers) &&
      result.before.length === result.containers.length,
  );
  for (const b of result.before)
    requireFact(
      result.containers.filter(
        (c) =>
          c.Id === b.Id &&
          c.Image === b.Image &&
          c.configurationHash === b.configurationHash &&
          c.State?.Running === false &&
          c.State.Pid === 0,
      ).length === 1,
    );
}
function bootMeasurements(e, q, byPhase) {
  requireFact(
    Array.isArray(e.bootMeasurements) && e.bootMeasurements.length === 2,
  );
  return e.bootMeasurements.map((row, i) => {
    keys(row, [
      "version",
      "source",
      "binding",
      "process",
      "startedNs",
      "endedNs",
      "firstWriterStartNs",
      "writerIds",
      "measurement",
      "stopReceipt",
    ]);
    requireFact(
      row.version === "concord-independent-boot-measurement-v1" &&
        row.source === "systemd-before-application-writers",
    );
    keys(row.binding, [
      "sourceHash",
      "planHash",
      "inputHash",
      "hostHash",
      "machineId",
      "bootId",
    ]);
    requireFact(
      digest(row.binding) ===
        digest(
          (i === 0 ? byPhase.get("apply") : byPhase.get("boot-observation"))
            .binding,
        ),
    );
    keys(row.process, ["pid", "startTime", "executableDigest"]);
    integer(row.process.pid);
    requireFact(row.process.pid > 0);
    time(row.process.startTime);
    hash(row.process.executableDigest);
    requireFact(
      time(row.startedNs) <= time(row.firstWriterStartNs) &&
        time(row.firstWriterStartNs) < time(row.endedNs),
    );
    requireFact(
      Array.isArray(row.writerIds) &&
        row.writerIds.length > 0 &&
        new Set(row.writerIds).size === row.writerIds.length,
    );
    row.writerIds.forEach(hash);
    const m = row.measurement;
    keys(m, [
      "role",
      "filesystem",
      "baselineAvailable",
      "minimumAvailable",
      "peakBytes",
      "samples",
      "intervalMs",
    ]);
    for (const k of [
      "baselineAvailable",
      "minimumAvailable",
      "peakBytes",
      "samples",
      "intervalMs",
    ])
      integer(m[k]);
    requireFact(
      m.role === "application" &&
        m.filesystem === e.measurements["application-data"]?.filesystem &&
        m.samples > 1 &&
        m.intervalMs === 50 &&
        m.minimumAvailable <= m.baselineAvailable &&
        m.peakBytes === m.baselineAvailable - m.minimumAvailable,
    );
    requireFact(
      m.peakBytes + e.measurements["application-data"].marginBytes <=
        q.writeBudgets["application-data"].bytes,
    );
    if (i === 0) {
      keys(row.stopReceipt, ["ok", "stopped", "atNs"]);
      requireFact(
        row.stopReceipt.ok === true &&
          digest(row.stopReceipt.stopped) === digest(row.writerIds) &&
          time(row.stopReceipt.atNs) >= time(row.firstWriterStartNs) &&
          time(row.stopReceipt.atNs) >= time(byPhase.get("apply").endedNs) &&
          time(row.stopReceipt.atNs) <= time(row.endedNs) &&
          time(row.endedNs) >= time(byPhase.get("apply").endedNs),
      );
    } else {
      requireFact(
        row.stopReceipt === null &&
          time(row.startedNs) < time(byPhase.get("boot-observation").startedNs),
      );
      const intervals = e.measurements["application-data"].intervals.filter(
        (x) => x.invocationId === byPhase.get("post-boot-resume").id,
      );
      requireFact(
        intervals.length > 0 &&
          intervals.every((x) => time(row.endedNs) >= time(x.startedNs)),
      );
    }
    return m;
  });
}
export function validateQualificationEvidence(q) {
  try {
    return validate(q);
  } catch {
    fail();
  }
}
function validate(q) {
  keys(q, [
    "version",
    "release",
    "architecture",
    "podman",
    "crun",
    "sourceHash",
    "buildBytes",
    "applicationBytes",
    "packages",
    "images",
    "selinuxPolicyDigest",
    "writeBudgets",
    "provenance",
    "evidence",
  ]);
  requireFact(
    q.version === "concord-fedora-qualification-v1" &&
      q.podman === "5.8.4" &&
      q.crun === "1.28",
  );
  text(q.release);
  text(q.architecture);
  hash(q.sourceHash);
  hash(q.selinuxPolicyDigest);
  requireFact(Array.isArray(q.packages) && q.packages.length > 0);
  for (const p of q.packages) {
    keys(p, ["name", "nevra", "sha256", "repository", "signer"]);
    for (const k of ["name", "nevra", "repository", "signer"]) text(p[k]);
    hash(p.sha256);
  }
  keys(q.images, imageRoles);
  requireFact(
    Object.values(q.images).every(
      (x) => typeof x === "string" && /^\S+@sha256:[a-f0-9]{64}$/.test(x),
    ),
  );
  for (const b of Object.values(q.writeBudgets)) {
    keys(b, ["role", "bytes"]);
    integer(b.bytes);
    requireFact(b.bytes > 0 && ["build", "application"].includes(b.role));
  }
  provenance(q);
  const e = q.evidence;
  keys(e, [
    "version",
    "sourceHash",
    "inputHash",
    "profile",
    "runId",
    "host",
    "planHash",
    "hostHash",
    "manifestHash",
    "runs",
    "events",
    "measurements",
    "sentinel",
    "bootMeasurements",
  ]);
  requireFact(
    e.version === "concord-qualification-evidence-v4" &&
      e.sourceHash === q.sourceHash &&
      e.inputHash === qualificationInputHash(q) &&
      e.profile === `fedora-${q.release}-${q.architecture}-preinstalled`,
  );
  for (const k of [
    "sourceHash",
    "inputHash",
    "runId",
    "planHash",
    "hostHash",
    "manifestHash",
  ])
    hash(e[k]);
  keys(e.host, ["machineId", "bootId", "kernel", "cpus", "memoryBytes"]);
  for (const k of ["machineId", "bootId", "kernel"]) text(e.host[k]);
  integer(e.host.cpus);
  integer(e.host.memoryBytes);
  requireFact(e.host.cpus >= 2 && e.host.memoryBytes > 0);
  requireFact(e.hostHash === digest(e.host));
  requireFact(
    Array.isArray(e.runs) && e.runs.length === executionPhases.length,
  );
  const byId = new Map(),
    byPhase = new Map();
  let boot;
  e.runs.forEach((r, i) => {
    keys(r, [
      "id",
      "operation",
      "binding",
      "startedNs",
      "endedNs",
      "argv",
      "exitCode",
      "reason",
      "stdout",
      "stderr",
    ]);
    text(r.id);
    requireFact(!byId.has(r.id) && r.operation === executionPhases[i]);
    keys(r.binding, [
      "sourceHash",
      "planHash",
      "inputHash",
      "hostHash",
      "machineId",
      "bootId",
    ]);
    requireFact(
      r.binding.sourceHash === e.sourceHash &&
        r.binding.planHash === e.planHash &&
        r.binding.inputHash === e.inputHash &&
        r.binding.hostHash === e.hostHash &&
        r.binding.machineId === e.host.machineId,
    );
    text(r.binding.bootId);
    requireFact(time(r.startedNs) < time(r.endedNs));
    if (i === 0) requireFact(r.binding.bootId === e.host.bootId);
    else if (i === 1) {
      boot = r.binding.bootId;
      requireFact(boot !== e.host.bootId);
    } else
      requireFact(
        r.binding.bootId === boot &&
          time(e.runs[i - 1].endedNs) <= time(r.startedNs),
      );
    requireFact(
      Array.isArray(r.argv) &&
        r.argv.length > 0 &&
        r.argv.length <= 128 &&
        r.argv[0].startsWith("/"),
    );
    r.argv.forEach(text);
    capturedBytes(r.stdout);
    capturedBytes(r.stderr);
    if (r.operation === "interrupt")
      requireFact(
        r.exitCode === 3 &&
          r.reason === "intentional_interruption" &&
          r.stdout.bytes === 0,
      );
    else {
      requireFact(r.exitCode === 0 && r.reason === null);
      const result = decodedResult(r);
      for (const [k, v] of [
        ["sourceHash", e.sourceHash],
        ["planHash", e.planHash],
        ["hostHash", e.hostHash],
      ])
        if (Object.hasOwn(result, k)) requireFact(result[k] === v);
      if (
        [
          "apply",
          "post-boot-resume",
          "mount-loss-resume",
          "socket-loss-resume",
          "retained",
        ].includes(r.operation)
      )
        requireFact(
          result.ok === true &&
            result.installed === true &&
            result.physical_acceptance_passed === true &&
            (!Object.hasOwn(result, "ready") || result.ready === true),
        );
      if (r.operation === "boot")
        requireFact(
          result.ok === true &&
            result.installed === true &&
            result.ready === true,
        );
      if (r.operation === "boot-observation")
        requireFact(
          result.kind === "boot" &&
            result.verified === true &&
            Array.isArray(result.states) &&
            result.states.length > 0 &&
            result.states.every((s) => s === "active") &&
            Array.isArray(result.mounts) &&
            result.mounts.length > 0 &&
            Array.isArray(result.containers) &&
            result.containers.length > 0 &&
            result.containers.every(
              (c) =>
                c.State?.Running === true &&
                Number.isSafeInteger(c.State.Pid) &&
                c.State.Pid > 0,
            ),
        );
      if (["mount-loss", "socket-loss"].includes(r.operation)) {
        requireFact(result.kind === r.operation);
        loss(result);
      }
      if (r.operation === "operator-work") {
        text(result.workspaceId);
        hash(result.dataHash);
        requireFact(
          result.dataHash === digest(result.identity) &&
            result.identity.workspace.role === "admin",
        );
      }
    }
    byId.set(r.id, r);
    byPhase.set(r.operation, r);
  });
  requireFact(
    digest(decodedResult(byPhase.get("operator-work"))) ===
      digest(decodedResult(byPhase.get("operator-work-verify"))),
  );
  requireFact(
    Array.isArray(e.events) && e.events.length > 0 && e.events.length <= 16384,
  );
  for (const row of e.events) {
    keys(row, [
      "version",
      "launchHash",
      "planHash",
      "sourceHash",
      "bootId",
      "invocationId",
      "atNs",
      "event",
    ]);
    const r = byId.get(row.invocationId);
    requireFact(
      r &&
        row.version === "concord-qualification-event-v1" &&
        row.launchHash === e.runId &&
        row.planHash === e.planHash &&
        row.sourceHash === e.sourceHash &&
        row.bootId === r.binding.bootId &&
        time(row.atNs) >= time(r.startedNs) &&
        time(row.atNs) <= time(r.endedNs),
    );
    requireFact(
      ["stage", "measurement", "invocation", "interruption"].includes(
        row.event.kind,
      ),
    );
    if (row.event.kind === "stage") requireFact(row.event.status === "passed");
    if (row.event.kind === "invocation") {
      keys(row.event, ["kind", "stage", "observation"]);
      requireFact(["native", "images"].includes(row.event.stage));
      validateNativeObservation(row.event.observation);
    }
  }
  requireFact(
    e.events.some(
      (x) => x.event.kind === "invocation" && x.event.stage === "images",
    ),
  );
  const stages = (phase) =>
    e.events
      .filter(
        (x) =>
          x.invocationId === byPhase.get(phase).id && x.event.kind === "stage",
      )
      .map((x) => x.event);
  const initial = stages("apply"),
    retained = stages("retained");
  requireFact(
    digest(initial.map((x) => x.id)) === digest(operationIds) &&
      digest(retained.map((x) => x.id)) ===
        digest(["physical_acceptance", "onboarding", "browser_acceptance"]) &&
      initial.every((x) => x.mode === "apply") &&
      retained.every((x) => x.mode === "acceptance"),
  );
  for (const row of [...initial, ...retained])
    requireFact(
      row.receipt &&
        Object.getPrototypeOf(row.receipt) === Object.prototype &&
        row.receipt.ok !== false &&
        row.receipt.verified !== false &&
        !["failed", "blocked"].includes(row.receipt.status),
    );
  const fixtures = [];
  for (const rows of [initial, retained]) {
    const p = rows.find((x) => x.id === "physical_acceptance").receipt,
      b = rows.find((x) => x.id === "browser_acceptance").receipt;
    acceptance(p, "physical", e);
    acceptance(b, "browser", e);
    requireFact(p.fixtureId === b.fixtureId);
    fixtures.push(p.fixtureId);
  }
  requireFact(fixtures[0] !== fixtures[1]);
  const packages = initial.find((x) => x.id === "packages").receipt;
  requireFact(
    packages.noop === true &&
      digest([...packages.installed].sort()) === q.provenance.rpmdbHash,
  );
  requireFact(
    e.events.filter(
      (x) =>
        x.invocationId === byPhase.get("interrupt").id &&
        x.event.kind === "interruption" &&
        x.event.observation.phase === "physical",
    ).length === 1,
  );
  keys(e.measurements, Object.keys(q.writeBudgets));
  for (const [step, b] of Object.entries(q.writeBudgets)) {
    const m = e.measurements[step];
    keys(m, [
      "scope",
      "role",
      "filesystem",
      "peakBytes",
      "marginBytes",
      "intervals",
    ]);
    requireFact(m.scope === step && m.role === b.role);
    text(m.filesystem);
    integer(m.peakBytes);
    integer(m.marginBytes);
    requireFact(m.marginBytes > 0 && m.peakBytes + m.marginBytes <= b.bytes);
    const found = e.events.filter(
      (x) => x.event.kind === "measurement" && x.event.step === step,
    );
    requireFact(
      found.length > 0 &&
        digest(m.intervals) === digest(found.map((x) => x.event.measurement)),
    );
    for (const x of found) {
      const s = x.event.measurement,
        r = byId.get(x.invocationId);
      keys(s, [
        "role",
        "filesystem",
        "baselineAvailable",
        "minimumAvailable",
        "peakBytes",
        "samples",
        "intervalMs",
        "method",
        "startedNs",
        "endedNs",
        "invocationId",
      ]);
      for (const k of [
        "baselineAvailable",
        "minimumAvailable",
        "peakBytes",
        "samples",
        "intervalMs",
      ])
        integer(s[k]);
      requireFact(
        s.invocationId === r.id &&
          s.role === m.role &&
          s.filesystem === m.filesystem &&
          s.method === "sampled-filesystem-available" &&
          s.intervalMs === 50 &&
          s.samples > 0 &&
          s.minimumAvailable <= s.baselineAvailable &&
          s.peakBytes === s.baselineAvailable - s.minimumAvailable &&
          time(s.startedNs) >= time(r.startedNs) &&
          time(s.endedNs) <= time(r.endedNs) &&
          time(s.startedNs) < time(s.endedNs),
      );
    }
    if (step === "application-data")
      for (const phase of applicationIntervals)
        requireFact(
          found.some((x) => x.invocationId === byPhase.get(phase).id),
        );
    const expected =
      step === "application-data"
        ? Math.max(...m.intervals.map((x) => x.baselineAvailable)) -
          Math.min(...m.intervals.map((x) => x.minimumAvailable))
        : Math.max(...m.intervals.map((x) => x.peakBytes));
    requireFact(expected === m.peakBytes);
  }
  const bootSamples = bootMeasurements(e, q, byPhase),
    application = e.measurements["application-data"];
  const combined = [...application.intervals, ...bootSamples];
  requireFact(
    Math.max(...combined.map((x) => x.baselineAvailable)) -
      Math.min(...combined.map((x) => x.minimumAvailable)) +
      application.marginBytes <=
      q.writeBudgets["application-data"].bytes,
  );
  keys(e.sentinel, ["before", "after"]);
  requireFact(digest(e.sentinel.before) === digest(e.sentinel.after));
  for (const k of ["containerId", "configurationHash", "dataHash"])
    hash(e.sentinel.before[k]);
  return e;
}
