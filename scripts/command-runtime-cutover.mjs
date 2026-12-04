#!/usr/bin/env node
import { infrastructureVolumes } from "./concord-setup/plan.mjs";
import { DatabaseSync } from "node:sqlite";
import { lstat, readFile, realpath, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createDatabase } from "../packages/database/dist/index.js";
import {
  assessPostgresCutover,
  cutoverDigest,
} from "../packages/commands/dist/runtime-cutover.js";
import { createCommandPodman } from "../apps/runner/dist/command-podman.js";
import { readCommandPoolInventory } from "../apps/runner/dist/command-pool.js";
import {
  bootstrapCommandPool,
  finalizeCommandPool,
  activateCommandEngine,
  verifyCommandPoolMarker,
} from "../apps/runner/dist/command-bootstrap.js";
import { engineActivationSchema } from "../apps/runner/dist/command-engine-state.js";

export async function administratorFile(path) {
  for (
    let current = path;
    current;
    current = current.substring(0, current.lastIndexOf("/"))
  ) {
    const stat = await lstat(current);
    if (stat.uid !== 0 || stat.mode & 0o022 || stat.isSymbolicLink())
      throw new Error("command_cutover_evidence_untrusted");
  }
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 1048576 ||
    (await realpath(path)) !== path
  )
    throw new Error("command_cutover_evidence_untrusted");
  return JSON.parse(await readFile(path, "utf8"));
}

async function operatorClient(identity) {
  const socket = `/run/user/${identity.serviceUid}/podman/podman.sock`;
  const stat = await lstat(socket);
  if (
    !stat.isSocket() ||
    stat.uid !== identity.serviceUid ||
    stat.gid !== identity.serviceGid ||
    stat.mode & 0o007 ||
    (await realpath(socket)) !== socket
  )
    throw new Error("command_cutover_socket_untrusted");
  for (
    let current = socket.substring(0, socket.lastIndexOf("/"));
    current;
    current = current.substring(0, current.lastIndexOf("/"))
  ) {
    const parent = await lstat(current);
    if (
      !parent.isDirectory() ||
      ![0, identity.serviceUid].includes(parent.uid) ||
      parent.mode & 0o022 ||
      parent.isSymbolicLink()
    )
      throw new Error("command_cutover_socket_untrusted");
  }
  const client = createCommandPodman(socket);
  await client.identity();
  return client;
}

