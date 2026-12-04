import { createHash, randomBytes } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  commandExecutionRequestSchema,
  commandLimits,
  commandResultSchema,
  type CommandExecutionRequest,
  type CommandResult,
} from "@concord/contracts";
import type { CommandArtifactStore } from "@concord/commands/artifact-store";
import { commandBodyDigest } from "@concord/commands/protocol";
import type { CommandRuntime } from "./commands.js";
import type { CommandSources } from "./command-sources.js";
import { acquireCommandLock, withCommandLock } from "./command-source-lock.js";
import {
  PodmanCommandError,
  imagePattern,
  type CommandPodman,
} from "./command-podman.js";
import { supervisorResultSchema } from "./command-supervisor.js";
import { createEngineGuard, type EngineGuard } from "./command-engine-state.js";
import {
  expectedAttestation,
  validateAttestation,
} from "./command-attestation.js";
import { retainCommandOutput } from "./artifacts.js";
import type { CommandPool } from "./command-pool.js";
import { createRuntimeSocketCheck } from "./command-socket.js";
import { createDestinationReader } from "./command-destination.js";
import { createSecretDelivery } from "./command-secret.js";

type RuntimeOptions = {
  root: string;
  secretRoot?: string;
  podman: CommandPodman;
  pool: CommandPool;
  image: string;
  sources: Pick<CommandSources, "fence" | "cleanup">;
  store: CommandArtifactStore;
  ready: () => Promise<boolean>;
  now?: () => number;
  engineGuard?: EngineGuard;
  checkSocket?: () => Promise<void>;
  captureExpected?: typeof expectedAttestation;
  proveJournal: (identity: string) => Promise<void>;
};
type Row = {
  id: string;
  decision: string;
  digest: string;
  body: string | null;
  body_digest: string | null;
  verification: string | null;
  fenced: number;
  cancelled: number;
  phase: string;
  token: string | null;
  container: string | null;
  result: string | null;
  snapshot: string | null;
  attempts: number;
  due: number;
  started: string | null;
  report: string | null;
  image: string | null;
  image_id: string | null;
  slot: string | null;
  descriptor: string | null;
  configuration_digest: string | null;
};

