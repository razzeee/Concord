import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { and, arrayContained, eq, or } from "drizzle-orm";
import { generateModelText } from "@concord/agents/pi-durable";
import { recordAudit } from "@concord/audit";
import {
  contextIndexRuns,
  indexedContextArtifacts,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  recordProfileUsage,
  repositoryConnections,
  storyDesignLinks,
  workspaceAgentProfiles,
  type createDatabase,
} from "@concord/database";
import { decryptRepositoryCredential } from "@concord/git";
import {
  PenpotAuthoringError,
  preparePenpotBoardRpc,
  createPenpotProvider,
  sanitizeDesignBoard,
  type DesignBoard,
} from "@concord/penpot";
import {
  storyDesignLinkForArtifact,
  loadWorkspaceDesignContext,
} from "@concord/penpot/design-context";
import type { Capability, StoryMockupRequest } from "@concord/contracts";
import { getWorkspacePrompt } from "./workspace-prompts.js";

type Database = ReturnType<typeof createDatabase>["db"];

export interface StoryMockupInput extends StoryMockupRequest {
  workspaceId: string;
  user: { id: string; email: string; name: string };
  requestId: string;
  storyArtifactId: string;
  capabilities: Capability[];
  encryptionKey: string;
  loadDesignGuidance: (
    workspaceId: string,
    revision: string,
    connectionId: string,
  ) => Promise<string>;
}

export interface StoryMockupResult {
  resultId: string;
  boardWriteConfirmed: boolean;
  boardId: string;
  boardName: string;
  fileId: string;
  pageId: string;
  sourceId: string;
  snapshotId: string | null;
  linkId: string | null;
  sourceUrl: string;
  shapeCount: number;
  board: DesignBoard;
  generator: {
    mode: "explicit" | "ai" | "wireframe";
    provider?: string;
    model?: string;
  };
}

function buildMockupPrompt(input: {
  leadPrompt: string;
  guidance: string;
  storyTitle: string;
  storyPath: string;
  storyMarkdown: string;
  instruction?: string | undefined;
  existingDesignSummary?: string | undefined;
}): string {
  const parts = [
    input.leadPrompt,
    ...(input.guidance ? [input.guidance] : []),
    "Return ONLY valid JSON (no markdown fences, no commentary) matching this exact schema:",
    JSON.stringify({
      name: "Short descriptive board name (e.g. 'Rubix Cube - Main Game View')",
      width: 1200,
      height: 800,
      fill: "#f8fafc",
      elements: [
        {
          kind: "rectangle",
          name: "Top Nav",
          x: 0,
          y: 0,
          width: 1200,
          height: 64,
          fill: "#0f172a",
          borderRadius: 0,
        },
        {
          kind: "text",
          name: "App Title",
          x: 24,
          y: 20,
          width: 320,
          height: 28,
          fill: "#ffffff",
          text: "App Name",
          fontSize: 20,
          fontWeight: "700",
        },
        {
          kind: "rectangle",
          name: "Primary Card",
          x: 40,
          y: 96,
          width: 720,
          height: 520,
          fill: "#ffffff",
          borderRadius: 12,
          stroke: "#e2e8f0",
          strokeWidth: 1,
        },
        {
          kind: "rectangle",
          name: "Primary CTA",
          x: 792,
          y: 96,
          width: 180,
          height: 44,
          fill: "#2563eb",
          borderRadius: 8,
        },
        {
          kind: "text",
          name: "CTA Label",
          x: 816,
          y: 108,
          width: 132,
          height: 20,
          fill: "#ffffff",
          text: "Start Game",
          fontSize: 14,
          fontWeight: "600",
        },
      ],
    }),
    "",
    "Design rules:",
    "- Use 12–45 elements to create a clean, visually polished, realistic UI mockup with clear hierarchy (header, main content/canvas, controls/sidebar, buttons, status pills, labels).",
    '- Only use `kind: "rectangle"` and `kind: "text"`. All `x, y` are relative to the board top-left (0, 0). Keep every element strictly inside `0 <= x`, `x + width <= board.width`, `0 <= y`, `y + height <= board.height`.',
    "- Use 6-digit hex colors (`#rrggbb`). Ensure strong contrast between text and its background rectangle.",
    "- Order elements back-to-front (background cards/panels first, then inner controls, then text labels on top).",
    "- Do NOT overlap text labels with each other.",
    "",
    `Story title: ${input.storyTitle}`,
    `Story path: ${input.storyPath}`,
    "Story specification:",
    input.storyMarkdown.slice(0, 6000),
  ];

  if (input.existingDesignSummary) {
    parts.push(
      "",
      "Existing Penpot workspace design context (for consistency or iteration):",
      input.existingDesignSummary.slice(0, 3000),
    );
  }
  if (input.instruction?.trim()) {
    parts.push("", `User iteration instruction: ${input.instruction.trim()}`);
  }
  parts.push("", "Respond with the raw JSON object only.");
  return parts.join("\n");
}

