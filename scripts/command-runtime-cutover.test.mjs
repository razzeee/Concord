import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyCutover,
  verifyCutoverQuiescence,
  inspectStoppedWriter,
} from "./command-runtime-cutover.mjs";
import { cutoverDigest } from "../packages/commands/dist/runtime-cutover.js";

const id = "11111111-1111-4111-8111-111111111111";
const pg = {
  metadata: { database: "test", database_oid: "1", system_identifier: "2" },
  records: {
    executions: [
      {
        operation_id: id,
        policy_decision_id: id,
        command_digest: "c".repeat(64),
        signed_body_digest: null,
        cancellation_operation_id: null,
        state: "queued",
        hasResult: false,
        resultKind: null,
      },
    ],
    outbox: [
      {
        id,
        queue: "command-execute",
        payload: { operationId: id, policyDecisionId: id },
        dispatched_at: null,
      },
    ],
    targets: [],
    deliveries: [],
    queueInstalled: true,
    queue: [],
  },
};
const evidence = {
  verified: true,
  queueDigest: cutoverDigest([]),
  queuedAdmissions: [
    {
      executionId: id,
      authorityDigest: cutoverDigest(pg.records.executions[0]),
      outboxDigest: cutoverDigest(pg.records.outbox[0]),
      queueDigest: cutoverDigest([]),
    },
  ],
};
const signed = {
  records: { operations: [], preparation_actions: [], preparation_fences: [] },
};
const sources = { records: { targets: [], deliveries: [], reservations: [] } };
test("queued authority alone cannot establish never-dispatched eligibility", () => {
  assert.deepEqual(
    classifyCutover(pg, signed, null, sources, {
      ...evidence,
      queuedAdmissions: [],
    }).blockers,
    ["never_dispatched_unproven"],
  );
  const assessment = classifyCutover(pg, signed, null, sources, evidence);
  assert.deepEqual(assessment.blockers, []);
  assert.equal(assessment.history[0].engineKind, "rootless-podman");
  assert.ok(
    classifyCutover(pg, signed, null, sources, {
      ...evidence,
      verified: false,
    }).blockers.includes("operator_quiescence_unverified"),
  );
});

test("quiescence requires identified deployment, current stopped generations and settled transport owners", async () => {
  const writers = ["api", "worker", "runner"].map((role) => ({
    kind: "systemd",
    id: `${role}.service`,
    role,
    stoppedGeneration: "123",
  }));
  const attestation = {
    version: "command-cutover-quiescence-v2",
    deployment: {
      id: "concord",
      root: "/runner",
      legacyRuntime: null,
      database: "test",
      databaseOid: "1",
      systemIdentifier: "2",
      bootId: id,
    },
    writers,
    transports: {
      epoch: id,
      settledAt: "2026-09-08T00:00:00Z",
      pending: [],
      ownerIds: writers.map((w) => w.id),
    },
    legacyEngine: {
      kind: "rootless-docker",
      inspectionId: id,
      inspectedAt: "2026-09-08T00:00:00Z",
      containers: [],
      retainedMounts: [],
    },
  };
  let running = false;
  const dependencies = {
    bootId: async () => id,
    inspectWriter: async (w) => ({
      id: w.id,
      stopped: !running,
      generation: "123",
    }),
  };
  await assert.rejects(
    verifyCutoverQuiescence(
      "/runner",
      undefined,
      pg,
      { version: "command-cutover-quiescence-v1", oldTransportsSettled: true },
      dependencies,
    ),
  );
  assert.equal(
    (
      await verifyCutoverQuiescence(
        "/runner",
        undefined,
        pg,
        attestation,
        dependencies,
      )
    ).verified,
    true,
  );
  running = true;
  await assert.rejects(
    verifyCutoverQuiescence(
      "/runner",
      undefined,
      pg,
      attestation,
      dependencies,
    ),
  );
  running = false;
  await assert.rejects(
    verifyCutoverQuiescence(
      "/runner",
      undefined,
      pg,
      {
        ...attestation,
        transports: { ...attestation.transports, ownerIds: [] },
      },
      dependencies,
    ),
  );
  const changed = {
    ...pg,
    records: {
      ...pg.records,
      queue: [
        {
          id,
          name: "command-execute",
          data: { operationId: id, policyDecisionId: id },
          state: "active",
        },
      ],
    },
  };
  assert.ok(
    classifyCutover(changed, signed, null, sources, evidence).blockers.includes(
      "queue_delivery_unresolved",
    ),
  );
});
test("union of signed fences and runtime uncertainty blocks reinterpretation through fresh Podman state", () => {
  const fenced = {
    records: {
      ...signed.records,
      preparation_fences: [
        {
          execution_id: id,
          body: JSON.stringify({
            policyDecisionId: id,
            commandDigest: "c".repeat(64),
            executionBodyDigest: "d".repeat(64),
          }),
        },
      ],
    },
  };
  const assessment = classifyCutover(pg, fenced, null, sources, evidence);
  assert.equal(assessment.history[0].engineKind, "rootless-docker");
  assert.ok(assessment.blockers.includes("legacy_runtime_evidence_missing"));
  const runtime = {
    records: {
      executions: [
        { id, decision: id, digest: "c".repeat(64), phase: "creating" },
      ],
      slots: [],
      released: [],
    },
  };
  assert.ok(
    classifyCutover(pg, fenced, runtime, sources, evidence).blockers.includes(
      "legacy_runtime_unresolved",
    ),
  );
});

