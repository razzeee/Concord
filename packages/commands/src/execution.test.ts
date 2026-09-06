import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { analysisSessionAttempts, analysisSessionSources, analysisSessions, commandExecutions, createDatabase, migrateDatabase, users, workspaceMemberships, workspaces } from "@concord/database";
import { commandLimits, commandRequestSchema } from "@concord/contracts";
import { recordCommandRequest } from "./index.js";
import { prepareCommandExecution, verifyExecutionAuthority } from "./execution.js";
import { commandBodyDigest } from "./protocol.js";

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)("command execution authority", () => {
  const database = createDatabase(url ?? "postgres://unused:unused@localhost:1/unused");
  beforeAll(() => migrateDatabase(url!));
  afterAll(() => database.pool.end());
  beforeEach(() => database.db.execute(sql`truncate users, workspaces, job_outbox, audit_events restart identity cascade`));
  test("start commits exact signed authority before verification and rejects altered bodies", async () => {
    const [user] = await database.db.insert(users).values({ email: "execute@example.com", name: "Execute", passwordHash: "unused" }).returning();
    const [workspace] = await database.db.insert(workspaces).values({ name: "Execute", slug: "execute" }).returning();
    await database.db.insert(workspaceMemberships).values({ workspaceId: workspace!.id, userId: user!.id, role: "owner" });
    const [session] = await database.db.insert(analysisSessions).values({ workspaceId: workspace!.id, requestedByUserId: user!.id, operationId: crypto.randomUUID(), origin: { kind: "task", taskId: "test" }, instruction: "Test", capabilities: ["core"], status: "running", attemptCount: 1, executionProvenance: { agent: "a", adapter: "a", model: "a", provider: "a" } }).returning();
    const [attempt] = await database.db.insert(analysisSessionAttempts).values({ workspaceId: workspace!.id, analysisSessionId: session!.id, attemptNumber: 1, operationId: crypto.randomUUID(), status: "running" }).returning();
    const sources = ["context", "code"].map((kind) => ({ kind, availability: "unavailable", connectionId: null, sourceGeneration: null, snapshotId: null, revision: null }));
    await database.db.insert(analysisSessionSources).values(sources.map((source) => ({ workspaceId: workspace!.id, analysisSessionId: session!.id, kind: source.kind as "context" | "code", availability: "unavailable" as const, unavailableReason: "not configured" })));
    const command = await recordCommandRequest(database.db, commandRequestSchema.parse({ version: "command-request-v1", workspaceId: workspace!.id, analysisSessionId: session!.id, attemptId: attempt!.id, commandRequestId: crypto.randomUUID(), generation: 1, command: { executable: "git", arguments: ["status", "--short"], workingDirectory: "." }, sources, network: "none", secrets: [], limits: commandLimits, resultContractVersion: "command-result-v1" }), "event");
    const [execution] = await database.db.select().from(commandExecutions);
    const job = { workspaceId: workspace!.id, analysisSessionId: session!.id, attemptId: attempt!.id, commandId: command.id, policyDecisionId: execution!.policyDecisionId, operationId: execution!.operationId };
    expect(await verifyExecutionAuthority(database.db, job.policyDecisionId, job.operationId, "a".repeat(64))).toBeNull();
    const body = await prepareCommandExecution(database.db, job);
    expect(body).toMatchObject({ commandDigest: command.digest, executionOperationId: job.operationId });
    const digest = commandBodyDigest(JSON.stringify(body));
    expect(await verifyExecutionAuthority(database.db, job.policyDecisionId, job.operationId, digest)).toMatchObject({ verified: true });
    expect(await verifyExecutionAuthority(database.db, job.policyDecisionId, job.operationId, "a".repeat(64))).toBeNull();
    expect(await prepareCommandExecution(database.db, job)).toEqual(body);
    await database.db.update(analysisSessions).set({ cancellationRequestedAt: new Date(), cancellationRequestedByUserId: user!.id }).where(eq(analysisSessions.id, session!.id));
    expect(await verifyExecutionAuthority(database.db, job.policyDecisionId, job.operationId, digest)).toBeNull();
  });
});