export function parseBoardJsonFromModelOutput(
  rawText: string,
  fallbackName: string,
): DesignBoard {
  const trimmed = rawText.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("mockup_json_not_found");
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
  return sanitizeDesignBoard(parsed, fallbackName);
}

export function buildFallbackWireframeBoard(
  storyTitle: string,
  storyMarkdown: string,
  instruction?: string,
): DesignBoard {
  const title = storyTitle.trim() || "Story Mockup";
  const bullets = storyMarkdown
    .split("\n")
    .map((line) => line.replace(/^[-*#>\d.\s]+/, "").trim())
    .filter((line) => line.length > 4 && line.length < 120)
    .slice(0, 5);

  const elements: DesignBoard["elements"] = [
    {
      kind: "rectangle",
      name: "Header Bar",
      x: 0,
      y: 0,
      width: 1200,
      height: 64,
      fill: "#0f172a",
    },
    {
      kind: "text",
      name: "Header Title",
      x: 28,
      y: 18,
      width: 640,
      height: 28,
      fill: "#ffffff",
      text: title,
      fontSize: 20,
      fontWeight: "700",
    },
    {
      kind: "rectangle",
      name: "Primary Action",
      x: 1020,
      y: 14,
      width: 152,
      height: 36,
      fill: "#2563eb",
      borderRadius: 8,
    },
    {
      kind: "text",
      name: "Primary Action Label",
      x: 1044,
      y: 23,
      width: 108,
      height: 20,
      fill: "#ffffff",
      text: "Primary Action",
      fontSize: 14,
      fontWeight: "600",
    },
    {
      kind: "rectangle",
      name: "Main Workspace Card",
      x: 32,
      y: 96,
      width: 760,
      height: 660,
      fill: "#ffffff",
      borderRadius: 12,
      stroke: "#e2e8f0",
      strokeWidth: 1,
    },
    {
      kind: "text",
      name: "Main Section Heading",
      x: 56,
      y: 120,
      width: 420,
      height: 28,
      fill: "#0f172a",
      text: title,
      fontSize: 18,
      fontWeight: "700",
    },
    {
      kind: "rectangle",
      name: "Interactive Canvas",
      x: 56,
      y: 164,
      width: 712,
      height: 420,
      fill: "#f1f5f9",
      borderRadius: 10,
      stroke: "#cbd5e1",
      strokeWidth: 1,
    },
    {
      kind: "text",
      name: "Canvas Placeholder",
      x: 240,
      y: 360,
      width: 344,
      height: 24,
      fill: "#475569",
      text: instruction?.trim()
        ? instruction.trim().slice(0, 64)
        : "Primary interactive view",
      fontSize: 16,
      fontWeight: "600",
    },
    {
      kind: "rectangle",
      name: "Sidebar Card",
      x: 820,
      y: 96,
      width: 348,
      height: 660,
      fill: "#ffffff",
      borderRadius: 12,
      stroke: "#e2e8f0",
      strokeWidth: 1,
    },
    {
      kind: "text",
      name: "Sidebar Heading",
      x: 844,
      y: 120,
      width: 280,
      height: 24,
      fill: "#0f172a",
      text: "Story Requirements",
      fontSize: 16,
      fontWeight: "700",
    },
  ];

  bullets.forEach((line, idx) => {
    const y = 164 + idx * 72;
    elements.push(
      {
        kind: "rectangle",
        name: `Requirement ${idx + 1}`,
        x: 844,
        y,
        width: 300,
        height: 56,
        fill: "#f8fafc",
        borderRadius: 8,
        stroke: "#e2e8f0",
        strokeWidth: 1,
      },
      {
        kind: "text",
        name: `Requirement Text ${idx + 1}`,
        x: 856,
        y: y + 16,
        width: 276,
        height: 24,
        fill: "#334155",
        text: line.slice(0, 52),
        fontSize: 13,
        fontWeight: "400",
      },
    );
  });

  return sanitizeDesignBoard(
    {
      name: `${title} Mockup`,
      width: 1200,
      height: 800,
      fill: "#f8fafc",
      elements,
    },
    `${title} Mockup`,
  );
}

async function savePenpotDocumentLocally(
  key: string,
  document: string,
): Promise<void> {
  const rootDir = resolve(
    (process.env.CONCORD_ARTIFACT_DIR ?? "/var/lib/concord-artifacts").trim(),
  );
  const targetPath = resolve(rootDir, key.replace(/^\/+/, ""));
  if (!targetPath.startsWith(`${rootDir}${sep}`))
    throw new Error("Invalid snapshot path");
  await mkdir(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, document, "utf8");
    await rename(tmpPath, targetPath);
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {});
  }
}

async function syncPenpotSourceSnapshotNow(
  db: Transaction,
  connection: typeof penpotConnections.$inferSelect,
  source: typeof penpotSources.$inferSelect,
  token: string,
): Promise<{
  snapshotId: string;
  objects: Array<{ id: string; kind: string; name: string; sourceUrl: string }>;
}> {
  const provider = createPenpotProvider(connection.baseUrl, token);
  const snapshot = await provider.readFile(source.fileId);
  const sourceRevision = JSON.stringify([
    snapshot.revision,
    snapshot.version,
    snapshot.sourceModifiedAt,
    snapshot.name,
  ]);
  const document = JSON.stringify(snapshot.document);
  const documentChecksum = createHash("sha256").update(document).digest("hex");
  const documentKey = `penpot/${connection.workspaceId}/${source.id}/${documentChecksum}.json`;

  await savePenpotDocumentLocally(documentKey, document);

  const [existing] = await db
    .select()
    .from(penpotSnapshots)
    .where(
      and(
        eq(penpotSnapshots.sourceId, source.id),
        eq(penpotSnapshots.sourceGeneration, connection.sourceGeneration),
        eq(penpotSnapshots.sourceRevision, sourceRevision),
      ),
    )
    .limit(1);

  if (existing && existing.checksum !== snapshot.checksum)
    throw new Error("penpot_revision_conflict");
  const row =
    existing ??
    (
      await db
        .insert(penpotSnapshots)
        .values({
          sourceId: source.id,
          sourceGeneration: connection.sourceGeneration,
          sourceRevision,
          externalSnapshotId: null,
          checksum: snapshot.checksum,
          sourceUrl: snapshot.sourceUrl,
          sourceModifiedAt: new Date(snapshot.sourceModifiedAt),
          objects: snapshot.objects,
          documentKey,
          documentChecksum,
          documentBytes: Buffer.byteLength(document),
        })
        .returning()
    )[0]!;

  await db
    .update(penpotSources)
    .set({
      name: snapshot.name,
      status: "current",
      errorCode: null,
      sourceUrl: snapshot.sourceUrl,
      currentSnapshotId: row.id,
      synchronizedAt: new Date(),
    })
    .where(eq(penpotSources.id, source.id));

  return {
    snapshotId: row.id,
    objects: snapshot.objects,
  };
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function pinnedArtifact(
  db: Database | Transaction,
  input: Pick<
    StoryMockupInput,
    "workspaceId" | "artifactRevision" | "storyArtifactId" | "capabilities"
  >,
) {
  return db
    .select({
      title: indexedContextArtifacts.title,
      path: indexedContextArtifacts.path,
      markdown: indexedContextArtifacts.markdown,
      stableId: indexedContextArtifacts.stableId,
      connectionId: contextIndexRuns.connectionId,
    })
    .from(indexedContextArtifacts)
    .innerJoin(
      contextIndexRuns,
      eq(indexedContextArtifacts.runId, contextIndexRuns.id),
    )
    .innerJoin(
      repositoryConnections,
      eq(repositoryConnections.id, contextIndexRuns.connectionId),
    )
    .where(
      and(
        eq(contextIndexRuns.workspaceId, input.workspaceId),
        eq(contextIndexRuns.current, true),
        eq(contextIndexRuns.revision, input.artifactRevision),
        eq(repositoryConnections.currentRevision, input.artifactRevision),
        eq(repositoryConnections.status, "current"),
        eq(indexedContextArtifacts.authoritative, true),
        arrayContained(
          indexedContextArtifacts.capabilities,
          input.capabilities,
        ),
        or(
          eq(indexedContextArtifacts.stableId, input.storyArtifactId),
          eq(indexedContextArtifacts.path, input.storyArtifactId),
        ),
      ),
    )
    .limit(1)
    .for("share");
}

export function hasObsoleteMockupReceipt(
  links: Pick<typeof storyDesignLinks.$inferSelect, "mockupSourceGeneration">[],
  sourceGeneration: number,
) {
  return links.some(
    (link) =>
      link.mockupSourceGeneration !== null &&
      link.mockupSourceGeneration !== sourceGeneration,
  );
}

export async function lockedPenpotDestination(
  tx: Transaction,
  workspaceId: string,
  sourceId: string,
) {
  const [connection] = await tx
    .select({ connection: penpotConnections })
    .from(penpotSources)
    .innerJoin(
      penpotConnections,
      eq(penpotSources.connectionId, penpotConnections.id),
    )
    .where(
      and(
        eq(penpotConnections.workspaceId, workspaceId),
        eq(penpotConnections.status, "current"),
        eq(penpotSources.id, sourceId),
      ),
    )
    .for("update", { of: penpotConnections });
  if (!connection) return;
  const [source] = await tx
    .select()
    .from(penpotSources)
    .where(
      and(
        eq(penpotSources.id, sourceId),
        eq(penpotSources.connectionId, connection.connection.id),
      ),
    )
    .for("update");
  return source ? { connection: connection.connection, source } : undefined;
}

export async function removeReplacedBoardLink(
  tx: Transaction,
  replacement: typeof storyDesignLinks.$inferSelect,
) {
  if (!replacement.mockupReplacesBoardId) return;
  await tx
    .delete(storyDesignLinks)
    .where(
      and(
        storyDesignLinkForArtifact(
          tx,
          replacement.workspaceId,
          replacement.storyArtifactId,
        ),
        eq(storyDesignLinks.penpotSourceId, replacement.penpotSourceId),
        eq(storyDesignLinks.penpotObjectId, replacement.mockupReplacesBoardId),
      ),
    );
}

export async function completeStoryMockup(
  db: Database,
  input: {
    workspaceId: string;
    storyArtifactId: string;
    resultId: string;
    encryptionKey: string;
    actorId: string;
    requestId: string;
  },
) {
  return db.transaction(async (tx) => {
    const receipt = and(
      eq(storyDesignLinks.id, input.resultId),
      storyDesignLinkForArtifact(tx, input.workspaceId, input.storyArtifactId),
    );
    const [locator] = await tx
      .select({ sourceId: storyDesignLinks.penpotSourceId })
      .from(storyDesignLinks)
      .where(receipt);
    if (!locator) throw new Error("mockup_not_found");
    const target = await lockedPenpotDestination(
      tx,
      input.workspaceId,
      locator.sourceId,
    );
    const [result] = await tx
      .select()
      .from(storyDesignLinks)
      .where(receipt)
      .for("update");
    if (!result?.mockupSourceGeneration) throw new Error("mockup_not_found");
    if (result.pinnedSnapshotId) return result.pinnedSnapshotId;
    if (
      !target ||
      target.connection.sourceGeneration !== result.mockupSourceGeneration
    )
      throw new Error("penpot_source_changed");
    const { token } = decryptRepositoryCredential(
      target.connection.apiTokenEncrypted,
      input.encryptionKey,
    );
    const synced = await syncPenpotSourceSnapshotNow(
      tx,
      target.connection,
      target.source,
      token,
    );
    const object = synced.objects.find(
      (o) => o.id === result.penpotObjectId && o.kind === "board",
    );
    if (!object) throw new Error("mockup_board_missing");
    await removeReplacedBoardLink(tx, result);
    await tx
      .update(storyDesignLinks)
      .set({
        pinnedSnapshotId: synced.snapshotId,
        mockupWriteUnconfirmed: false,
        mockupReplacesBoardId: null,
        sourceUrl: object.sourceUrl,
        updatedAt: new Date(),
      })
      .where(eq(storyDesignLinks.id, result.id));
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      requestId: input.requestId,
      action: "penpot.mockup_linked",
      targetType: "story_design_link",
      targetId: result.id,
      outcome: "succeeded",
      metadata: { snapshotId: synced.snapshotId },
    });
    return synced.snapshotId;
  });
}