test("outbox-only execution and action identities cannot disappear from cutover assessment", () => {
  for (const queue of [
    "command-execute",
    "command-cancel",
    "command-source-reconcile",
    "analysis-command-resume",
  ]) {
    const orphan = {
      records: {
        ...pg.records,
        executions: [],
        outbox: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            queue,
            payload: { operationId: id, policyDecisionId: id },
            dispatched_at: "2026-09-08",
          },
        ],
      },
    };
    assert.ok(
      classifyCutover(
        orphan,
        signed,
        null,
        sources,
        evidence,
      ).blockers.includes("outbox_authority_missing"),
    );
  }
});

test("writer reader checks actual unit/container identity, stopped state, restart policy and remaining cgroup", async () => {
  const writer = {
    kind: "docker",
    id: "a".repeat(64),
    imageId: `sha256:${"b".repeat(64)}`,
    context: "app",
    project: "concord",
    service: "worker",
    role: "worker",
  };
  const container = {
    Id: writer.id,
    Image: writer.imageId,
    Config: {
      Labels: {
        "com.docker.compose.project": "concord",
        "com.docker.compose.service": "worker",
      },
    },
    State: {
      Running: false,
      Paused: false,
      Restarting: false,
      Pid: 0,
      FinishedAt: "2026-09-08T00:00:00Z",
    },
    HostConfig: { RestartPolicy: { Name: "no" } },
  };
  const run = (_command, args) => {
    assert.deepEqual(args.slice(0, 4), [
      "--context",
      "app",
      "container",
      "inspect",
    ]);
    return JSON.stringify([container]);
  };
  assert.equal((await inspectStoppedWriter(writer, { run })).stopped, true);
  container.State.Running = true;
  await assert.rejects(inspectStoppedWriter(writer, { run }));
  container.State.Running = false;
  container.HostConfig.RestartPolicy.Name = "always";
  await assert.rejects(inspectStoppedWriter(writer, { run }));
  const properties = {
    LoadState: "loaded",
    ActiveState: "inactive",
    MainPID: "0",
    KillMode: "control-group",
    UnitFileState: "disabled",
    TriggeredBy: "",
    Job: "",
    FragmentPath: "/etc/systemd/system/concord-worker.service",
    ExecStart: "fixed command",
    WorkingDirectory: "/srv/concord",
    ControlGroup: "/system.slice/concord-worker.service",
    InactiveEnterTimestampMonotonic: "123",
  };
  const unit = {
    kind: "systemd",
    id: "concord-worker.service",
    fragmentPath: properties.FragmentPath,
    execStartDigest: cutoverDigest(properties.ExecStart),
    workingDirectory: properties.WorkingDirectory,
  };
  let populated = 0;
  const dependencies = {
    run: (_command, args) => {
      assert.equal(args[0], "show");
      return properties[args[2].slice("--property=".length)];
    },
    readFile: async () => `populated ${populated}\n`,
  };
  assert.equal(
    (await inspectStoppedWriter(unit, dependencies)).generation,
    "123",
  );
  populated = 1;
  await assert.rejects(inspectStoppedWriter(unit, dependencies));
  populated = 0;
  properties.ExecStart = "different deployment";
  await assert.rejects(inspectStoppedWriter(unit, dependencies));
});

