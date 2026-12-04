import { test, expect, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createDatabase,
  migrateDatabase,
  users,
  workspaces,
  workspaceMemberships,
  analysisSessions,
  analysisSessionAttempts,
  analysisSessionSources,
  commandExecutions,
} from "../../../packages/database/dist/index.js";
import { recordCommandRequest } from "../../../packages/commands/dist/index.js";
import {
  prepareCommandExecution,
  verifyExecutionAuthority,
} from "../../../packages/commands/dist/execution.js";
import { recordCommandSourceDelivery } from "../../../packages/commands/dist/source-preparation.js";
import { assessPostgresCutover } from "../../../packages/commands/dist/runtime-cutover.js";
import {
  commandRequestSchema,
  commandLimits,
  commandResultSchema,
  type CommandExecutionRequest,
} from "@concord/contracts";
import {
  commandBodyDigest,
  signCommandRequest,
} from "@concord/commands/protocol";
import { createRunnerApp } from "./app.js";
import {
  bootstrapCommandPool,
  finalizeCommandPool,
  activateCommandEngine,
} from "./command-bootstrap.js";
import {
  createEngineGuard,
  type EngineActivation,
} from "./command-engine-state.js";
import {
  inventory,
  podmanContainerFixture,
} from "./command-runtime-fixtures.js";
import type { CommandPodman, PodmanContainer } from "./command-podman.js";
import { withCommandLock } from "./command-source-lock.js";
import { setTimeout as delay } from "node:timers/promises";