export async function createCommandRuntime(options: RuntimeOptions) {
  if (!imagePattern.test(options.image))
    throw new Error("command_image_unpinned");
  const root = join(options.root, "command-runtime");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(options.pool.databasePath);
  const guard = options.engineGuard ?? createEngineGuard(options.root);
  const activation = await guard.activation().catch((error) => {
    db.close();
    throw error;
  });
  if (
    activation.journalId !== options.pool.inventory.journalId ||
    activation.markerId !== options.pool.inventory.markerId ||
    activation.poolId !== options.pool.inventory.poolId
  ) {
    db.close();
    throw new Error("command_engine_activation_conflict");
  }
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS executions (id TEXT PRIMARY KEY, decision TEXT NOT NULL, digest TEXT NOT NULL, body TEXT, body_digest TEXT, verification TEXT, fenced INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0, phase TEXT NOT NULL DEFAULT 'absent', token TEXT, container TEXT, result TEXT, snapshot TEXT, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0, started TEXT, report TEXT, image TEXT, image_id TEXT, slot TEXT, descriptor TEXT, configuration_digest TEXT)",
  );
  if (
    !(
      db.prepare("SELECT value FROM identity WHERE id=1").get() as
        { value: string } | undefined
    )?.value ||
    (
      db.prepare("SELECT value FROM identity WHERE id=1").get() as {
        value: string;
      }
    ).value !== activation.journalId
  ) {
    db.close();
    throw new Error("command_runtime_journal_lost");
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS runtime_polls (id TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS runtime_attestations (id TEXT PRIMARY KEY, binding TEXT NOT NULL)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS runtime_artifacts (id TEXT NOT NULL, name TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_due INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(id,name))",
  );
  const identity = (
    db.prepare("SELECT value FROM identity").get() as { value: string }
  ).value;
  await withCommandLock(root, "identity", async () => {
    const sentinel = join(root, "identity");
    const file = await open(
      sentinel,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      if (
        (await file.stat()).size !== 36 ||
        (await file.readFile("utf8")) !== identity
      )
        throw new Error("command_runtime_journal_lost");
    } finally {
      await file.close();
    }
  }).catch((error) => {
    db.close();
    throw error;
  });
  await options.pool.bindRuntime(identity).catch((error) => {
    db.close();
    throw error;
  });
  let closed = false;
  const now = options.now ?? Date.now;
  const row = (id: string) =>
    db.prepare("SELECT * FROM executions WHERE id=?").get(id) as
      Row | undefined;
  const name = (id: string) => `concord-command-${id}`;
  const checkSocket =
    options.checkSocket ??
    createRuntimeSocketCheck({
      socket: options.pool.inventory.socket,
      uid: options.pool.inventory.serviceUid,
      gid: options.pool.inventory.serviceGid,
      identity: options.podman.identity,
      verifyJournal: () => options.proveJournal(identity),
      invalidate: () => {},
    });
  async function daemon() {
    if (JSON.stringify(await guard.activation()) !== JSON.stringify(activation))
      throw new Error("command_engine_activation_conflict");
    await checkSocket();
  }
  const control: CommandPodman["control"] = async (name, request, maxBytes) => {
    await daemon();
    return options.podman.control(name, request, maxBytes);
  };
  function bind(request: {
    executionOperationId: string;
    policyDecisionId: string;
    commandDigest: string;
  }) {
    db.prepare(
      "INSERT OR IGNORE INTO executions(id,decision,digest) VALUES (?,?,?)",
    ).run(
      request.executionOperationId,
      request.policyDecisionId,
      request.commandDigest,
    );
    const stored = row(request.executionOperationId)!;
    if (
      stored.decision !== request.policyDecisionId ||
      stored.digest !== request.commandDigest
    )
      throw new Error("command_runtime_identity_conflict");
    return stored;
  }
  const lock = <T>(id: string, work: () => Promise<T>) =>
    withCommandLock(root, `operation:${id}`, work);
  async function acknowledge(
    id: string,
    action: "cancel" | "configure" | "ack-collected",
    input: Record<string, unknown>,
  ) {
    const response = JSON.parse(
      (
        await control(name(id), {
          ...input,
          version: "command-supervisor-v1",
          action,
          operation: id,
        })
      ).toString(),
    );
    if (response?.accepted !== true || Object.keys(response).length !== 1)
      throw new Error("command_supervisor_acknowledgement_missing");
  }
  async function fenceUnconfigured(stored: Row) {
    const reply = JSON.parse(
      (
        await control(name(stored.id), {
          version: "command-supervisor-v1",
          action: "fence-unconfigured",
          operation: stored.id,
          token: stored.token,
        })
      ).toString(),
    );
    if (
      Object.keys(reply).length !== 1 ||
      !["configured", "not_configured"].includes(reply.state)
    )
      throw new Error("command_supervisor_state_unknown");
    if (reply.state === "not_configured") {
      db.prepare("UPDATE executions SET phase='unconfigured' WHERE id=?").run(
        stored.id,
      );
      stored.phase = "unconfigured";
    } else {
      db.prepare("UPDATE executions SET phase='running' WHERE id=?").run(
        stored.id,
      );
      stored.phase = "running";
    }
  }
  const active = new Map<string, Promise<CommandResult | null>>();
  const readDestination = createDestinationReader(db);
  const deliverSecret = createSecretDelivery(db, options.secretRoot);
  const pendingReads = new Map<string, AbortController>();
  async function collect(
    request: CommandExecutionRequest,
  ): Promise<CommandResult | null> {
    return withCommandLock(
      root,
      `collect:${request.executionOperationId}`,
      async () => {
        // A collector must not mistake a still-running allocation callback for a
        // crashed allocator and release sources from under its new container.
        const { stored, container } = await lock(
          request.executionOperationId,
          async () => {
            const stored = row(request.executionOperationId)!;
            if (
              stored.phase === "absent" ||
              stored.phase === "complete" ||
              stored.due > now()
            )
              return { stored, container: null };
            // Advance before any I/O, including ambiguous creation/cancel recovery.
            // Failed inspections must not monopolize the oldest due rows.
            db.prepare("UPDATE executions SET due=? WHERE id=?").run(
              now() + 10_000,
              stored.id,
            );
            await daemon();
            await guard.assert(request);
            const container = await options.podman.inspect(name(stored.id));
            return { stored, container };
          },
        );
        if (stored.result && stored.phase === "complete")
          return commandResultSchema.parse(JSON.parse(stored.result));
        if (stored.phase === "absent" || stored.due > now())
          return stored.result
            ? commandResultSchema.parse(JSON.parse(stored.result))
            : null;
        if (
          container &&
          (container.Config?.Labels?.["concord.operation"] !== stored.id ||
            container.Config?.Labels?.["concord.digest"] !== stored.digest ||
            container.Config?.Labels?.["concord.body"] !== stored.body_digest ||
            container.Image !== stored.image_id ||
            (stored.container && container.Id !== stored.container))
        )
          throw new Error("command_runtime_identity_conflict");
        if (!container && stored.phase === "creating") return null;
        if (
          container?.State?.Running &&
          ["creating", "create_rejected", "created", "configuring"].includes(
            stored.phase,
          )
        )
          await fenceUnconfigured(stored);
        // Cleanup already has durable terminal/unconfigured proof. In particular,
        // an unconfigured supervisor cannot acknowledge an ordinary cancellation.
        if (
          stored.cancelled &&
          container?.State?.Running &&
          !["created", "unconfigured", "cleanup", "quarantined"].includes(
            stored.phase,
          )
        )
          await acknowledge(stored.id, "cancel", { token: stored.token });
        let snapshot: CommandResult;
        if (stored.snapshot)
          snapshot = JSON.parse(stored.snapshot) as CommandResult;
        else {
          const empty = { head: "", tail: "", omittedBytes: 0, artifact: null };
          snapshot = {
            version: "command-result-v1",
            executionOperationId: stored.id,
            commandDigest: stored.digest,
            verificationDigest: stored.verification!,
            state: "failed",
            reason:
              stored.phase === "created"
                ? "sandbox_setup_failed"
                : "collection_failed",
            exitCode: null,
            signal: null,
            limits: commandLimits,
            runtime: {
              kind: "rootless-podman",
              imageDigest: stored.image!.split("@")[1]!,
            },
            stdout: empty,
            stderr: empty,
            diff: null,
            changedFiles: { complete: false, files: [] },
            cleanup: "completed",
            sourceCleanup: "pending",
            startedAt: stored.started!,
            completedAt: new Date().toISOString(),
          };
          if (request.secretGrant) snapshot.outputWithheld = "secret";
          if (
            ["creating", "create_rejected", "created", "unconfigured"].includes(
              stored.phase,
            )
          ) {
            snapshot.reason = stored.cancelled
              ? "cancelled"
              : "sandbox_setup_failed";
            snapshot.state = stored.cancelled ? "cancelled" : "failed";
          }
          if (
            container?.State?.Running &&
            !["created", "unconfigured"].includes(stored.phase)
          ) {
            try {
              const status = JSON.parse(
                (
                  await control(
                    name(stored.id),
                    {
                      version: "command-supervisor-v1",
                      action: "status",
                      operation: stored.id,
                      token: stored.token,
                    },
                    48 * 1024 * 1024,
                  )
                ).toString(),
              );
              if (
                status.version !== "command-supervisor-v1" ||
                status.operation !== stored.id ||
                status.configurationDigest !== stored.configuration_digest
              )
                throw new Error("command_supervisor_identity_invalid");
              if (status.state === "running") {
                if (
                  request.destinationGrant &&
                  !row(stored.id)?.cancelled &&
                  typeof status.destinationRequest?.url === "string"
                ) {
                  const controller = new AbortController();
                  pendingReads.set(stored.id, controller);
                  try {
                    const result = await readDestination(
                      request,
                      status.destinationRequest.url,
                      controller.signal,
                    );
                    await control(name(stored.id), {
                      version: "command-supervisor-v1",
                      action: "destination-response",
                      operation: stored.id,
                      token: stored.token,
                      destinationResponse: {
                        id: status.destinationRequest.id,
                        ...result,
                      },
                    });
                  } finally {
                    pendingReads.delete(stored.id);
                  }
                }
                db.prepare("DELETE FROM runtime_polls WHERE id=?").run(
                  stored.id,
                );
                return null;
              }
              const report = supervisorResultSchema.parse(status);
              if (report.operation !== stored.id || report.state !== "terminal")
                throw new Error("command_supervisor_result_invalid");
              commandResultSchema.shape.changedFiles.parse(report.changedFiles);
              if (
                report.changedFiles.files.some(
                  (file, index, files) =>
                    index > 0 && files[index - 1]!.path >= file.path,
                ) ||
                Date.parse(report.completedAt) < Date.parse(report.startedAt) ||
                (report.reason === "process_exited" &&
                  report.exitCode === null &&
                  report.signal === null) ||
                (report.reason === "diff_limit" &&
                  (report.diffBytes !== null ||
                    (report.diffBytesLowerBound ?? 0) <=
                      commandLimits.diffBytes)) ||
                (report.reason === "changed_file_limit" &&
                  (report.changedFiles.complete ||
                    report.changedFiles.files.length !==
                      commandLimits.changedFiles))
              )
                throw new Error("command_supervisor_result_invalid");
              snapshot = {
                ...snapshot,
                reason: report.reason,
                state:
                  report.reason === "process_exited"
                    ? "completed"
                    : report.reason === "cancelled"
                      ? "cancelled"
                      : report.reason === "wall_time_limit"
                        ? "timed_out"
                        : "failed",
                exitCode: report.exitCode,
                signal: report.signal,
                changedFiles: report.changedFiles,
                startedAt: report.startedAt,
                completedAt: report.completedAt,
                ...(report.diffBytesLowerBound !== undefined
                  ? { diffBytesLowerBound: report.diffBytesLowerBound }
                  : {}),
              };
              // This private snapshot is not a receipt until every retained object is
              // verified and cleanup has completed or exhausted its bounded retries.
              if (request.secretGrant) {
                snapshot.changedFiles = { complete: false, files: [] };
                delete snapshot.diffBytesLowerBound;
              }
              db.prepare(
                "UPDATE executions SET snapshot=?,report=?,phase='collecting' WHERE id=?",
              ).run(
                JSON.stringify(snapshot),
                request.secretGrant ? null : JSON.stringify(report),
                stored.id,
              );
              db.prepare("DELETE FROM runtime_polls WHERE id=?").run(stored.id);
            } catch {
              // Unread status is not evidence that a running sandbox is finished.
              // In particular, PID exhaustion can temporarily prevent native exec.
              db.prepare(
                "INSERT INTO runtime_polls(id,failures) VALUES (?,1) ON CONFLICT(id) DO UPDATE SET failures=failures+1",
              ).run(stored.id);
              const failures = (
                db
                  .prepare("SELECT failures FROM runtime_polls WHERE id=?")
                  .get(stored.id) as { failures: number }
              ).failures;
              db.prepare("UPDATE executions SET due=? WHERE id=?").run(
                now() + (failures >= 5 ? 300_000 : 10_000),
                stored.id,
              );
              return null;
            }
          } else if (container?.State?.OOMKilled)
            snapshot.reason = "memory_limit";
        }
        if (stored.phase !== "cleanup" && stored.phase !== "quarantined") {
          let uploadFailed = false;
          let uploadPending = false;
          const report = row(stored.id)?.report;
          if (container?.State?.Running && report) {
            const lengths = supervisorResultSchema.parse(JSON.parse(report));
            for (const artifact of ["stdout", "stderr", "diff"] as const) {
              if (
                artifact === "diff"
                  ? snapshot.diff !== null
                  : snapshot[artifact].artifact !== null
              )
                continue;
              if (artifact === "diff" && lengths.diffBytes === null) continue;
              db.prepare(
                "INSERT OR IGNORE INTO runtime_artifacts(id,name) VALUES (?,?)",
              ).run(stored.id, artifact);
              const attempt = db
                .prepare(
                  "SELECT attempts,next_due FROM runtime_artifacts WHERE id=? AND name=?",
                )
                .get(stored.id, artifact) as {
                attempts: number;
                next_due: number;
              };
              if (attempt.attempts >= 3) {
                uploadFailed = true;
                continue;
              }
              if (attempt.next_due > now()) {
                uploadPending = true;
                continue;
              }
              // Spend an attempt durably before any transfer or upload. A crash
              // cannot reset this artifact's budget or spend another's budget.
              db.prepare(
                "UPDATE runtime_artifacts SET attempts=attempts+1,next_due=? WHERE id=? AND name=?",
              ).run(now() + 10_000, stored.id, artifact);
              try {
                const limit =
                  artifact === "diff"
                    ? commandLimits.diffBytes
                    : commandLimits.stdoutBytes;
                const expected = lengths[`${artifact}Bytes`]!;
                const chunks: Buffer[] = [];
                const deadline = now() + 30_000;
                for (let offset = 0; offset < expected; offset += 65536) {
                  if (now() >= deadline)
                    throw new Error("command_collection_timeout");
                  const size = Math.min(65536, expected - offset);
                  const chunk = await control(
                    name(stored.id),
                    {
                      version: "command-supervisor-v1",
                      action: "read-artifact",
                      operation: stored.id,
                      token: stored.token,
                      artifact,
                      offset,
                    },
                    size,
                  );
                  if (chunk.length !== size)
                    throw new Error("command_artifact_incomplete");
                  chunks.push(chunk);
                }
                const bytes = Buffer.concat(chunks);
                const checksum = createHash("sha256")
                  .update(bytes)
                  .digest("hex");
                if (checksum !== lengths[`${artifact}Checksum`])
                  throw new Error("command_artifact_checksum_invalid");
                if (artifact !== "diff") {
                  const preview = await retainCommandOutput(
                    bytes,
                    `${request.objectPrefix}/${artifact}`,
                    limit,
                    { bucket: options.store.bucket, put: async () => {} },
                  );
                  snapshot[artifact] = { ...preview, artifact: null };
                  db.prepare("UPDATE executions SET snapshot=? WHERE id=?").run(
                    JSON.stringify(snapshot),
                    stored.id,
                  );
                }
                const retained = await retainCommandOutput(
                  bytes,
                  `${request.objectPrefix}/${artifact}`,
                  limit,
                  options.store,
                );
                const fetched = await options.store.get(retained.artifact);
                if (
                  fetched.length !== bytes.length ||
                  createHash("sha256").update(fetched).digest("hex") !==
                    checksum
                )
                  throw new Error("command_object_unverified");
                if (artifact === "diff")
                  snapshot.diff = {
                    ...retained.artifact,
                    mediaType: "text/x-diff",
                  };
                else snapshot[artifact] = retained;
                db.prepare("UPDATE executions SET snapshot=? WHERE id=?").run(
                  JSON.stringify(snapshot),
                  stored.id,
                );
                db.prepare(
                  "UPDATE runtime_artifacts SET state='verified' WHERE id=? AND name=?",
                ).run(stored.id, artifact);
              } catch {
                if (attempt.attempts + 1 >= 3) {
                  uploadFailed = true;
                  db.prepare(
                    "UPDATE runtime_artifacts SET state='failed' WHERE id=? AND name=?",
                  ).run(stored.id, artifact);
                } else uploadPending = true;
              }
            }
          }
          if (uploadPending) {
            db.prepare("UPDATE executions SET due=? WHERE id=?").run(
              now() + 10_000,
              stored.id,
            );
            return null;
          }
          if (uploadFailed) {
            snapshot.state = "failed";
            snapshot.reason = "object_upload_failed";
          }
          if (
            snapshot.state === "completed" &&
            !snapshot.outputWithheld &&
            (!snapshot.stdout.artifact ||
              !snapshot.stderr.artifact ||
              !snapshot.diff ||
              !snapshot.changedFiles.complete)
          ) {
            snapshot.state = "failed";
            snapshot.reason = "collection_failed";
          }
          db.prepare(
            "UPDATE executions SET snapshot=?,phase='cleanup',attempts=0,due=0 WHERE id=?",
          ).run(JSON.stringify(snapshot), stored.id);
          if (container?.State?.Running && report)
            await acknowledge(stored.id, "ack-collected", {
              token: stored.token,
            }).catch(() => {});
        }
        try {
          await guard.assert(request);
          await daemon();
          if (container) await options.podman.remove(name(stored.id));
          await daemon();
          if (await options.podman.inspect(name(stored.id)))
            throw new Error("command_container_removal_pending");
          await options.sources.fence(stored.id);
          snapshot.sourceCleanup = await options.sources.cleanup(
            stored.id,
            true,
          );
          if (!(await options.pool.release(stored.id)))
            throw new Error("command_workspace_cleanup_failed");
          const sealed = stored.result
            ? {
                ...commandResultSchema.parse(JSON.parse(stored.result)),
                sourceCleanup: snapshot.sourceCleanup,
              }
            : commandResultSchema.parse(snapshot);
          db.prepare(
            "UPDATE executions SET result=?,phase='complete' WHERE id=?",
          ).run(JSON.stringify(sealed), stored.id);
          return sealed;
        } catch {
          await options.pool.quarantine(stored.id);
          const attempts = (row(stored.id)?.attempts ?? 0) + 1;
          if (attempts >= 5) {
            const sealed = commandResultSchema.parse({
              ...snapshot,
              state: "failed",
              reason: "cleanup_failed",
              cleanup: "failed",
            });
            db.prepare(
              "UPDATE executions SET result=COALESCE(result,?),snapshot=?,phase='quarantined',attempts=?,due=? WHERE id=?",
            ).run(
              JSON.stringify(sealed),
              JSON.stringify(snapshot),
              attempts,
              now() + 300_000,
              stored.id,
            );
            return sealed;
          }
          db.prepare(
            "UPDATE executions SET snapshot=?,attempts=?,due=? WHERE id=?",
          ).run(JSON.stringify(snapshot), attempts, now() + 30_000, stored.id);
          return null;
        }
      },
    );
  }
  async function fence(
    request:
      | Parameters<CommandRuntime["fenceStart"]>[0]
      | Parameters<CommandRuntime["cancel"]>[0],
    cancel: boolean,
  ): Promise<{ state: "not_started" | "started" | "unknown" }> {
    return lock(request.executionOperationId, async () => {
      await guard.assert(request);
      const stored = bind(request);
      db.prepare("UPDATE executions SET fenced=1 WHERE id=?").run(stored.id);
      if (cancel) {
        db.prepare("UPDATE executions SET cancelled=1 WHERE id=?").run(
          stored.id,
        );
        pendingReads.get(stored.id)?.abort();
      }
      if (stored.result) return { state: "started" };
      try {
        await daemon();
        const container = await options.podman.inspect(name(stored.id));
        if (stored.phase === "absent")
          return { state: container ? "unknown" : "not_started" };
        if (!container) return { state: "unknown" };
        if (
          container.Config?.Labels?.["concord.operation"] !== stored.id ||
          container.Config?.Labels?.["concord.digest"] !== stored.digest
        )
          return { state: "unknown" };
        if (
          container.State?.Running &&
          ["creating", "created", "configuring"].includes(stored.phase)
        )
          await fenceUnconfigured(stored);
        if (
          cancel &&
          stored.token &&
          container.State?.Running &&
          !["unconfigured", "cleanup", "quarantined"].includes(stored.phase)
        )
          await acknowledge(stored.id, "cancel", { token: stored.token });
        return { state: "started" };
      } catch {
        return { state: "unknown" };
      }
    });
  }
  const runtime: CommandRuntime & {
    close(): Promise<void>;
    verifyIdentity(): Promise<void>;
    sweep(): Promise<void>;
  } = {
    verifyIdentity: daemon,
    sweep: sweepDue,
    available: async () =>
      !closed &&
      (await options.ready().catch(() => false)) &&
      (await options.pool.available()),
    reconcile: (request) =>
      lock(request.executionOperationId, async () => {
        try {
          await guard.assert(request);
          const stored = bind(request);
          if (stored.phase !== "absent") return { state: "existing" };
          await daemon();
          if (await options.podman.inspect(name(stored.id)))
            return { state: "unknown" };
          return { state: stored.fenced ? "unknown" : "safe_to_create" };
        } catch {
          return { state: "unknown" };
        }
      }),
    fenceStart: (request) => fence(request, false),
    cancel: (request) => fence(request, true),
    recover: async (request, verification) => {
      await guard.assert(request);
      const stored = row(request.executionOperationId);
      if (!stored || stored.verification !== verification) return null;
      if (
        stored.body_digest !==
        commandBodyDigest(
          JSON.stringify(commandExecutionRequestSchema.parse(request)),
        )
      )
        throw new Error("command_runtime_identity_conflict");
      if (!active.has(stored.id)) {
        if (active.size >= 2) return null;
        const work = (async () => {
          for (const slot of [1, 2]) {
            const lease = await acquireCommandLock(
              root,
              `collector:${slot}`,
              0,
            ).catch(() => null);
            if (!lease) continue;
            try {
              return await collect(request);
            } finally {
              await lease.close();
            }
          }
          db.prepare(
            "UPDATE executions SET due=MAX(due,?) WHERE id=? AND phase!='complete'",
          ).run(now() + 10_000, stored.id);
          return null;
        })().catch(() => {
          db.prepare(
            "UPDATE executions SET due=MAX(due,?) WHERE id=? AND phase!='complete'",
          ).run(now() + 10_000, stored.id);
          return null;
        });
        active.set(stored.id, work);
        void work.finally(() => active.delete(stored.id));
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          active.get(stored.id)!,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    execute: async (request, verification, sources, launch) => {
      await launch(() =>
        lock(request.executionOperationId, async () => {
          await guard.assert(request);
          const stored = bind(request);
          if (
            stored.fenced ||
            stored.phase !== "absent" ||
            !(await runtime.available())
          )
            throw new Error("command_runtime_pending");
          await daemon();
          if (await options.podman.inspect(name(stored.id)))
            throw new Error("command_runtime_history_unknown");
          if (
            sources.executionOperationId !== stored.id ||
            sources.sources.filter((s) => s.kind === "code").length !== 1 ||
            sources.sources.some(
              (s) =>
                !request.command.sources.some(
                  (pin) =>
                    pin.kind === s.kind &&
                    pin.availability === "available" &&
                    pin.revision === s.revision,
                ),
            )
          )
            throw new Error("command_runtime_sources_invalid");
          const imageId = await options.podman.image(options.image);
          const token = randomBytes(32).toString("hex");
          const normalized = commandExecutionRequestSchema.parse(request);
          const body = JSON.stringify(normalized);
          const configuration = {
            version: "command-supervisor-v1",
            operation: stored.id,
            commandId: normalized.command.commandRequestId,
            command: normalized.command.command,
            revision: sources.sources.find((s) => s.kind === "code")!.revision,
            ...(normalized.destinationGrant
              ? { destination: normalized.destinationGrant.origin }
              : {}),
            ...(normalized.secretGrant
              ? { secretName: normalized.secretGrant.name }
              : {}),
          };
          const configurationDigest = commandBodyDigest(
            JSON.stringify(configuration),
          );
          const slot = await options.pool.lease(
            stored.id,
            (slot, transaction) => {
              transaction
                .prepare(
                  "UPDATE executions SET phase='creating',body=?,body_digest=?,verification=?,token=?,started=?,image=?,image_id=?,slot=?,descriptor=?,configuration_digest=? WHERE id=?",
                )
                .run(
                  body,
                  commandBodyDigest(body),
                  verification,
                  token,
                  new Date().toISOString(),
                  options.image,
                  imageId,
                  slot.id,
                  sources.descriptorDigest,
                  configurationDigest,
                  stored.id,
                );
            },
            async () => {
              // Revalidate after all async work and the pool-lock wait. Socket
              // adoption can invalidate readiness without invalidating recovery.
              await daemon();
              if (closed || !(await options.ready().catch(() => false)))
                throw new Error("command_runtime_pending");
            },
          );
          if (!slot) throw new Error("command_pool_full");
          let expected: Awaited<ReturnType<typeof expectedAttestation>>;
          try {
            expected = await (options.captureExpected ?? expectedAttestation)(
              sources.descriptorDigest,
              slot.projectId,
              options.pool.inventory.filesystemUuid,
              sources.sources,
              slot.path,
              options.pool.inventory.socket,
            );
            if (Buffer.byteLength(JSON.stringify(expected)) > 250000)
              throw Error("command_attestation_invalid");
            await daemon();
            if (closed || !(await options.ready().catch(() => false)))
              throw new Error("command_runtime_pending");
          } catch (error) {
            // No create request has been dispatched at this boundary.
            db.prepare(
              "UPDATE executions SET phase='create_rejected' WHERE id=?",
            ).run(stored.id);
            throw error;
          }
          const container = await options.podman
            .create({
              name: name(stored.id),
              image: options.image,
              slot: slot.path,
              projectId: slot.projectId,
              filesystemUuid: options.pool.inventory.filesystemUuid,
              sources: sources.sources,
              labels: {
                "concord.pool": options.pool.inventory.poolId,
                "concord.slot": slot.id,
                "concord.operation": stored.id,
                "concord.digest": stored.digest,
                "concord.body": commandBodyDigest(body),
                "concord.descriptor": sources.descriptorDigest,
                "concord.protocol": "command-supervisor-v1",
              },
            })
            .catch((error) => {
              if (
                error instanceof PodmanCommandError &&
                error.outcome !== "unknown"
              )
                db.prepare(
                  "UPDATE executions SET phase='create_rejected' WHERE id=?",
                ).run(stored.id);
              throw error;
            });
          db.prepare(
            "UPDATE executions SET phase='created',container=? WHERE id=?",
          ).run(container, stored.id);
          await daemon();
          await options.podman.start(name(stored.id));
          expected.containerId = container;
          const challenge = randomBytes(32).toString("hex");
          const binding = {
            operation: stored.id,
            challenge,
            configurationDigest,
            expected,
          };
          db.prepare(
            "INSERT OR REPLACE INTO runtime_attestations VALUES(?,?)",
          ).run(stored.id, JSON.stringify(binding));
          validateAttestation(
            await control(
              name(stored.id),
              {
                version: "command-supervisor-v1",
                action: "attest",
                token,
                ...binding,
              },
              262144,
            ),
            binding,
          );
          db.prepare(
            "UPDATE executions SET phase='configuring' WHERE id=?",
          ).run(stored.id);
          const configure = {
            token,
            ...configuration,
            configurationDigest,
            challenge,
          };
          if (normalized.secretGrant) {
            await deliverSecret(normalized, (bytes) =>
              acknowledge(stored.id, "configure", {
                ...configure,
                secretBytes: bytes,
              }),
            );
          } else await acknowledge(stored.id, "configure", configure);
          db.prepare("UPDATE executions SET phase='running' WHERE id=?").run(
            stored.id,
          );
        }),
      );
      const result = await runtime.recover(request, verification);
      if (!result) throw new Error("command_runtime_pending");
      return result;
    },
    close: async () => {
      closed = true;
      clearInterval(sweep);
      for (const read of pendingReads.values()) read.abort();
      await Promise.all(active.values());
      db.close();
    },
  };
  async function sweepDue() {
    if (closed || active.size >= 2) return;
    const due = db
      .prepare(
        "SELECT id,body,verification FROM executions WHERE body IS NOT NULL AND phase NOT IN ('absent','complete') AND due<=? ORDER BY due,id LIMIT 100",
      )
      .all(now()) as { id: string; body: string; verification: string }[];
    await Promise.all(
      due
        .filter((item) => !active.has(item.id))
        .slice(0, 2 - active.size)
        .map((item) =>
          runtime
            .recover(
              commandExecutionRequestSchema.parse(JSON.parse(item.body)),
              item.verification,
            )
            .catch(() => null),
        ),
    );
  }
  await daemon().catch((error) => {
    db.close();
    throw error;
  });
  const sweep = setInterval(() => {
    void sweepDue().catch(() => {});
  }, 10_000);
  sweep.unref();
  queueMicrotask(() => {
    void sweepDue().catch(() => {});
  });
  return runtime;
}