test("fresh evidence requires actual never-started writers, installed empty queue and matching installation receipt", async () => {
  const writers = ["api", "worker", "runner", "web", "command-transport"].map(
    (service, index) => ({
      kind: "docker",
      id: String(index + 1).repeat(64),
      imageId: `sha256:${"a".repeat(64)}`,
      context: "app",
      project: "concord-pilot",
      service,
      role: ["web", "command-transport"].includes(service) ? "proxy" : service,
      stoppedGeneration: "0001-01-01T00:00:00Z",
    }),
  );
  const installation = {
    version: "concord-fresh-installation-v1",
    id,
    planHash: "a".repeat(64),
    sourceHash: "b".repeat(64),
    database: { database: "test", databaseOid: "1", systemIdentifier: "2" },
    bootId: id,
    writers: writers.map((w) => w.id),
    volumes: ["postgres-data", "forgejo-data"].map((name) => ({
      name,
      receipt: "c".repeat(64),
    })),
    stores: {
      signed: "d".repeat(64),
      source: "e".repeat(64),
      queue: "f".repeat(64),
    },
  };
  const fresh = {
    version: "command-fresh-quiescence-v1",
    deployment: {
      id: "concord-pilot",
      root: "/runner",
      legacyRuntime: null,
      database: "test",
      databaseOid: "1",
      systemIdentifier: "2",
      bootId: id,
    },
    writers,
    transports: {
      epoch: id,
      settledAt: "2026-09-08T00:00:00Z",
      pending: [],
      ownerIds: writers.map((w) => w.id),
    },
    installation,
  };
  const empty = {
    ...pg,
    records: {
      ...pg.records,
      requests: [],
      decisions: [],
      executions: [],
      outbox: [],
      nonExecutableCommands: [],
    },
  };
  let started = false;
  const deps = {
    bootId: async () => id,
    projectWriters: async () => writers.map((w) => w.id).sort(),
    inspectWriter: async (w) => ({
      id: w.id,
      stopped: true,
      generation: w.stoppedGeneration,
      neverStarted: !started,
    }),
    installation: async () => installation,
  };
  assert.equal(
    (await verifyCutoverQuiescence("/runner", undefined, empty, fresh, deps))
      .fresh,
    true,
  );
  started = true;
  await assert.rejects(
    verifyCutoverQuiescence("/runner", undefined, empty, fresh, deps),
  );
  started = false;
  await assert.rejects(
    verifyCutoverQuiescence("/runner", undefined, pg, fresh, deps),
  );
  await assert.rejects(
    verifyCutoverQuiescence(
      "/runner",
      undefined,
      { ...empty, records: { ...empty.records, queueInstalled: false } },
      fresh,
      deps,
    ),
  );
  await assert.rejects(
    verifyCutoverQuiescence(
      "/runner",
      undefined,
      empty,
      { ...fresh, legacyEngine: {} },
      deps,
    ),
  );
  await assert.rejects(
    verifyCutoverQuiescence("/runner", undefined, empty, fresh, {
      ...deps,
      installation: async () => ({ ...installation, planHash: "9".repeat(64) }),
    }),
  );
});

test("fresh classification cannot discard nonce, request, decision or source history", () => {
  const empty = {
    records: {
      requests: [],
      decisions: [],
      executions: [],
      outbox: [],
      targets: [],
      deliveries: [],
      queue: [],
      nonExecutableCommands: [],
      queueInstalled: true,
    },
  };
  const freshSigned = {
    records: {
      nonces: [],
      operations: [],
      preparation_actions: [],
      preparation_fences: [],
    },
  };
  const freshEvidence = {
    verified: true,
    fresh: true,
    queuedAdmissions: [],
    queueDigest: cutoverDigest([]),
  };
  assert.deepEqual(
    classifyCutover(empty, freshSigned, null, sources, freshEvidence).blockers,
    [],
  );
  for (const key of ["requests", "decisions"])
    assert.ok(
      classifyCutover(
        { records: { ...empty.records, [key]: [{ id }] } },
        freshSigned,
        null,
        sources,
        freshEvidence,
      ).blockers.includes("command_fresh_history_present"),
    );
  assert.ok(
    classifyCutover(
      empty,
      { records: { ...freshSigned.records, nonces: [{ nonce: "retained" }] } },
      null,
      sources,
      freshEvidence,
    ).blockers.includes("command_fresh_history_present"),
  );
  assert.ok(
    classifyCutover(
      empty,
      freshSigned,
      null,
      { records: { ...sources.records, reservations: [{ slot: 1 }] } },
      freshEvidence,
    ).blockers.includes("command_fresh_history_present"),
  );
});