export async function createOrIterateStoryPenpotMockup(
  db: Database,
  input: StoryMockupInput,
): Promise<StoryMockupResult> {
  const [artifact] = await pinnedArtifact(db, input);
  if (!artifact) throw new Error("artifact_revision_unavailable");
  const storyTitle = artifact.title ?? input.storyArtifactId;
  const storyPath = artifact.path;
  const storyMarkdown = artifact.markdown;
  const storyArtifactId = artifact.stableId ?? storyPath;
  let board: DesignBoard;
  let generator: StoryMockupResult["generator"];

  if (input.board) {
    board = sanitizeDesignBoard(input.board, `${storyTitle} Mockup`);
    generator = { mode: "explicit" };
  } else {
    // Select enabled agent profile (explicit, or first available user/workspace profile)
    const profiles = await db
      .select()
      .from(workspaceAgentProfiles)
      .where(
        and(
          eq(workspaceAgentProfiles.workspaceId, input.workspaceId),
          eq(workspaceAgentProfiles.enabled, true),
          or(
            eq(workspaceAgentProfiles.scope, "workspace_bot"),
            and(
              eq(workspaceAgentProfiles.scope, "user_agent"),
              eq(workspaceAgentProfiles.ownerUserId, input.user.id),
            ),
          ),
        ),
      );
    const chosenProfile =
      (input.agentProfileId
        ? profiles.find((p) => p.id === input.agentProfileId)
        : null) ??
      profiles[0] ??
      null;

    if (chosenProfile) {
      const apiKey = chosenProfile.encryptedCredential
        ? decryptRepositoryCredential(
            chosenProfile.encryptedCredential,
            input.encryptionKey,
          ).token
        : null;
      const [designCtx, mockupLeadPrompt, guidance] = await Promise.all([
        loadWorkspaceDesignContext(db, input.workspaceId),
        getWorkspacePrompt(db, input.workspaceId, "penpot_mockup"),
        input.loadDesignGuidance(
          input.workspaceId,
          input.artifactRevision,
          artifact.connectionId,
        ),
      ]);
      const prompt = buildMockupPrompt({
        leadPrompt: mockupLeadPrompt,
        guidance,
        storyTitle,
        storyPath,
        storyMarkdown,
        instruction: input.instruction,
        existingDesignSummary: designCtx.promptBlock || undefined,
      });
      try {
        const rawText = await generateModelText({
          recordUsage: recordProfileUsage(
            db,
            chosenProfile,
            "mockup",
            randomUUID(),
          ),
          provider: chosenProfile.provider,
          model: chosenProfile.model,
          baseUrl: chosenProfile.baseUrl,
          apiKey,
          prompt,
          signal: AbortSignal.timeout(90_000),
        });
        board = parseBoardJsonFromModelOutput(rawText, `${storyTitle} Mockup`);
        generator = {
          mode: "ai",
          provider: chosenProfile.provider,
          model: chosenProfile.model,
        };
      } catch {
        board = buildFallbackWireframeBoard(
          storyTitle,
          storyMarkdown,
          input.instruction,
        );
        generator = { mode: "wireframe" };
      }
    } else {
      board = buildFallbackWireframeBoard(
        storyTitle,
        storyMarkdown,
        input.instruction,
      );
      generator = { mode: "wireframe" };
    }
  }

  const { prepared, resultId, connectionGeneration } = await db.transaction(
    async (tx) => {
      if (!(await pinnedArtifact(tx, input)).length)
        throw new Error("artifact_revision_unavailable");
      const target = await lockedPenpotDestination(
        tx,
        input.workspaceId,
        input.sourceId,
      );
      if (!target) throw new Error("penpot_source_not_found");
      const { token } = decryptRepositoryCredential(
        target.connection.apiTokenEncrypted,
        input.encryptionKey,
      );
      const prepared = await preparePenpotBoardRpc({
        baseUrl: target.connection.baseUrl,
        token,
        fileId: target.source.fileId,
        board,
        replaceBoardId: input.replaceBoardId,
      });
      const applied = prepared.board;
      const [result] = await tx
        .insert(storyDesignLinks)
        .values({
          workspaceId: input.workspaceId,
          storyArtifactId,
          artifactRevision: input.artifactRevision,
          penpotSourceId: target.source.id,
          mockupSourceGeneration: target.connection.sourceGeneration,
          mockupWriteUnconfirmed: true,
          mockupReplacesBoardId: input.replaceBoardId,
          penpotObjectId: applied.boardId,
          objectKind: "board",
          objectName: applied.boardName,
          sourceUrl: applied.sourceUrl,
          createdByUserId: input.user.id,
        })
        .returning({ id: storyDesignLinks.id });
      await recordAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: input.user.id,
        requestId: input.requestId,
        action: "penpot.mockup_requested",
        targetType: "story_design_link",
        targetId: result!.id,
        outcome: "succeeded",
        metadata: {
          storyArtifactId,
          artifactRevision: input.artifactRevision,
          fileId: applied.fileId,
          boardId: applied.boardId,
          replaceBoardId: input.replaceBoardId ?? null,
          generatorMode: generator.mode,
        },
      });
      return {
        prepared,
        resultId: result!.id,
        connectionGeneration: target.connection.generation,
      };
    },
  );
  const applied = prepared.board;
  let writeAttempted = false;
  const writeError = await db
    .transaction(async (tx) => {
      const [current] = await pinnedArtifact(tx, input);
      const target = await lockedPenpotDestination(
        tx,
        input.workspaceId,
        input.sourceId,
      );
      const [intent] = await tx
        .select()
        .from(storyDesignLinks)
        .where(eq(storyDesignLinks.id, resultId))
        .for("update");
      if (!intent) return "mockup_cancelled";
      if (!current || target?.connection.generation !== connectionGeneration) {
        await tx
          .delete(storyDesignLinks)
          .where(eq(storyDesignLinks.id, resultId));
        return current
          ? "penpot_source_not_found"
          : "artifact_revision_unavailable";
      }
      if (intent.mockupReplacesBoardId) {
        const predecessors = await tx
          .select({
            pending: storyDesignLinks.mockupWriteUnconfirmed,
            mockupSourceGeneration: storyDesignLinks.mockupSourceGeneration,
          })
          .from(storyDesignLinks)
          .where(
            and(
              eq(storyDesignLinks.penpotSourceId, intent.penpotSourceId),
              eq(storyDesignLinks.penpotObjectId, intent.mockupReplacesBoardId),
              storyDesignLinkForArtifact(
                tx,
                input.workspaceId,
                input.storyArtifactId,
              ),
            ),
          )
          .for("update");
        let conflict: string | undefined;
        if (!predecessors.length) conflict = "mockup_predecessor_unlinked";
        else if (
          hasObsoleteMockupReceipt(
            predecessors,
            target.connection.sourceGeneration,
          )
        )
          conflict = "penpot_source_changed";
        else if (predecessors.some((link) => link.pending))
          conflict = "mockup_predecessor_unconfirmed";
        if (conflict) {
          await tx
            .delete(storyDesignLinks)
            .where(eq(storyDesignLinks.id, resultId));
          return conflict;
        }
      }
      writeAttempted = true;
      try {
        await prepared.write();
      } catch (error) {
        if (
          !(error instanceof PenpotAuthoringError) ||
          error.code !== "penpot_write_rejected"
        )
          throw error;
        await tx
          .delete(storyDesignLinks)
          .where(eq(storyDesignLinks.id, resultId));
        return error.code;
      }
      await removeReplacedBoardLink(tx, intent);
      await tx
        .update(storyDesignLinks)
        .set({
          mockupWriteUnconfirmed: false,
          mockupReplacesBoardId: null,
          updatedAt: new Date(),
        })
        .where(eq(storyDesignLinks.id, resultId));
      return null;
    })
    .catch((error: unknown) => {
      if (!writeAttempted) throw error;
      return "unconfirmed";
    });
  if (writeError && writeError !== "unconfirmed") throw new Error(writeError);
  const snapshotId = await completeStoryMockup(db, {
    ...input,
    storyArtifactId,
    resultId,
    actorId: input.user.id,
  }).catch(() => null);
  return {
    resultId,
    boardWriteConfirmed: !writeError || snapshotId !== null,
    boardId: applied.boardId,
    boardName: applied.boardName,
    fileId: applied.fileId,
    pageId: applied.pageId,
    sourceId: input.sourceId,
    snapshotId,
    linkId: snapshotId ? resultId : null,
    sourceUrl: applied.sourceUrl,
    shapeCount: applied.shapeIds.length,
    board,
    generator,
  };
}
