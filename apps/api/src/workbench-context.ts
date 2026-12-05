import { and, arrayContained, asc, eq, ilike, or, sql } from "drizzle-orm";
import { artifactTypeSchema, type Capability } from "@concord/contracts";
import type { WorkspaceContextLookup } from "@concord/agents/interactive";
import {
  createDatabase,
  indexedContextArtifacts,
  indexedContextRelationships,
  workspaces,
} from "@concord/database";
import {
  loadWorkspaceDesignContext,
  type LoadedWorkspaceDesignContext,
} from "@concord/penpot/design-context";

type Database = ReturnType<typeof createDatabase>["db"];

export interface ContextArtifactSummaryRow {
  path: string;
  stableId: string | null;
  type: string | null;
  title: string | null;
  status: string | null;
  markdown?: string | null;
}

const MAX_INDEX_LINES = 25;
const MAX_GLOSSARY_DOCS = 2;
const MAX_GLOSSARY_EXCERPT_CHARS = 1_500;
const MAX_ARTIFACT_MARKDOWN_CHARS = 18_000;

const SUMMARY_COLUMNS = {
  path: indexedContextArtifacts.path,
  stableId: indexedContextArtifacts.stableId,
  type: indexedContextArtifacts.type,
  title: indexedContextArtifacts.title,
  status: indexedContextArtifacts.status,
};

export function isGlossaryArtifact(
  artifact: Pick<ContextArtifactSummaryRow, "path" | "title">,
): boolean {
  return (
    /glossary/i.test(artifact.path) ||
    (artifact.title ? /glossary/i.test(artifact.title) : false)
  );
}

function formatArtifactIndexLine(artifact: ContextArtifactSummaryRow): string {
  const kind = isGlossaryArtifact(artifact)
    ? "glossary"
    : (artifact.type ?? "doc");
  const idPart = artifact.stableId ? `${artifact.stableId}: ` : "";
  const titlePart = artifact.title || artifact.path;
  const statusPart = artifact.status ? `, ${artifact.status}` : "";
  return `- [${kind}] ${idPart}${titlePart} (${artifact.path}${statusPart})`;
}

export function formatWorkspaceContextSummary(input: {
  revision: string;
  artifacts: readonly ContextArtifactSummaryRow[];
  totalCount?: number;
}): string {
  if (input.artifacts.length === 0) return "";

  const total = input.totalCount ?? input.artifacts.length;
  const shown = input.artifacts.slice(0, MAX_INDEX_LINES);
  const lines = [
    `Workspace Canonical Context Index (revision ${input.revision.slice(0, 12)}, ${total} authoritative artifact${total === 1 ? "" : "s"}):`,
    ...shown.map(formatArtifactIndexLine),
  ];
  if (total > shown.length) {
    lines.push(
      `... and ${total - shown.length} more. Use \`workspace_context\` with action="list" or action="search" to inspect them.`,
    );
  }

  const glossaryDocs = input.artifacts
    .filter((a) => isGlossaryArtifact(a) && a.markdown?.trim())
    .slice(0, MAX_GLOSSARY_DOCS);

  const sections = [lines.join("\n")];
  for (const doc of glossaryDocs) {
    const raw = doc.markdown!.trim();
    const excerpt =
      raw.length > MAX_GLOSSARY_EXCERPT_CHARS
        ? `${raw.slice(0, MAX_GLOSSARY_EXCERPT_CHARS)}\n... (truncated; use \`workspace_context\` action="get" idOrPath="${doc.path}" for full glossary)`
        : raw;
    sections.push(`Workspace Glossary (${doc.path}):\n${excerpt}`);
  }

  return sections.join("\n\n");
}