test.runIf(Boolean(process.env.TEST_DATABASE_URL))(
  "finalized ledger with PostgreSQL authority admits new identities and blocks all historical effects across restart",
  async () => {
    const admin = createDatabase(process.env.TEST_DATABASE_URL!);
    const name = `concord_guard_${crypto.randomUUID().replaceAll("-", "")}`;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    const root = await mkdtemp(join(tmpdir(), "command-guard-integration-"));
    let database: ReturnType<typeof createDatabase> | undefined,
      created = false;
    try {
      await admin.pool.query(`CREATE DATABASE "${name}"`);
      created = true;
      await migrateDatabase(url.toString());
      database = createDatabase(url.toString());
      const db = database.db;
      expect((await assessPostgresCutover(db, true)).records).toMatchObject({
        requests: [],
        decisions: [],
        queueInstalled: false,
      });
      async function execution(suffix: string) {
        const [user] = await db
          .insert(users)
          .values({
            email: `${suffix}@guard.test`,
            name: suffix,
            passwordHash: "unused",
          })
          .returning();
        const [workspace] = await db
          .insert(workspaces)
          .values({ name: suffix, slug: suffix })
          .returning();
        await db.insert(workspaceMemberships).values({
          workspaceId: workspace!.id,
          userId: user!.id,
          role: "admin",
        });
        const [session] = await db
          .insert(analysisSessions)
          .values({
            workspaceId: workspace!.id,
            requestedByUserId: user!.id,
            operationId: crypto.randomUUID(),
            origin: { kind: "task", taskId: "guard" },
            instruction: "guard",
            capabilities: ["core"],
            status: "running",
            attemptCount: 1,
            executionProvenance: {
              agent: "a",
              adapter: "a",
              model: "a",
              provider: "a",
            },
          })
          .returning();
        const [attempt] = await db
          .insert(analysisSessionAttempts)
          .values({
            workspaceId: workspace!.id,
            analysisSessionId: session!.id,
            attemptNumber: 1,
            operationId: crypto.randomUUID(),
            status: "running",
          })
          .returning();
        const sources = ["code", "context"].map((kind) => ({
          kind,
          availability: "unavailable",
          connectionId: null,
          sourceGeneration: null,
          snapshotId: null,
          revision: null,
        }));
        await db.insert(analysisSessionSources).values(
          sources.map((source) => ({
            workspaceId: workspace!.id,
            analysisSessionId: session!.id,
            kind: source.kind as "code" | "context",
            availability: "unavailable" as const,
            unavailableReason: "not configured",
          })),
        );
        const command = await recordCommandRequest(
          db,
          commandRequestSchema.parse({
            version: "command-request-v1",
            workspaceId: workspace!.id,
            analysisSessionId: session!.id,
            attemptId: attempt!.id,
            commandRequestId: crypto.randomUUID(),
            generation: 1,
            command: {
              executable: "git",
              arguments: ["status", "--short"],
              workingDirectory: ".",
            },
            sources,
            network: "none",
            secrets: [],
            limits: commandLimits,
            resultContractVersion: "command-result-v1",
          }),
          "event",
        );
        const row = (await db.select().from(commandExecutions)).find(
          (row) => row.commandId === command.id,
        )!;
        const job = {
          workspaceId: workspace!.id,
          analysisSessionId: session!.id,
          attemptId: attempt!.id,
          commandId: command.id,
          policyDecisionId: row.policyDecisionId,
          operationId: row.operationId,
        };
        const body = (await prepareCommandExecution(db, job))!;
        if (body.version !== "command-execution-v1")
          throw Error("Expected revision-only command");
        return { body, job };
      }
      const old = await execution("old"),
        fresh = await execution("fresh");
      expect((await assessPostgresCutover(db, true)).records).toHaveProperty(
        "requests",
        expect.arrayContaining([
          { id: old.body.command.commandRequestId },
          { id: fresh.body.command.commandRequestId },
        ]),
      );
      const prepare = (await recordCommandSourceDelivery(db, old.job, []))!;
      await mkdir(join(root, "command-state"));
      const token = "t".repeat(32),
        key = Buffer.alloc(32, 7).toString("base64");
      const sourceEffect = vi.fn(async (): Promise<never> => {
        throw Error("unexpected source effect");
      });
      const reconcile = vi.fn(async () => ({
        state: "safe_to_create" as const,
      }));
      const runtime = {
        available: async () => true,
        reconcile,
        recover: vi.fn(async () => null),
        execute: sourceEffect,
        fenceStart: vi.fn(async () => ({ state: "not_started" as const })),
        cancel: vi.fn(async () => ({ state: "not_started" as const })),
      };
      const verifyDecision = vi.fn(
        async (decision: string, operation: string, digest: string) =>
          (await verifyExecutionAuthority(db, decision, operation, digest)) ?? {
            verified: false,
          },
      );
      const options = {
        checkoutRoot: root,
        token,
        logger: false,
        commands: {
          signingKeys: { v1: key },
          runtime,
          verifyDecision,
          sources: {
            prepare: sourceEffect,
            recoverExecution: async () => null,
            fence: sourceEffect,
            cleanup: sourceEffect,
            lock: sourceEffect,
          },
        },
      };
      let app = await createRunnerApp(options);
      await app.close();
      let marker: PodmanContainer | null = null;
      const podman: CommandPodman = {
        identity: async () => ({
          engineKind: "rootless-podman",
          version: "5.8.4",
          runtime: "crun-1.28",
        }),
        image: async () => `sha256:${"b".repeat(64)}`,
        inspect: async () => marker,
        create: async (spec) => {
          marker = podmanContainerFixture(spec);
          marker.Config.Cmd = ["identity"];
          marker.State = {
            Status: "created",
            Running: false,
            OOMKilled: false,
            ExitCode: 0,
          };
          return marker.Id;
        },
        list: async () => [],
        start: sourceEffect,
        remove: sourceEffect,
        control: sourceEffect,
      };
      const boot = await bootstrapCommandPool(
        root,
        {
          poolId: inventory.poolId,
          serviceUid: inventory.serviceUid,
          serviceGid: inventory.serviceGid,
          image: `example/image@sha256:${"b".repeat(64)}`,
        },
        podman,
      );
      const finalized = await finalizeCommandPool(
        root,
        { ...inventory, journalId: boot.journalId, markerId: boot.markerId! },
        podman,
      );
      const assessment = await assessPostgresCutover(db);
      const activation: EngineActivation = {
        version: "command-engine-activation-v1",
        activationId: crypto.randomUUID(),
        storeId: crypto.randomUUID(),
        journalId: boot.journalId,
        poolId: boot.poolId,
        markerId: boot.markerId!,
        engineKind: "rootless-podman",
        serviceUid: boot.serviceUid,
        serviceGid: boot.serviceGid,
        inventoryDigest: finalized.inventoryDigest!,
        assessmentDigest: assessment.digest,
      };
      // Deliberately retain still-running old authority: even inconsistent old Pg
      // history cannot override the finalized Docker binding in this guard test.
      let rechecks = 0;
      const reassess = async () => {
        rechecks++;
        return {
          digest: (await assessPostgresCutover(db)).digest,
          history: [
            {
              ...old.body,
              engineKind: "rootless-docker" as const,
              evidence: "historical" as const,
            },
          ],
        };
      };
      const blocked = await withCommandLock(
        join(root, "command-runtime"),
        "bootstrap",
        async () => {
          const result = activateCommandEngine(root, activation, reassess);
          await delay(20);
          expect(rechecks).toBe(0);
          await database!.pool.query(
            "UPDATE job_outbox SET available_at=available_at+interval '1 second' WHERE id=$1",
            [fresh.job.operationId],
          );
          return { result };
        },
      );
      await expect(blocked.result).rejects.toThrow(
        "command_cutover_assessment_changed",
      );
      activation.assessmentDigest = (await assessPostgresCutover(db)).digest;
      await activateCommandEngine(root, activation, reassess);
      const guard = createEngineGuard(root);
      const post = <
        T extends {
          requestOperationId: string;
          executionOperationId: string;
          policyDecisionId: string;
          commandDigest: string;
        },
      >(
        route: string,
        body: T,
      ) => {
        const raw = JSON.stringify(body);
        return app.inject({
          method: "POST",
          url: route,
          payload: raw,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            ...signCommandRequest(
              { ...body, body: raw, method: "POST", route },
              { keyId: "v1", key },
            ),
          },
        });
      };
      app = await createRunnerApp(options);
      try {
        for (let restart = 0; restart < 2; restart++) {
          expect(
            (await post("/commands/executions", old.body)).statusCode,
          ).toBe(409);
          expect(
            (
              await post(
                `/commands/executions/${old.body.executionOperationId}/prepare`,
                prepare,
              )
            ).statusCode,
          ).toBe(409);
          expect(
            (
              await post(
                `/commands/executions/${old.body.executionOperationId}/prepare/fail`,
                {
                  version: "command-source-failure-v1",
                  requestOperationId: crypto.randomUUID(),
                  executionOperationId: old.body.executionOperationId,
                  policyDecisionId: old.body.policyDecisionId,
                  commandDigest: old.body.commandDigest,
                  executionBodyDigest: commandBodyDigest(
                    JSON.stringify(old.body),
                  ),
                  descriptorDigest: prepare.descriptorDigest,
                  reason: "source_unavailable",
                },
              )
            ).statusCode,
          ).toBe(409);
          expect(
            (
              await post(
                `/commands/executions/${old.body.executionOperationId}/cancel`,
                {
                  version: "command-cancellation-v1",
                  requestOperationId: crypto.randomUUID(),
                  executionOperationId: old.body.executionOperationId,
                  policyDecisionId: old.body.policyDecisionId,
                  commandDigest: old.body.commandDigest,
                },
              )
            ).statusCode,
          ).toBe(409);
          expect(reconcile).not.toHaveBeenCalled();
          expect(verifyDecision).not.toHaveBeenCalled();
          expect(sourceEffect).not.toHaveBeenCalled();
          expect(runtime.cancel).not.toHaveBeenCalled();
          expect(runtime.fenceStart).not.toHaveBeenCalled();
          const signed = new DatabaseSync(
            join(root, "command-state", "operations.sqlite"),
          );
          try {
            await expect(
              guard.admit(signed, old.body, () => {
                throw Error("revocation reached");
              }),
            ).rejects.toThrow("command_engine_operation_conflict");
            expect(
              signed
                .prepare("SELECT id FROM operations WHERE action='revoke'")
                .all(),
            ).toEqual([]);
          } finally {
            signed.close();
          }
          await app.close();
          app = await createRunnerApp(options);
        }
        expect(
          (await post("/commands/executions", fresh.body)).json(),
        ).toMatchObject({ version: "command-preparation-required-v1" });
        await expect(guard.assert(fresh.body)).resolves.toBeUndefined();
        expect(verifyDecision).toHaveBeenCalled();
        const signed = new DatabaseSync(
          join(root, "command-state", "operations.sqlite"),
        );
        const terminal = (body: CommandExecutionRequest) =>
          commandResultSchema.parse({
            version: "command-result-v1",
            executionOperationId: body.executionOperationId,
            commandDigest: body.commandDigest,
            verificationDigest: "a".repeat(64),
            state: "failed",
            reason: "sandbox_setup_failed",
            exitCode: null,
            signal: null,
            limits: commandLimits,
            runtime: {
              kind: "rootless-podman",
              imageDigest: `sha256:${"b".repeat(64)}`,
            },
            stdout: { head: "", tail: "", omittedBytes: 0, artifact: null },
            stderr: { head: "", tail: "", omittedBytes: 0, artifact: null },
            diff: null,
            changedFiles: { complete: false, files: [] },
            cleanup: "completed",
            sourceCleanup: "pending",
            startedAt: "2026-09-08T00:00:00.000Z",
            completedAt: "2026-09-08T00:00:01.000Z",
          });
        const receipt = terminal(fresh.body);
        signed
          .prepare("UPDATE operations SET result=? WHERE id=?")
          .run(JSON.stringify(receipt), fresh.body.requestOperationId);
        signed.exec("UPDATE engine_activations SET state='prepared'");
        signed.close();
        reconcile.mockClear();
        sourceEffect.mockClear();
        await app.close();
        app = await createRunnerApp(options);
        expect((await post("/commands/executions", fresh.body)).json()).toEqual(
          receipt,
        );
        expect(sourceEffect).not.toHaveBeenCalled();
        expect(reconcile).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    } finally {
      await database?.pool.end();
      if (created)
        await admin.pool.query(`DROP DATABASE "${name}" WITH (FORCE)`);
      await admin.pool.end();
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);