const readOnlyCommand = (command, args) =>
  execFileSync(command, args, {
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    timeout: 10000,
    maxBuffer: 1048576,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
export async function inspectStoppedWriter(writer, dependencies = {}) {
  const run = dependencies.run ?? readOnlyCommand;
  if (writer.kind === "docker") {
    if (
      !/^[0-9a-f]{64}$/.test(writer.id) ||
      !/^[a-zA-Z0-9_.-]+$/.test(writer.context)
    )
      throw Error("writer_identity_invalid");
    const rows = JSON.parse(
      run("/usr/bin/docker", [
        "--context",
        writer.context,
        "container",
        "inspect",
        writer.id,
      ]),
    );
    const row = rows[0];
    if (
      rows.length !== 1 ||
      row.Id !== writer.id ||
      row.Image !== writer.imageId ||
      row.Config.Labels?.["com.docker.compose.project"] !== writer.project ||
      row.Config.Labels?.["com.docker.compose.service"] !== writer.service ||
      !(
        writer.role === writer.service ||
        (writer.role === "proxy" &&
          ["web", "command-proxy", "command-transport"].includes(
            writer.service,
          ))
      ) ||
      row.State.Running ||
      row.State.Paused ||
      row.State.Restarting ||
      row.State.Pid !== 0 ||
      row.HostConfig.RestartPolicy.Name !== "no"
    )
      throw Error("writer_not_quiesced");
    return {
      id: writer.id,
      generation: row.State.FinishedAt,
      stopped: true,
      neverStarted:
        row.State.Status === "created" &&
        row.State.StartedAt === "0001-01-01T00:00:00Z" &&
        row.State.FinishedAt === "0001-01-01T00:00:00Z" &&
        row.RestartCount === 0,
    };
  }
  if (
    writer.kind !== "systemd" ||
    !/^[a-zA-Z0-9@_.:-]+\.service$/.test(writer.id)
  )
    throw Error("writer_identity_invalid");
  const show = (property) =>
    run("/usr/bin/systemctl", [
      "show",
      writer.id,
      `--property=${property}`,
      "--value",
    ]);
  if (
    show("LoadState") !== "loaded" ||
    show("ActiveState") !== "inactive" ||
    show("MainPID") !== "0" ||
    show("KillMode") !== "control-group" ||
    show("UnitFileState") !== "disabled" ||
    show("TriggeredBy") ||
    show("Job") !== ""
  )
    throw Error("writer_not_quiesced");
  if (
    !writer.fragmentPath ||
    !writer.execStartDigest ||
    !writer.workingDirectory ||
    show("FragmentPath") !== writer.fragmentPath ||
    cutoverDigest(show("ExecStart")) !== writer.execStartDigest ||
    show("WorkingDirectory") !== writer.workingDirectory
  )
    throw Error("writer_identity_invalid");
  const group = show("ControlGroup");
  if (group) {
    if (!group.startsWith("/") || group.includes(".."))
      throw Error("writer_identity_invalid");
    const events = await (dependencies.readFile ?? readFile)(
      `/sys/fs/cgroup${group}/cgroup.events`,
      "utf8",
    );
    if (!/^populated 0$/m.test(events)) throw Error("writer_not_quiesced");
  }
  return {
    id: writer.id,
    generation: show("InactiveEnterTimestampMonotonic"),
    stopped: true,
  };
}
function projectWriterIds(context, project) {
  if (!/^[a-zA-Z0-9_.-]+$/.test(context) || !/^[a-zA-Z0-9_.-]+$/.test(project))
    throw Error("writer_identity_invalid");
  const lines = readOnlyCommand("/usr/bin/docker", [
    "--context",
    context,
    "container",
    "ls",
    "--all",
    "--no-trunc",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--format",
    '{{.ID}} {{.Label "com.docker.compose.service"}}',
  ]);
  return lines
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "))
    .filter(([, service]) =>
      [
        "api",
        "worker",
        "runner",
        "command-proxy",
        "command-transport",
        "web",
      ].includes(service),
    )
    .map(([id]) => id)
    .sort();
}

export async function verifyCutoverQuiescence(
  root,
  legacyRuntime,
  pg,
  evidence,
  dependencies = {},
) {
  const fresh = evidence.version === "command-fresh-quiescence-v1";
  const bootId = (
    await (
      dependencies.bootId ??
      (() => readFile("/proc/sys/kernel/random/boot_id", "utf8"))
    )()
  ).trim();
  const deployment = evidence.deployment;
  if (
    (!fresh && evidence.version !== "command-cutover-quiescence-v2") ||
    !deployment ||
    deployment.root !== root ||
    deployment.legacyRuntime !== (legacyRuntime ?? null) ||
    deployment.database !== pg.metadata.database ||
    !/^[0-9]+$/.test(deployment.databaseOid ?? "") ||
    deployment.databaseOid !== pg.metadata.database_oid ||
    !/^[0-9]+$/.test(deployment.systemIdentifier ?? "") ||
    deployment.systemIdentifier !== pg.metadata.system_identifier ||
    deployment.bootId !== bootId ||
    !deployment.id ||
    !Array.isArray(evidence.writers) ||
    evidence.writers.length < 3 ||
    evidence.writers.length > 128
  )
    throw Error("command_cutover_deployment_unverified");
  const ids = evidence.writers.map((writer) => writer.id);
  if (
    new Set(ids).size !== ids.length ||
    !["api", "worker", "runner"].every((role) =>
      evidence.writers.some((writer) => writer.role === role),
    )
  )
    throw Error("command_cutover_writers_unverified");
  const writers = [];
  const contexts = [
    ...new Set(
      evidence.writers.filter((w) => w.kind === "docker").map((w) => w.context),
    ),
  ];
  for (const context of contexts) {
    const actual = await (dependencies.projectWriters ?? projectWriterIds)(
      context,
      deployment.id,
    );
    const declared = evidence.writers
      .filter((w) => w.kind === "docker" && w.context === context)
      .map((w) => w.id)
      .sort();
    if (JSON.stringify(actual) !== JSON.stringify(declared))
      throw Error("command_cutover_writers_incomplete");
  }
  for (const writer of evidence.writers) {
    if (writer.kind === "docker" && writer.project !== deployment.id)
      throw Error("writer_identity_invalid");
    const actual = await (dependencies.inspectWriter ?? inspectStoppedWriter)(
      writer,
    );
    if (
      actual.id !== writer.id ||
      actual.stopped !== true ||
      !writer.stoppedGeneration ||
      actual.generation !== writer.stoppedGeneration ||
      (fresh && (writer.kind !== "docker" || actual.neverStarted !== true))
    )
      throw Error("command_cutover_writer_changed");
    writers.push(actual);
  }
  const transports = evidence.transports;
  if (
    !transports ||
    !/^[0-9a-f-]{36}$/.test(transports.epoch ?? "") ||
    !Number.isFinite(Date.parse(transports.settledAt)) ||
    Date.parse(transports.settledAt) > Date.now() ||
    !Array.isArray(transports.pending) ||
    transports.pending.length ||
    JSON.stringify([...(transports.ownerIds ?? [])].sort()) !==
      JSON.stringify([...ids].sort())
  )
    throw Error("command_cutover_transports_unverified");
  if (fresh) {
    const exact = (value, keys) =>
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      JSON.stringify(Object.keys(value).sort()) === JSON.stringify(keys.sort());
    const hash = (value) =>
      typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    const receipt = evidence.installation;
    if (
      !exact(deployment, [
        "id",
        "root",
        "legacyRuntime",
        "database",
        "databaseOid",
        "systemIdentifier",
        "bootId",
      ]) ||
      !exact(transports, ["epoch", "settledAt", "pending", "ownerIds"]) ||
      evidence.writers.some(
        (writer) =>
          !exact(writer, [
            "kind",
            "id",
            "imageId",
            "context",
            "project",
            "service",
            "role",
            "stoppedGeneration",
          ]),
      )
    )
      throw Error("command_fresh_fields_invalid");
    if (
      !exact(evidence, [
        "version",
        "deployment",
        "writers",
        "transports",
        "installation",
      ]) ||
      legacyRuntime ||
      deployment.legacyRuntime !== null ||
      deployment.id !== "concord-pilot" ||
      !exact(receipt, [
        "version",
        "id",
        "planHash",
        "sourceHash",
        "database",
        "bootId",
        "writers",
        "volumes",
        "stores",
      ]) ||
      receipt.version !== "concord-fresh-installation-v1" ||
      !/^[0-9a-f-]{36}$/.test(receipt.id) ||
      !hash(receipt.planHash) ||
      !hash(receipt.sourceHash) ||
      receipt.bootId !== bootId ||
      cutoverDigest(receipt.database) !==
        cutoverDigest({
          database: deployment.database,
          databaseOid: deployment.databaseOid,
          systemIdentifier: deployment.systemIdentifier,
        }) ||
      !Array.isArray(receipt.writers) ||
      cutoverDigest([...receipt.writers].sort()) !==
        cutoverDigest([...ids].sort()) ||
      !Array.isArray(receipt.volumes) ||
      receipt.volumes.length !== infrastructureVolumes.length ||
      new Set(receipt.volumes.map((v) => v.name)).size !==
        infrastructureVolumes.length ||
      receipt.volumes.some(
        (v) =>
          !exact(v, ["name", "receipt"]) ||
          !infrastructureVolumes.includes(v.name) ||
          !hash(v.receipt),
      ) ||
      !exact(receipt.stores, ["signed", "source", "queue"]) ||
      Object.values(receipt.stores).some((v) => !hash(v))
    )
      throw Error("command_fresh_receipt_invalid");
    if (
      !pg.records.queueInstalled ||
      [
        "requests",
        "decisions",
        "executions",
        "outbox",
        "targets",
        "deliveries",
        "queue",
        "nonExecutableCommands",
      ].some((key) => !Array.isArray(pg.records[key]) || pg.records[key].length)
    )
      throw Error("command_fresh_history_present");
    const installed = await (
      dependencies.installation ??
      (() =>
        administratorFile(
          "/etc/concord/deployments/concord-pilot/fresh-installation.json",
        ))
    )();
    if (cutoverDigest(installed) !== cutoverDigest(receipt))
      throw Error("command_fresh_installation_changed");
    return {
      verified: true,
      fresh: true,
      deployment,
      writers,
      transports,
      installation: receipt,
      queueDigest: cutoverDigest(pg.records.queue),
      queuedAdmissions: [],
    };
  }
  const legacy = evidence.legacyEngine;
  if (
    !legacy ||
    legacy.kind !== "rootless-docker" ||
    !Array.isArray(legacy.containers) ||
    legacy.containers.length ||
    !Array.isArray(legacy.retainedMounts) ||
    legacy.retainedMounts.length ||
    !legacy.inspectionId ||
    !Number.isFinite(Date.parse(legacy.inspectedAt))
  )
    throw Error("command_cutover_legacy_engine_unverified");
  if (
    !pg.records.queueInstalled &&
    (pg.records.executions.length || pg.records.outbox.length)
  )
    throw Error("command_cutover_queue_unavailable");
  return {
    verified: true,
    deployment,
    writers,
    transports,
    legacyEngine: legacy,
    queueDigest: cutoverDigest(pg.records.queue),
    queuedAdmissions: evidence.queuedAdmissions ?? [],
  };
}

function snapshot(path, tables) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN");
    const records = {};
    for (const table of tables) {
      // Names come only from the fixed table lists below, never command arguments.
      const rows = db
        .prepare(`SELECT * FROM ${table} ORDER BY 1 LIMIT 10001`)
        .all();
      if (rows.length > 10000)
        throw new Error("command_cutover_evidence_too_large");
      records[table] = rows;
    }
    db.exec("COMMIT");
    return { records, digest: cutoverDigest(records) };
  } finally {
    db.close();
  }
}