export async function loadEffectiveDesignContext(
  db: Database,
  workspaceId: string,
  storyArtifactId?: string | null,
  loader: typeof loadWorkspaceDesignContext = loadWorkspaceDesignContext,
): Promise<LoadedWorkspaceDesignContext> {
  const linked = await loader(db, workspaceId, {
    storyArtifactId: storyArtifactId ?? undefined,
  });
  const hasBoards = linked.briefs.some((brief) => brief.boards.length > 0);
  const hasNewerRevision = linked.gaps.some((gap) =>
    gap.startsWith("A newer revision exists"),
  );
  if (storyArtifactId && (!hasBoards || hasNewerRevision)) {
    const workspaceWide = await loader(db, workspaceId);
    if (workspaceWide.briefs.some((brief) => brief.boards.length > 0)) {
      return workspaceWide;
    }
  }
  return linked;
}

function authoritativeArtifactWhere(runId: string, capabilities: Capability[]) {
  return [
    eq(indexedContextArtifacts.runId, runId),
    eq(indexedContextArtifacts.authoritative, true),
    arrayContained(indexedContextArtifacts.capabilities, capabilities),
  ];
}

function glossaryArtifactFilter() {
  return or(
    ilike(indexedContextArtifacts.path, "%glossary%"),
    ilike(indexedContextArtifacts.title, "%glossary%"),
  )!;
}

export async function loadWorkspaceContextSummary(
  db: Database,
  input: {
    runId: string;
    revision: string;
    capabilities: Capability[];
  },
): Promise<string> {
  const baseWhere = authoritativeArtifactWhere(input.runId, input.capabilities);
  const [indexedRows, glossaryRows, countRows] = await Promise.all([
    db
      .select(SUMMARY_COLUMNS)
      .from(indexedContextArtifacts)
      .where(and(...baseWhere))
      .orderBy(asc(indexedContextArtifacts.path))
      .limit(MAX_INDEX_LINES),
    db
      .select({
        ...SUMMARY_COLUMNS,
        markdown: sql<string>`left(${indexedContextArtifacts.markdown}, ${MAX_GLOSSARY_EXCERPT_CHARS + 1})`,
      })
      .from(indexedContextArtifacts)
      .where(and(...baseWhere, glossaryArtifactFilter()))
      .orderBy(asc(indexedContextArtifacts.path))
      .limit(MAX_GLOSSARY_DOCS),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(indexedContextArtifacts)
      .where(and(...baseWhere)),
  ]);

  const glossaryByPath = new Map(glossaryRows.map((g) => [g.path, g]));
  const mergedRows = [
    ...indexedRows.map((row) => glossaryByPath.get(row.path) ?? row),
    ...glossaryRows.filter(
      (g) => !indexedRows.some((row) => row.path === g.path),
    ),
  ];
  return formatWorkspaceContextSummary({
    revision: input.revision,
    artifacts: mergedRows,
    totalCount: countRows[0]?.count ?? mergedRows.length,
  });
}

