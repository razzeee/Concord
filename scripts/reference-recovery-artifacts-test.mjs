import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { captureWorktreeArchive } from "../apps/api/dist/interactive-workbench.js";
import {
  createCommandArtifactStore,
  readWorkbenchCapture,
  retainWorkbenchCapture,
} from "../packages/commands/dist/artifact-store.js";
import { recordCommandRequest } from "../packages/commands/dist/index.js";
import {
  commandLimits,
  commandRequestSchema,
} from "../packages/contracts/dist/index.js";
import {
  analysisSessions,
  analysisSessionAttempts,
  commandRequests,
  createDatabase,
  interactiveThreads,
  workspaceAgentProfiles,
} from "../packages/database/dist/index.js";
import { readPenpotSnapshotDocument } from "../packages/penpot/dist/design-context.js";

const [mode, directory] = process.argv.slice(2);
const { db, pool } = createDatabase();
const store = createCommandArtifactStore();
try {
  const {
    rows: [snapshot],
  } = await pool.query(`
    select s.document_key as "documentKey", s.document_checksum as "documentChecksum", s.document_bytes as "documentBytes"
    from penpot_snapshots s join story_design_links l on l.pinned_snapshot_id = s.id
    where l.story_artifact_id = 'refunds'`);
  const document = await readFile(join(directory, "design.json"));
  if (mode === "seed") {
    const target = join(process.env.CONCORD_ARTIFACT_DIR, snapshot.documentKey);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, document);

    const [session] = await db.select().from(analysisSessions);
    const [attempt] = await db
      .insert(analysisSessionAttempts)
      .values({
        workspaceId: session.workspaceId,
        analysisSessionId: session.id,
        attemptNumber: 1,
        operationId: randomUUID(),
        status: "running",
      })
      .returning();
    const sources = await db.query.analysisSessionSources.findMany({
      where: (source, { eq }) => eq(source.analysisSessionId, session.id),
    });
    const request = commandRequestSchema.parse({
      version: "command-request-v1",
      workspaceId: session.workspaceId,
      analysisSessionId: session.id,
      commandRequestId: randomUUID(),
      attemptId: attempt.id,
      generation: 1,
      command: {
        executable: "git",
        arguments: ["status"],
        workingDirectory: ".",
      },
      sources: sources.map((source) => ({
        kind: source.kind,
        availability: source.availability,
        connectionId: source.connectionId,
        sourceGeneration: source.sourceGeneration,
        revision: source.revision,
        snapshotId: source.contextIndexRunId ?? source.applicationIndexRunId,
      })),
      network: "none",
      secrets: [],
      limits: commandLimits,
      resultContractVersion: "command-result-v1",
    });
    const worktreePath = join(directory, "upstream");
    await writeFile(
      join(worktreePath, "review-note.txt"),
      "Uncommitted recovery fixture\n",
    );
    const baseRevision = request.sources.find(
      (source) => source.kind === "code",
    ).revision;
    const { base, worktree, reviewDiff } = await captureWorktreeArchive(
      worktreePath,
      baseRevision,
    );
    const owner = {
      workspaceId: session.workspaceId,
      createdByUserId: session.requestedByUserId,
    };
    const [profile] = await db
      .insert(workspaceAgentProfiles)
      .values({
        ...owner,
        scope: "workspace_bot",
        name: "Recovery",
        provider: "fixture",
        model: "fixture",
      })
      .returning();
    const [thread] = await db
      .insert(interactiveThreads)
      .values({
        ...owner,
        agentProfileId: profile.id,
        title: "Recovery",
        branch: "main",
        worktreePath,
        storagePath: directory,
        baseRevision,
      })
      .returning();
    const capture = await retainWorkbenchCapture(
      store,
      request,
      thread.id,
      session.requestedByUserId,
      base,
      worktree,
      reviewDiff,
    );
    await recordCommandRequest(db, request, "recovery", capture);
    console.log(
      "Capture",
      thread.id,
      request.commandRequestId,
      snapshot.documentKey,
    );
    await writeFile(join(directory, "original-base"), base);
    await writeFile(join(directory, "original-worktree"), worktree);
  } else {
    assert.equal(
      snapshot.documentChecksum,
      createHash("sha256").update(document).digest("hex"),
    );
    assert.deepEqual(
      await readPenpotSnapshotDocument(snapshot),
      JSON.parse(document),
    );
    const [command] = await db.select().from(commandRequests);
    const { base, worktree } = await readWorkbenchCapture(store, {
      command: command.request,
      requestedByUserId: command.requestedByUserId,
      commandDigest: command.digest,
      capture: command.workbenchCapture,
    });
    assert.deepEqual(base, await readFile(join(directory, "original-base")));
    assert.deepEqual(
      worktree,
      await readFile(join(directory, "original-worktree")),
    );
    console.log(
      "PASS: restored story mapping and command request resolve their original artifact bytes.",
    );
  }
} finally {
  await pool.end();
}