export function classifyCutover(pg, signed, runtime, sources, evidence) {
  const blockers = [],
    identities = new Map(),
    historical = new Set();
  if (evidence.fresh) {
    if (
      runtime ||
      !pg.records.queueInstalled ||
      [
        "requests",
        "decisions",
        "executions",
        "outbox",
        "targets",
        "deliveries",
        "queue",
        "nonExecutableCommands",
      ].some(
        (key) => !Array.isArray(pg.records[key]) || pg.records[key].length,
      ) ||
      [
        "nonces",
        "operations",
        "preparation_actions",
        "preparation_fences",
      ].some(
        (key) =>
          !Array.isArray(signed.records[key]) || signed.records[key].length,
      ) ||
      ["targets", "deliveries", "reservations"].some(
        (key) =>
          !Array.isArray(sources.records[key]) || sources.records[key].length,
      )
    )
      blockers.push("command_fresh_history_present");
  }
  const add = (id, decision, digest, bodyDigest) => {
    const old = identities.get(id);
    if (
      !id ||
      !decision ||
      !digest ||
      (old &&
        (old.policyDecisionId !== decision ||
          old.commandDigest !== digest ||
          (old.executionBodyDigest &&
            bodyDigest &&
            old.executionBodyDigest !== bodyDigest)))
    ) {
      blockers.push("identity_conflict");
      return;
    }
    identities.set(id, {
      executionOperationId: id,
      policyDecisionId: decision,
      commandDigest: digest,
      ...(bodyDigest ? { executionBodyDigest: bodyDigest } : {}),
    });
  };
  const terminal = (text) => {
    if (!text) return false;
    const result = typeof text === "string" ? JSON.parse(text) : text;
    return (
      (result.version === "command-result-v1" &&
        result.cleanup === "completed" &&
        result.sourceCleanup === "completed") ||
      (result.version === "command-not-started-v1" &&
        result.sourceCleanup === "completed")
    );
  };
  if (evidence.verified !== true)
    blockers.push("operator_quiescence_unverified");
  if (
    runtime &&
    (evidence.legacyEngine?.kind !== "rootless-docker" ||
      evidence.legacyEngine.journalId !==
        runtime.records.identity?.[0]?.value ||
      evidence.legacyEngine.inventoryDigest !==
        runtime.records.inventory?.[0]?.digest)
  )
    blockers.push("legacy_store_binding_unverified");
  for (const row of pg.records.executions)
    add(
      row.operation_id,
      row.policy_decision_id,
      row.command_digest,
      row.signed_body_digest,
    );
  const actions = new Map();
  const action = (id, execution) => {
    if (!id || !execution || (actions.has(id) && actions.get(id) !== execution))
      blockers.push("action_identity_conflict");
    else actions.set(id, execution);
  };
  const resolveAction = (queue, payload) => {
    if (queue === "analysis-command-resume") {
      const execution = pg.records.executions.find(
        (row) =>
          row.authority?.commandId === payload?.commandId &&
          row.policy_decision_id === payload?.policyDecisionId,
      );
      const denied = (pg.records.nonExecutableCommands ?? []).find(
        (row) =>
          row.command_id === payload?.commandId &&
          row.policy_decision_id === payload?.policyDecisionId &&
          (["review_denied", "review_expired"].includes(row.status)
            ? row.outcome === "approval_required"
            : row.status === "policy_denied" && row.outcome === "deny"),
      );
      return { execution, denied };
    }
    if (
      payload?.executionOperationId &&
      payload.operationId &&
      payload.executionOperationId !== payload.operationId
    )
      blockers.push("action_identity_conflict");
    return {
      execution: pg.records.executions.find(
        (row) =>
          row.operation_id ===
          (payload?.executionOperationId ?? payload?.operationId),
      ),
      denied: undefined,
    };
  };
  for (const row of pg.records.outbox) {
    const { execution: authority, denied } = resolveAction(
      row.queue,
      row.payload,
    );
    const id = authority?.operation_id;
    if (!authority && !denied) blockers.push("outbox_authority_missing");
    else if (denied) {
      action(row.id, `non-executable:${denied.command_id}`);
      continue;
    } else if (row.payload.policyDecisionId !== authority.policy_decision_id)
      blockers.push("outbox_authority_conflict");
    action(row.id, id);
    if (
      row.queue === "command-cancel" &&
      authority?.cancellation_operation_id !== row.id
    )
      blockers.push("outbox_action_conflict");
    if (id && (row.dispatched_at || row.queue !== "command-execute"))
      historical.add(id);
  }
  for (const job of pg.records.queue ?? []) {
    const { execution: authority, denied } = resolveAction(job.name, job.data);
    const id = authority?.operation_id;
    if (!authority && !denied) blockers.push("queue_authority_missing");
    else if (denied) {
      action(job.id, `non-executable:${denied.command_id}`);
      continue;
    } else if (job.data.policyDecisionId !== authority.policy_decision_id)
      blockers.push("queue_authority_conflict");
    action(job.id, id);
    if (id) historical.add(id);
    if (!["completed", "cancelled", "failed"].includes(job.state))
      blockers.push("queue_delivery_unresolved");
  }
  for (const row of signed.records.operations) {
    const body = JSON.parse(row.body);
    add(
      row.execution_id,
      body.policyDecisionId,
      body.commandDigest,
      row.action === "execute" ? row.digest : undefined,
    );
    historical.add(row.execution_id);
    action(row.id, row.execution_id);
    if (row.action === "execute" && !terminal(row.result))
      blockers.push("legacy_delivery_unresolved");
  }
  for (const row of signed.records.preparation_actions) {
    const body = JSON.parse(row.binding);
    add(
      row.execution_id,
      body.policyDecisionId,
      body.commandDigest,
      body.executionBodyDigest,
    );
    historical.add(row.execution_id);
    action(row.id, row.execution_id);
    if (!row.result) blockers.push("legacy_preparation_unresolved");
  }
  for (const row of signed.records.preparation_fences) {
    const body = JSON.parse(row.body);
    add(
      row.execution_id,
      body.policyDecisionId,
      body.commandDigest,
      body.executionBodyDigest,
    );
    historical.add(row.execution_id);
  }
  for (const row of runtime?.records.executions ?? []) {
    add(row.id, row.decision, row.digest, row.body_digest);
    historical.add(row.id);
    if (
      row.phase !== "absent" &&
      (row.phase !== "complete" || !terminal(row.result))
    )
      blockers.push("legacy_runtime_unresolved");
  }
  for (const row of runtime?.records.slots ?? [])
    if (row.operation || row.state === "quarantined")
      blockers.push("legacy_lease_unresolved");
  for (const row of runtime?.records.released ?? [])
    historical.add(row.operation);
  for (const row of sources.records.targets) {
    historical.add(row.id);
    if (row.cleanup !== "completed")
      blockers.push("legacy_source_cleanup_unresolved");
  }
  for (const row of sources.records.deliveries)
    historical.add(row.execution_id);
  if (sources.records.reservations.length)
    blockers.push("legacy_source_reservation_unresolved");
  for (const row of pg.records.targets) {
    historical.add(row.execution_operation_id);
    if (row.source_cleanup !== "completed" || row.reconcile_lease_until)
      blockers.push("postgres_source_cleanup_unresolved");
  }
  for (const row of pg.records.deliveries) {
    action(row.request_operation_id, row.execution_operation_id);
    historical.add(row.execution_operation_id);
    if (row.state === "in_flight")
      blockers.push("postgres_delivery_unresolved");
  }
  for (const row of pg.records.executions) {
    if (row.resultKind === "rootless-podman")
      blockers.push("already_podman_history");
    if (row.cancellation_operation_id)
      action(row.cancellation_operation_id, row.operation_id);
    if (
      row.hasResult ||
      row.signed_body_digest ||
      row.cancellation_operation_id ||
      row.state !== "queued"
    )
      historical.add(row.operation_id);
    if (row.state === "running") blockers.push("postgres_execution_unresolved");
    if (row.state === "queued" && !historical.has(row.operation_id)) {
      const jobs = pg.records.outbox.filter(
        (job) => job.payload?.operationId === row.operation_id,
      );
      const proof = evidence.queuedAdmissions?.find(
        (proof) => proof.executionId === row.operation_id,
      );
      if (
        !proof ||
        jobs.length !== 1 ||
        jobs[0].queue !== "command-execute" ||
        jobs[0].dispatched_at ||
        proof.authorityDigest !== cutoverDigest(row) ||
        proof.outboxDigest !== cutoverDigest(jobs[0]) ||
        proof.queueDigest !== evidence.queueDigest
      )
        blockers.push("never_dispatched_unproven");
    }
  }
  for (const id of historical)
    if (!identities.has(id)) blockers.push("historical_identity_missing");
  for (const [id, execution] of actions)
    if (identities.has(id) && id !== execution)
      blockers.push("action_identity_conflict");
  for (const proof of evidence.queuedAdmissions ?? [])
    if (
      !pg.records.executions.some(
        (row) => row.operation_id === proof.executionId,
      )
    )
      blockers.push("queued_proof_authority_missing");
  if (!runtime && historical.size)
    blockers.push("legacy_runtime_evidence_missing");
  const history = [...identities.values()]
    .sort((a, b) =>
      a.executionOperationId.localeCompare(b.executionOperationId),
    )
    .map((identity) => ({
      ...identity,
      engineKind: historical.has(identity.executionOperationId)
        ? "rootless-docker"
        : "rootless-podman",
      evidence: historical.has(identity.executionOperationId)
        ? "historical"
        : "never_dispatched",
    }));
  return {
    history,
    actionBindings: [...actions].sort(([a], [b]) => a.localeCompare(b)),
    blockers: [...new Set(blockers)].sort(),
  };
}

