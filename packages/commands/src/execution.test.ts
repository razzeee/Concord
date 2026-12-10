import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  analysisSessionAttempts,
  analysisSessionSources,
  analysisSessions,
  commandExecutions,
  commandSourceTargets,
  commandSourceDeliveries,
  createDatabase,
  migrateDatabase,
  users,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { commandLimits, commandRequestSchema } from "@concord/contracts";
import { recordCommandRequest } from "./index.js";
import {
  prepareCommandExecution,
  verifyExecutionAuthority,
  verifyCommandPreparationAuthority,
} from "./execution.js";
import {
  recordCommandSourceDelivery,
  failCommandSources,
} from "./source-preparation.js";
import { commandBodyDigest } from "./protocol.js";

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)("command execution authority", () => {
  const database = createDatabase(
    url ?? "postgres://unused:unused@localhost:1/unused",
  );
  beforeAll(() => migrateDatabase(url!));
  afterAll(() => database.pool.end());
  beforeEach(() =>
    database.db.execute(
      sql`truncate users, workspaces, job_outbox, audit_events restart identity cascade`,
    ),
  );
  test("start commits exact signed authority before verification and rejects altered bodies", async () => {
    const [user] = await database.db
      .insert(users)
      .values({
        email: "execute@example.com",
        name: "Execute",
        passwordHash: "unused",
      })
      .returning();
    const [workspace] = await database.db
      .insert(workspaces)
      .values({ name: "Execute", slug: "execute" })
      .returning();
    await database.db.insert(workspaceMemberships).values({
      workspaceId: workspace!.id,
      userId: user!.id,
      roles: ["admin"],
    });
    const [session] = await database.db
      .insert(analysisSessions)
      .values({
        workspaceId: workspace!.id,
        requestedByUserId: user!.id,
        operationId: crypto.randomUUID(),
        origin: { kind: "task", taskId: "test" },
        instruction: "Test",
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
    const [attempt] = await database.db
      .insert(analysisSessionAttempts)
      .values({
        workspaceId: workspace!.id,
        analysisSessionId: session!.id,
        attemptNumber: 1,
        operationId: crypto.randomUUID(),
        status: "running",
      })
      .returning();
    const sources = ["context", "code"].map((kind) => ({
      kind,
      availability: "unavailable",
      connectionId: null,
      sourceGeneration: null,
      snapshotId: null,
      revision: null,
    }));
    await database.db.insert(analysisSessionSources).values(
      sources.map((source) => ({
        workspaceId: workspace!.id,
        analysisSessionId: session!.id,
        kind: source.kind as "context" | "code",
        availability: "unavailable" as const,
        unavailableReason: "not configured",
      })),
    );
    const command = await recordCommandRequest(
      database.db,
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
    const [execution] = await database.db.select().from(commandExecutions);
    const job = {
      workspaceId: workspace!.id,
      analysisSessionId: session!.id,
      attemptId: attempt!.id,
      commandId: command.id,
      policyDecisionId: execution!.policyDecisionId,
      operationId: execution!.operationId,
    };
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        "a".repeat(64),
      ),
    ).toBeNull();
    const body = await prepareCommandExecution(database.db, job);
    expect(body).toMatchObject({
      commandDigest: command.digest,
      executionOperationId: job.operationId,
    });
    const [target] = await database.db.select().from(commandSourceTargets);
    expect(target).toMatchObject({
      executionOperationId: job.operationId,
      state: "pending",
      attempts: 0,
      attemptLimit: 3,
      descriptor: { sources },
    });
    expect(target!.deadlineAt.getTime() - target!.createdAt.getTime()).toBe(
      900_000,
    );
    const [started] = await database.db.select().from(commandExecutions);
    expect(target!.deadlineAt.getTime()).toBe(
      started!.startedAt!.getTime() + 900_000,
    );
    await expect(
      database.db.update(commandSourceTargets).set({
        descriptor: {
          ...target!.descriptor,
          workspaceId: crypto.randomUUID(),
        },
      }),
    ).rejects.toThrow();
    await expect(
      database.db
        .update(commandSourceTargets)
        .set({ activeDeliveryId: crypto.randomUUID() }),
    ).rejects.toThrow();
    await expect(
      database.db.insert(commandSourceDeliveries).values({
        requestOperationId: crypto.randomUUID(),
        workspaceId: crypto.randomUUID(),
        executionOperationId: job.operationId,
        descriptorDigest: target!.descriptorDigest,
        bodyDigest: "e".repeat(64),
        action: "prepare",
      }),
    ).rejects.toThrow();
    const digest = commandBodyDigest(JSON.stringify(body));
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        digest,
      ),
    ).toMatchObject({ verified: true });
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        "a".repeat(64),
      ),
    ).toBeNull();
    expect(await prepareCommandExecution(database.db, job)).toEqual(body);
    const delivery = await recordCommandSourceDelivery(database.db, job, []);
    expect(delivery).not.toBeNull();
    const verification = {
      requestOperationId: delivery!.requestOperationId,
      executionOperationId: job.operationId,
      policyDecisionId: job.policyDecisionId,
      commandDigest: command.digest,
      executionBodyDigest: digest,
      descriptorDigest: target!.descriptorDigest,
      preparationBodyDigest: commandBodyDigest(JSON.stringify(delivery)),
    };
    expect(
      await verifyCommandPreparationAuthority(
        database.db,
        job.policyDecisionId,
        verification,
      ),
    ).toMatchObject({ verified: true });
    expect(
      await verifyCommandPreparationAuthority(
        database.db,
        job.policyDecisionId,
        { ...verification, descriptorDigest: "f".repeat(64) },
      ),
    ).toBeNull();
    expect(
      await failCommandSources(database.db, job, "source_deadline_exceeded"),
    ).toBeNull();
    expect(
      await failCommandSources(database.db, job, "source_attempts_exhausted"),
    ).toBeNull();
    const failure = await failCommandSources(
      database.db,
      job,
      "source_unavailable",
    );
    expect(failure).toMatchObject({ reason: "source_unavailable" });
    expect(
      await verifyCommandPreparationAuthority(
        database.db,
        job.policyDecisionId,
        verification,
      ),
    ).toBeNull();
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        digest,
      ),
    ).toBeNull();
    await database.db
      .update(analysisSessions)
      .set({
        cancellationRequestedAt: new Date(),
        cancellationRequestedByUserId: user!.id,
      })
      .where(eq(analysisSessions.id, session!.id));
    expect(
      await verifyExecutionAuthority(
        database.db,
        job.policyDecisionId,
        job.operationId,
        digest,
      ),
    ).toBeNull();
  });
});
