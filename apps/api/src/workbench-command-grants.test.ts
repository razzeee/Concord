import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  bootstrapAdministrator,
  createSession,
  sessionCookieName,
} from "@concord/auth";
import { recordCommandRequest } from "@concord/commands";
import { prepareCommandExecution } from "@concord/commands/execution";
import {
  commandJobSchema,
  commandLimits,
  commandRequestSchema,
} from "@concord/contracts";
import {
  analysisSessionAttempts,
  analysisSessionSources,
  analysisSessions,
  applicationIndexRuns,
  auditEvents,
  createDatabase,
  interactiveThreads,
  jobOutbox,
  migrateDatabase,
  repositoryConnections,
  users,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
} from "@concord/database";
import { createApp } from "./app.js";
import { loadWorkbenchCommandResult } from "./platform-extensions.js";

const execFileAsync = promisify(execFile);
const url = process.env.TEST_DATABASE_URL;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe.skipIf(!url)(
  "Workbench thread-scoped always-allow command grants API",
  () => {
    const encryptionKey = Buffer.alloc(32, 7).toString("base64");
    const database = createDatabase(
      url ?? "postgres://unused@localhost/unused",
    );
    let app: Awaited<ReturnType<typeof createApp>>;
    let tempRoot = "";
    let worktreePath = "";
    let storagePath = "";
    let baseRevision = "";

    const ownerEmail = `grant-owner-${randomUUID()}@example.test`;
    const engineerEmail = `grant-eng-${randomUUID()}@example.test`;
    const viewerEmail = `grant-viewer-${randomUUID()}@example.test`;
    const password = "correct-horse-battery-staple";

    let ownerId = "";
    let engineerId = "";
    let viewerId = "";
    let engineerCookie = "";
    let viewerCookie = "";
    let workspaceId = "";
    let repoId = "";
    let indexRunId = "";
    let threadId = "";

    beforeAll(async () => {
      await migrateDatabase(url!);
      tempRoot = await mkdtemp(join(tmpdir(), "concord-grants-api-"));
      worktreePath = join(tempRoot, "worktree");
      storagePath = join(tempRoot, "storage");
      await execFileAsync("git", ["init", "-b", "main", worktreePath]);
      await execFileAsync("git", [
        "-C",
        worktreePath,
        "config",
        "user.name",
        "Test",
      ]);
      await execFileAsync("git", [
        "-C",
        worktreePath,
        "config",
        "user.email",
        "test@example.test",
      ]);
      await writeFile(join(worktreePath, "README.md"), "# Grants\n", "utf8");
      await execFileAsync("git", ["-C", worktreePath, "add", "README.md"]);
      await execFileAsync("git", ["-C", worktreePath, "commit", "-m", "init"]);
      const { stdout } = await execFileAsync("git", [
        "-C",
        worktreePath,
        "rev-parse",
        "HEAD",
      ]);
      baseRevision = stdout.trim();

      await bootstrapAdministrator(database.db, ownerEmail, password);
      const [owner] = await database.db
        .select()
        .from(users)
        .where(eq(users.email, ownerEmail));
      ownerId = owner!.id;

      const [engineer, viewer] = await database.db
        .insert(users)
        .values([
          {
            name: "Grant Engineer",
            email: engineerEmail,
            passwordHash: owner!.passwordHash,
            isAdministrator: false,
          },
          {
            name: "Grant Viewer",
            email: viewerEmail,
            passwordHash: owner!.passwordHash,
            isAdministrator: false,
          },
        ])
        .returning();
      engineerId = engineer!.id;
      viewerId = viewer!.id;

      const [ws] = await database.db
        .insert(workspaces)
        .values({
          name: "Grants WS",
          slug: `grants-${randomUUID().slice(0, 8)}`,
          capabilities: ["core"],
        })
        .returning();
      workspaceId = ws!.id;

      await database.db.insert(workspaceMemberships).values([
        { workspaceId, userId: ownerId, roles: ["admin"] },
        { workspaceId, userId: engineerId, roles: ["engineer"] },
        { workspaceId, userId: viewerId, roles: ["viewer"] },
      ]);

      const [repo] = await database.db
        .insert(repositoryConnections)
        .values({
          workspaceId,
          kind: "primary_application",
          url: "http://forgejo.test/org/app.git",
          ref: "main",
          status: "current",
        })
        .returning();
      repoId = repo!.id;

      const [run] = await database.db
        .insert(applicationIndexRuns)
        .values({
          workspaceId,
          connectionId: repoId,
          revision: baseRevision,
          sourceUrl: "https://example.test/app",
          sourceRef: "main",
          jobId: `grant-index-${randomUUID().slice(0, 8)}`,
        })
        .returning();
      indexRunId = run!.id;

      const [profile] = await database.db
        .insert(workspaceAgentProfiles)
        .values({
          workspaceId,
          createdByUserId: ownerId,
          scope: "workspace_bot",
          name: "Grants Bot",
          provider: "openai-compatible",
          model: "gpt-4o-mini",
          baseUrl: "http://127.0.0.1:1/v1",
        })
        .returning();

      const [thread] = await database.db
        .insert(interactiveThreads)
        .values({
          workspaceId,
          number: 1,
          createdByUserId: ownerId,
          agentProfileId: profile!.id,
          title: "Grants Thread",
          branch: "main",
          baseBranch: "main",
          baseRevision,
          worktreePath,
          storagePath,
          permissionMode: "supervised",
        })
        .returning();
      threadId = thread!.id;

      const engSession = await createSession(database.db, engineerId);
      engineerCookie = `${sessionCookieName}=${engSession.token}`;
      const viewSession = await createSession(database.db, viewerId);
      viewerCookie = `${sessionCookieName}=${viewSession.token}`;

      app = await createApp({
        databaseUrl: url!,
        webOrigin: "http://web.test",
        publicApiUrl: "https://api.test",
        cookieSecure: false,
        repositoryEncryptionKey: encryptionKey,
      });
    });

    afterAll(async () => {
      if (app) await app.close();
      await database.pool.end();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    });

    async function submitWorkbenchCommand(
      tag: string,
      command: {
        executable: string;
        arguments: string[];
        workingDirectory: string;
      },
    ) {
      const sessionId = randomUUID();
      const attemptId = randomUUID();
      await database.db.insert(analysisSessions).values({
        id: sessionId,
        workspaceId,
        requestedByUserId: ownerId,
        operationId: randomUUID(),
        origin: { kind: "task", taskId: `workbench:${threadId}` },
        instruction: `Command ${tag}`,
        capabilities: ["core"],
        status: "running",
        attemptCount: 1,
        executionProvenance: {
          agent: "pi-durable",
          adapter: "test",
          provider: "fixture",
          model: "fixture",
        },
      });
      await database.db.insert(analysisSessionAttempts).values({
        id: attemptId,
        workspaceId,
        analysisSessionId: sessionId,
        attemptNumber: 1,
        operationId: randomUUID(),
        status: "running",
      });
      await database.db.insert(analysisSessionSources).values([
        {
          workspaceId,
          analysisSessionId: sessionId,
          kind: "context",
          availability: "unavailable",
          unavailableReason: "not_connected",
        },
        {
          workspaceId,
          analysisSessionId: sessionId,
          kind: "code",
          availability: "available",
          connectionId: repoId,
          sourceGeneration: 1,
          applicationIndexRunId: indexRunId,
          revision: baseRevision,
        },
      ]);

      const reviewDiff = "-a\n+b\n";
      const capture = {
        threadId,
        baseBytes: 1,
        worktreeBytes: 1,
        baseChecksum: sha256("a"),
        worktreeChecksum: sha256("b"),
        reviewDiffChecksum: sha256(reviewDiff),
        reviewDiff,
      };

      const request = commandRequestSchema.parse({
        version: "command-request-v1",
        workspaceId,
        analysisSessionId: sessionId,
        attemptId,
        commandRequestId: randomUUID(),
        generation: 1,
        command,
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
            connectionId: repoId,
            sourceGeneration: 1,
            snapshotId: indexRunId,
            revision: baseRevision,
          },
        ],
        network: "none",
        secrets: [],
        limits: commandLimits,
        resultContractVersion: "command-result-v1",
      });

      const recorded = await recordCommandRequest(
        database.db,
        request,
        `workbench:${threadId}:${tag}`,
        capture,
      );
      return { sessionId, recorded };
    }

    test("creates, exposes, auto-approves, respects deny, and revokes thread command grants over HTTP", async () => {
      const first = await submitWorkbenchCommand("pnpm-test-1", {
        executable: "pnpm",
        arguments: ["test"],
        workingDirectory: ".",
      });
      expect(first.recorded.status).toBe("waiting_for_approval");

      const beforeRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { cookie: engineerCookie },
      });
      expect(beforeRes.statusCode).toBe(200);
      expect(beforeRes.json().commandGrants).toEqual([]);

      const approveRes = await app.inject({
        method: "POST",
        url: `/api/workspaces/${workspaceId}/analysis-sessions/${first.sessionId}/commands/${first.recorded.id}/approve`,
        headers: {
          cookie: engineerCookie,
          origin: "http://web.test",
        },
        payload: {
          expectedDigest: first.recorded.digest,
          alwaysAllow: true,
        },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().review).toMatchObject({
        outcome: "approved",
        reviewerUserId: engineerId,
      });

      const afterGrantRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { cookie: engineerCookie },
      });
      expect(afterGrantRes.statusCode).toBe(200);
      const grants = afterGrantRes.json().commandGrants;
      expect(grants).toHaveLength(1);
      expect(grants[0]).toMatchObject({
        threadId,
        executable: "pnpm",
        commandPrefix: ["test"],
        commandPattern: "pnpm test",
        grantedBy: {
          id: engineerId,
          name: "Grant Engineer",
          email: engineerEmail,
        },
      });
      const grantId = grants[0].id as string;

      const second = await submitWorkbenchCommand("pnpm-test-2", {
        executable: "pnpm",
        arguments: ["test", "--run"],
        workingDirectory: ".",
      });
      expect(second.recorded.status).toBe("execution_queued");
      const queued = await database.db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.queue, "command-execute"));
      const job = commandJobSchema.parse(
        queued.find(({ payload }) => payload.commandId === second.recorded.id)
          ?.payload,
      );
      await prepareCommandExecution(database.db, job, {
        workbenchUnavailable: true,
      });
      expect(
        await loadWorkbenchCommandResult(database.db, second.recorded.id),
      ).toEqual({
        commandId: second.recorded.id,
        status: "failed",
        note: "Auto-approved (Always allow: pnpm test)",
        reason:
          "Workbench command execution is unavailable. The command did not run.",
      });

      const denied = await submitWorkbenchCommand("denied-curl", {
        executable: "curl",
        arguments: ["https://example.com"],
        workingDirectory: ".",
      });
      expect(denied.recorded.status).toBe("policy_denied");

      const viewerRevoke = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { cookie: viewerCookie },
      });
      expect(viewerRevoke.statusCode).toBe(403);

      const revokeRes = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { cookie: engineerCookie },
      });
      expect(revokeRes.statusCode).toBe(204);

      const revokeAgain = await app.inject({
        method: "DELETE",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}/command-grants/${grantId}`,
        headers: { cookie: engineerCookie },
      });
      expect(revokeAgain.statusCode).toBe(404);

      const afterRevokeRes = await app.inject({
        method: "GET",
        url: `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`,
        headers: { cookie: engineerCookie },
      });
      expect(afterRevokeRes.statusCode).toBe(200);
      expect(afterRevokeRes.json().commandGrants).toEqual([]);

      const third = await submitWorkbenchCommand("pnpm-test-3", {
        executable: "pnpm",
        arguments: ["test"],
        workingDirectory: ".",
      });
      expect(third.recorded.status).toBe("waiting_for_approval");

      const audits = await database.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, workspaceId),
            eq(auditEvents.targetId, grantId),
          ),
        );
      expect(audits.map((a) => a.action).sort()).toEqual([
        "command_grant.created",
        "command_grant.revoked",
      ]);
    });
  },
);