export async function assessCommandCutover(
  root,
  legacyRuntime,
  database,
  evidence,
) {
  const pg = await assessPostgresCutover(
    database,
    evidence.version === "command-fresh-quiescence-v1",
  );
  const quiescence = await verifyCutoverQuiescence(
    root,
    legacyRuntime,
    pg,
    evidence,
  );
  return assembleCutoverAssessment(
    pg,
    await readLocalCutoverStores(root, legacyRuntime),
    evidence,
    quiescence,
  );
}

export async function readLocalCutoverStores(root, legacyRuntime) {
  const signed = snapshot(join(root, "command-state", "operations.sqlite"), [
    "nonces",
    "operations",
    "preparation_actions",
    "preparation_fences",
  ]);
  const sources = snapshot(
    join(root, "command-sources", "state", "sources.sqlite"),
    ["targets", "deliveries", "reservations"],
  );
  const runtime = legacyRuntime
    ? snapshot(join(legacyRuntime, "runtime.sqlite"), [
        "identity",
        "inventory",
        "runtime",
        "executions",
        "slots",
        "released",
      ])
    : null;
  const retained = {
    bases: (await readdir(join(root, "command-sources", "bases"))).sort(),
    staging: (await readdir(join(root, "command-sources", "staging"))).sort(),
  };
  return { signed, sources, runtime, retained };
}

