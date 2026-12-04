import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { and, desc, eq, or } from "drizzle-orm";
import { generateModelText } from "@concord/agents/pi-durable";
import { recordAudit } from "@concord/audit";
import {
  contextIndexRuns,
  indexedContextArtifacts,
  penpotConnections,
  penpotSnapshots,
  penpotSources,
  recordProfileUsage,
  storyDesignLinks,
  workspaceAgentProfiles,
  type createDatabase,
} from "@concord/database";
import { decryptRepositoryCredential } from "@concord/git";
import {
  applyPenpotBoardRpc,
  createPenpotProvider,
  sanitizeDesignBoard,
  type DesignBoard,
} from "@concord/penpot";
import { loadWorkspaceDesignContext } from "@concord/penpot/design-context";
import { connectBuiltInPenpotForWorkspace } from "./penpot.js";
import { getWorkspacePrompt } from "./workspace-prompts.js";

type Database = ReturnType<typeof createDatabase>["db"];

export interface StoryMockupInput {
  workspaceId: string;
  user: { id: string; email: string; name: string };
  requestId: string;
  storyArtifactId: string;
  instruction?: string;
  replaceBoardId?: string;
  sourceId?: string;
  agentProfileId?: string;
  board?: DesignBoard;
  encryptionKey: string;
  penpotBaseUrl?: string;
}

export interface StoryMockupResult {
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
  storyTitle: string;
  storyPath: string;
  storyMarkdown: string;
  instruction?: string;
  existingDesignSummary?: string;
}): string {
  const parts = [
    input.leadPrompt,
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
  if (!targetPath.startsWith(`${rootDir}${sep}`)) return;
  await mkdir(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, document, "utf8");
    await rename(tmpPath, targetPath);
  } catch {
    await rm(tmpPath, { force: true }).catch(() => {});
  }
}