export async function loadThreadSystemContext(
  db: Database,
  input: {
    workspaceId: string;
    thread: {
      id: string;
      branch: string;
      baseBranch: string;
      storyArtifactId: string | null;
      storyPath: string | null;
    };
    latestContextRun: (
      workspaceId: string,
    ) => Promise<{ id: string; revision: string } | null | undefined>;
    loadDesignContext?: typeof loadWorkspaceDesignContext;
  },
): Promise<string> {
  const { workspaceId, thread } = input;
  const [workspaceRow, ctxRun] = await Promise.all([
    db
      .select({ capabilities: workspaces.capabilities })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    input.latestContextRun(workspaceId),
  ]);
  const workspaceCapabilities = (workspaceRow?.capabilities ?? [
    "core",
  ]) as Capability[];
  const designPromptBlock = workspaceCapabilities.includes("design")
    ? (
        await loadEffectiveDesignContext(
          db,
          workspaceId,
          thread.storyArtifactId,
          input.loadDesignContext,
        )
      ).promptBlock
    : "";
  let storySection = "";
  let workspaceContextSummary = "";
  if (ctxRun) {
    const capabilityFilter = arrayContained(
      indexedContextArtifacts.capabilities,
      workspaceCapabilities,
    );
    const [linkedStory, summary] = await Promise.all([
      thread.storyArtifactId || thread.storyPath
        ? db
            .select()
            .from(indexedContextArtifacts)
            .where(
              and(
                eq(indexedContextArtifacts.runId, ctxRun.id),
                capabilityFilter,
                or(
                  ...(thread.storyArtifactId
                    ? [
                        eq(
                          indexedContextArtifacts.stableId,
                          thread.storyArtifactId,
                        ),
                      ]
                    : []),
                  ...(thread.storyPath
                    ? [eq(indexedContextArtifacts.path, thread.storyPath)]
                    : []),
                ),
              ),
            )
            .orderBy(
              ...(thread.storyArtifactId
                ? [
                    sql`case when ${indexedContextArtifacts.stableId} = ${thread.storyArtifactId} then 0 else 1 end`,
                  ]
                : []),
              asc(indexedContextArtifacts.path),
              asc(indexedContextArtifacts.id),
            )
            .limit(1)
            .then((rows) => rows[0] ?? null)
        : Promise.resolve(null),
      loadWorkspaceContextSummary(db, {
        runId: ctxRun.id,
        revision: ctxRun.revision,
        capabilities: workspaceCapabilities,
      }),
    ]);
    if (linkedStory) {
      storySection = `Target Product Story (${linkedStory.path}):\nTitle: ${linkedStory.title}\n\n${linkedStory.markdown}`;
    }
    workspaceContextSummary = summary;
  }
  return [
    `Current Workbench thread ID: ${thread.id}`,
    `Branch: ${thread.branch} (base: ${thread.baseBranch})`,
    "Worktree note: This Git worktree contains the primary application repository only. Do not attempt to read `context/` paths or Penpot snapshot JSON files from this worktree. Use the read-only `workspace_context` tool to search or read indexed canonical context artifacts (features, stories, requirements, decisions, glossary) and Penpot design briefs on demand.",
    storySection,
    workspaceContextSummary,
    designPromptBlock,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function createWorkspaceContextLookup(
  db: Database,
  options: {
    workspaceId: string;
    capabilities: Capability[];
    latestContextRun: (
      workspaceId: string,
    ) => Promise<{ id: string; revision: string } | null | undefined>;
    defaultStoryArtifactId?: string | null;
    loadDesignContext?: typeof loadWorkspaceDesignContext;
  },
): WorkspaceContextLookup {
  const {
    workspaceId,
    capabilities,
    latestContextRun,
    defaultStoryArtifactId,
    loadDesignContext = loadWorkspaceDesignContext,
  } = options;

  return async (input) => {
    if (input.action === "design") {
      if (!capabilities.includes("design")) {
        return {
          text: "Design capability is not enabled for this workspace.",
          isError: true,
        };
      }
      let storyId =
        input.idOrPath?.trim() || defaultStoryArtifactId || undefined;
      if (storyId && storyId.includes("/")) {
        const run = await latestContextRun(workspaceId);
        if (run) {
          const [matched] = await db
            .select({ stableId: indexedContextArtifacts.stableId })
            .from(indexedContextArtifacts)
            .where(
              and(
                ...authoritativeArtifactWhere(run.id, capabilities),
                eq(indexedContextArtifacts.path, storyId),
              ),
            )
            .limit(1);
          if (matched?.stableId) {
            storyId = matched.stableId;
          }
        }
      }
      const designCtx = await loadEffectiveDesignContext(
        db,
        workspaceId,
        storyId,
        loadDesignContext,
      );
      const parts = [
        designCtx.promptBlock.trim(),
        ...(designCtx.gaps.length > 0
          ? [
              `Design context notes:\n${designCtx.gaps.map((g) => `- ${g}`).join("\n")}`,
            ]
          : []),
      ].filter(Boolean);
      return {
        text:
          parts.join("\n\n") ||
          "No Penpot design briefs are currently indexed for this workspace.",
      };
    }

    const run = await latestContextRun(workspaceId);
    if (!run) {
      return {
        text: "No indexed canonical context repository is currently available for this workspace.",
      };
    }

    const baseWhere = authoritativeArtifactWhere(run.id, capabilities);

    if (input.action === "get") {
      const idOrPath = input.idOrPath?.trim();
      if (!idOrPath) {
        return {
          text: 'idOrPath is required for action="get".',
          isError: true,
        };
      }
      const [artifact] = await db
        .select()
        .from(indexedContextArtifacts)
        .where(
          and(
            ...baseWhere,
            or(
              eq(indexedContextArtifacts.stableId, idOrPath),
              eq(indexedContextArtifacts.path, idOrPath),
            ),
          ),
        )
        .limit(1);
      if (!artifact) {
        return {
          text: `Canonical context artifact "${idOrPath}" was not found at revision ${run.revision.slice(0, 12)}.`,
          isError: true,
        };
      }
      const rels = await db
        .select({
          type: indexedContextRelationships.type,
          target: indexedContextRelationships.target,
          targetPath: indexedContextRelationships.targetPath,
        })
        .from(indexedContextRelationships)
        .where(
          and(
            eq(indexedContextRelationships.runId, run.id),
            eq(indexedContextRelationships.sourceArtifactId, artifact.id),
          ),
        );
      const body =
        artifact.markdown.length > MAX_ARTIFACT_MARKDOWN_CHARS
          ? `${artifact.markdown.slice(0, MAX_ARTIFACT_MARKDOWN_CHARS)}\n... (truncated)`
          : artifact.markdown;
      const header = [
        `Path: ${artifact.path}`,
        ...(artifact.stableId ? [`ID: ${artifact.stableId}`] : []),
        ...(artifact.type ? [`Type: ${artifact.type}`] : []),
        ...(artifact.title ? [`Title: ${artifact.title}`] : []),
        ...(artifact.status ? [`Status: ${artifact.status}`] : []),
        `Revision: ${run.revision}`,
      ].join("\n");
      const relSection =
        rels.length > 0
          ? `\n\nRelationships:\n${rels
              .map(
                (r) =>
                  `- ${r.type}: ${r.target}${r.targetPath ? ` (${r.targetPath})` : ""}`,
              )
              .join("\n")}`
          : "";
      return { text: `${header}${relSection}\n\n${body}` };
    }

    const typeFilter = input.type?.trim().toLowerCase();
    const query = input.query?.trim();
    const conditions = [...baseWhere];
    if (typeFilter === "glossary") {
      conditions.push(glossaryArtifactFilter());
    } else if (typeFilter) {
      const parsedType = artifactTypeSchema.safeParse(typeFilter);
      if (!parsedType.success) {
        return {
          text: `No authoritative canonical context artifacts found for type "${typeFilter}".`,
        };
      }
      conditions.push(eq(indexedContextArtifacts.type, parsedType.data));
    }
    if (query) {
      const pattern = `%${query}%`;
      conditions.push(
        or(
          ilike(indexedContextArtifacts.title, pattern),
          ilike(indexedContextArtifacts.path, pattern),
          ilike(indexedContextArtifacts.stableId, pattern),
          ilike(indexedContextArtifacts.searchDocument, pattern),
        )!,
      );
    }

    const rows = await db
      .select(SUMMARY_COLUMNS)
      .from(indexedContextArtifacts)
      .where(and(...conditions))
      .orderBy(asc(indexedContextArtifacts.path))
      .limit(50);

    if (rows.length === 0) {
      return {
        text: query
          ? `No authoritative canonical context artifacts matched "${query}"${typeFilter ? ` (type: ${typeFilter})` : ""}.`
          : `No authoritative canonical context artifacts found${typeFilter ? ` for type "${typeFilter}"` : ""}.`,
      };
    }

    return {
      text: [
        `Canonical context artifacts (revision ${run.revision.slice(0, 12)}, ${rows.length} result${rows.length === 1 ? "" : "s"}):`,
        ...rows.map(formatArtifactIndexLine),
      ].join("\n"),
    };
  };
}