export function assembleCutoverAssessment(
  pg,
  { signed, sources, runtime, retained },
  evidence,
  quiescence,
) {
  const classification = classifyCutover(
    pg,
    signed,
    runtime,
    sources,
    quiescence,
  );
  if (retained.bases.length || retained.staging.length)
    classification.blockers.push("legacy_source_paths_retained");
  const queuedCandidates = pg.records.executions
    .filter(
      (row) =>
        row.state === "queued" && !row.signed_body_digest && !row.hasResult,
    )
    .flatMap((row) =>
      pg.records.outbox
        .filter(
          (job) =>
            job.queue === "command-execute" &&
            job.payload?.operationId === row.operation_id &&
            !job.dispatched_at,
        )
        .map((job) => ({
          executionId: row.operation_id,
          authorityDigest: cutoverDigest(row),
          outboxDigest: cutoverDigest(job),
          queueDigest: quiescence.queueDigest,
        })),
    );
  const records = {
    postgres: pg.digest,
    signed: signed.digest,
    sources: sources.digest,
    sourcePaths: cutoverDigest(retained),
    runtime: runtime?.digest ?? null,
    evidence: cutoverDigest(evidence),
    quiescence,
    queuedCandidates,
    ...classification,
  };
  return {
    version: "command-cutover-assessment-v1",
    postgresMetadata: pg.metadata,
    ...records,
    digest: cutoverDigest(records),
  };
}