async function syncPenpotSourceSnapshotNow(
  db: Database,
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

  await savePenpotDocumentLocally(documentKey, document).catch(() => {});

  const snapshotId = await db.transaction(async (tx) => {
    const [existing] = await tx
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

    const row =
      existing ??
      (
        await tx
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

    await tx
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

    return row.id;
  });

  return {
    snapshotId,
    objects: snapshot.objects.map((o) => ({
      id: o.id,
      kind: o.kind,
      name: o.name,
      sourceUrl: o.sourceUrl,
    })),
  };
}

export async function createOrIterateStoryPenpotMockup(
  db: Database,
  input: StoryMockupInput,
): Promise<StoryMockupResult> {
  // 1. Load story artifact (if present in latest context run)
  const [currentRun] = await db
    .select()
    .from(contextIndexRuns)
    .where(
      and(
        eq(contextIndexRuns.workspaceId, input.workspaceId),
        eq(contextIndexRuns.current, true),
      ),
    )
    .limit(1);
  const latestRun =
    currentRun ??
    (
      await db
        .select()
        .from(contextIndexRuns)
        .where(
          and(
            eq(contextIndexRuns.workspaceId, input.workspaceId),
            eq(contextIndexRuns.status, "completed"),
          ),
        )
        .orderBy(
          desc(contextIndexRuns.completedAt),
          desc(contextIndexRuns.updatedAt),
        )
        .limit(1)
    )[0];

  let storyTitle = input.storyArtifactId;
  let storyPath = "";
  let storyMarkdown = "";
  let artifactRevision: string | null = latestRun?.revision ?? null;

  if (latestRun) {
    const [artifact] = await db
      .select()
      .from(indexedContextArtifacts)
      .where(
        and(
          eq(indexedContextArtifacts.runId, latestRun.id),
          or(
            eq(indexedContextArtifacts.stableId, input.storyArtifactId),
            eq(indexedContextArtifacts.path, input.storyArtifactId),
          ),
        ),
      )
      .limit(1);
    if (artifact) {
      storyTitle = artifact.title ?? input.storyArtifactId;
      storyPath = artifact.path;
      storyMarkdown = artifact.markdown;
    }
  }

  // 2. Ensure Penpot connection + source file exist (auto-connect built-in Penpot if available)
  let [connection] = await db
    .select()
    .from(penpotConnections)
    .where(eq(penpotConnections.workspaceId, input.workspaceId))
    .limit(1);

  if (!connection && input.penpotBaseUrl) {
    await connectBuiltInPenpotForWorkspace(db, {
      workspaceId: input.workspaceId,
      user: input.user,
      requestId: input.requestId,
      encryptionKey: input.encryptionKey,
    });
    [connection] = await db
      .select()
      .from(penpotConnections)
      .where(eq(penpotConnections.workspaceId, input.workspaceId))
      .limit(1);
  }
  if (!connection) {
    throw new Error("penpot_not_connected");
  }

  const sources = await db
    .select()
    .from(penpotSources)
    .where(eq(penpotSources.connectionId, connection.id));
  const targetSource =
    (input.sourceId
      ? sources.find((s) => s.id === input.sourceId)
      : sources[0]) ?? null;
  if (!targetSource) {
    throw new Error("penpot_source_not_found");
  }

  // 3. Build or generate DesignBoard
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
      const [designCtx, mockupLeadPrompt] = await Promise.all([
        loadWorkspaceDesignContext(db, input.workspaceId),
        getWorkspacePrompt(db, input.workspaceId, "penpot_mockup"),
      ]);
      const prompt = buildMockupPrompt({
        leadPrompt: mockupLeadPrompt,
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

  // 4. Write board directly to Penpot via RPC
  const { token } = decryptRepositoryCredential(
    connection.apiTokenEncrypted,
    input.encryptionKey,
  );
  const applied = await applyPenpotBoardRpc({
    baseUrl: connection.baseUrl,
    token,
    fileId: targetSource.fileId,
    board,
    replaceBoardId: input.replaceBoardId,
  });

  // 5. Immediately sync snapshot so Concord & Workbench see the new board right away
  let snapshotId: string | null = null;
  let linkId: string | null = null;
  let boardSourceUrl = applied.sourceUrl;

  try {
    const synced = await syncPenpotSourceSnapshotNow(
      db,
      connection,
      targetSource,
      token,
    );
    snapshotId = synced.snapshotId;
    const matchedBoard = synced.objects.find((o) => o.id === applied.boardId);
    if (matchedBoard?.sourceUrl) boardSourceUrl = matchedBoard.sourceUrl;

    // 6. Auto-link the newly created board to this story (replacing old link if iterating in-place)
    const now = new Date();
    linkId = await db.transaction(async (tx) => {
      if (input.replaceBoardId) {
        await tx
          .delete(storyDesignLinks)
          .where(
            and(
              eq(storyDesignLinks.workspaceId, input.workspaceId),
              eq(storyDesignLinks.storyArtifactId, input.storyArtifactId),
              eq(storyDesignLinks.penpotSourceId, targetSource.id),
              eq(storyDesignLinks.penpotObjectId, input.replaceBoardId),
            ),
          );
      }
      const [link] = await tx
        .insert(storyDesignLinks)
        .values({
          workspaceId: input.workspaceId,
          storyArtifactId: input.storyArtifactId,
          artifactRevision,
          penpotSourceId: targetSource.id,
          penpotObjectId: applied.boardId,
          objectKind: "board",
          objectName: applied.boardName,
          sourceUrl: boardSourceUrl,
          pinnedSnapshotId: snapshotId,
          createdByUserId: input.user.id,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            storyDesignLinks.workspaceId,
            storyDesignLinks.storyArtifactId,
            storyDesignLinks.penpotSourceId,
            storyDesignLinks.penpotObjectId,
          ],
          set: {
            artifactRevision,
            objectKind: "board",
            objectName: applied.boardName,
            sourceUrl: boardSourceUrl,
            pinnedSnapshotId: snapshotId,
            createdByUserId: input.user.id,
            updatedAt: now,
          },
        })
        .returning();

      await recordAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: input.user.id,
        action: "penpot.mockup_generated",
        targetType: "story_design_link",
        targetId: link!.id,
        requestId: input.requestId,
        outcome: "succeeded",
        metadata: {
          storyArtifactId: input.storyArtifactId,
          fileId: applied.fileId,
          boardId: applied.boardId,
          boardName: applied.boardName,
          replaceBoardId: input.replaceBoardId ?? null,
          generatorMode: generator.mode,
        },
      });
      return link!.id;
    });
  } catch {
    // Penpot write succeeded even if immediate snapshot sync failed; worker will sync shortly
  }

  return {
    boardId: applied.boardId,
    boardName: applied.boardName,
    fileId: applied.fileId,
    pageId: applied.pageId,
    sourceId: targetSource.id,
    snapshotId,
    linkId,
    sourceUrl: boardSourceUrl,
    shapeCount: applied.shapeIds.length,
    board,
    generator,
  };
}