async function main(args) {
  const [action, ...rest] = args;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (
      ![
        "--root",
        "--inventory",
        "--request",
        "--evidence",
        "--legacy-runtime",
        "--assessment",
        "--activation",
      ].includes(rest[i]) ||
      !rest[i + 1] ||
      Object.hasOwn(options, rest[i])
    )
      throw new Error("command_cutover_arguments");
    options[rest[i]] = resolve(rest[i + 1]);
  }
  if (!options["--root"]) throw new Error("command_cutover_arguments");
  const root = options["--root"];
  if (action === "bootstrap") {
    const input = await administratorFile(options["--request"]);
    console.log(
      JSON.stringify(
        await bootstrapCommandPool(root, input, await operatorClient(input)),
      ),
    );
    return;
  }
  if (action === "finalize-pool") {
    const inventory = await readCommandPoolInventory(options["--inventory"]);
    console.log(
      JSON.stringify(
        await finalizeCommandPool(
          root,
          inventory,
          await operatorClient(inventory),
        ),
      ),
    );
    return;
  }
  if (!["assess", "activate"].includes(action))
    throw new Error("command_cutover_arguments");
  const evidence = await administratorFile(options["--evidence"]);
  const db = createDatabase();
  try {
    const assessment = await assessCommandCutover(
      root,
      options["--legacy-runtime"],
      db.db,
      evidence,
    );
    if (action === "assess") {
      console.log(JSON.stringify(assessment));
      if (assessment.blockers.length) process.exitCode = 1;
      return;
    }
    const approved = await administratorFile(options["--assessment"]);
    const activation = engineActivationSchema.parse(
      await administratorFile(options["--activation"]),
    );
    const inventory = await readCommandPoolInventory(options["--inventory"]);
    if (
      activation.inventoryDigest !==
      createHash("sha256").update(JSON.stringify(inventory)).digest("hex")
    )
      throw new Error("command_cutover_inventory_changed");
    await verifyCommandPoolMarker(
      root,
      inventory,
      await operatorClient(inventory),
    );
    if (
      assessment.blockers.length ||
      assessment.digest !== approved.digest ||
      activation.assessmentDigest !== assessment.digest
    )
      throw new Error("command_cutover_assessment_changed");
    await activateCommandEngine(root, activation, async () => {
      const currentInventory = await readCommandPoolInventory(
        options["--inventory"],
      );
      if (
        createHash("sha256")
          .update(JSON.stringify(currentInventory))
          .digest("hex") !== activation.inventoryDigest
      )
        throw Error("command_cutover_inventory_changed");
      await verifyCommandPoolMarker(
        root,
        currentInventory,
        await operatorClient(currentInventory),
      );
      const rechecked = await assessCommandCutover(
        root,
        options["--legacy-runtime"],
        db.db,
        await administratorFile(options["--evidence"]),
      );
      if (rechecked.blockers.length || rechecked.digest !== approved.digest)
        throw Error("command_cutover_assessment_changed");
      return rechecked;
    });
    console.log(
      "Command engine activation finalized. Complete readiness before resuming writers.",
    );
  } finally {
    await db.pool.end();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main(process.argv.slice(2)).catch(() => {
    console.error(
      "Command cutover refused. Preserve journals and resolve evidence using the old deployment; raw diagnostics suppressed.",
    );
    process.exitCode = 1;
  });
