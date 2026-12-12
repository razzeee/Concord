import {
  and,
  arrayContained,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  or,
} from "drizzle-orm";
import {
  applicationRepositoryPathSchema,
  type ArtifactRelationshipType,
  type Capability,
  type RequirementImpact,
} from "@concord/contracts";
import { explainRequirementChange } from "./requirement-change.js";
import {
  contextIndexRuns,
  indexedApplicationFiles,
  indexedApplicationSymbols,
  indexedContextArtifacts,
  indexedContextLinks,
  indexedContextRelationships,
  repositoryConnections,
  workspaces,
  type createDatabase,
} from "@concord/database";

type Reader = Pick<ReturnType<typeof createDatabase>["db"], "select">;
type CodePin = {
  runId?: string | null;
  revision?: string | null;
  connectionId?: string | null;
  sourceGeneration?: number | null;
  unavailableReason?: string | null;
};

export function requirementVersions(
  db: Reader,
  workspaceId: string,
  stableId: string,
  capabilities: Capability[],
  revisions?: string[],
) {
  return db
    .select({
      id: indexedContextArtifacts.id,
      runId: contextIndexRuns.id,
      revision: contextIndexRuns.revision,
      path: indexedContextArtifacts.path,
      connectionId: repositoryConnections.id,
      sourceRevision: repositoryConnections.currentRevision,
      sourceStatus: repositoryConnections.status,
      ...(revisions ? { text: indexedContextArtifacts.markdown } : {}),
    })
    .from(indexedContextArtifacts)
    .innerJoin(
      contextIndexRuns,
      eq(contextIndexRuns.id, indexedContextArtifacts.runId),
    )
    .innerJoin(
      repositoryConnections,
      and(
        eq(repositoryConnections.id, contextIndexRuns.connectionId),
        eq(repositoryConnections.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(contextIndexRuns.workspaceId, workspaceId),
        eq(contextIndexRuns.status, "completed"),
        isNull(repositoryConnections.deletedAt),
        eq(repositoryConnections.kind, "context"),
        eq(indexedContextArtifacts.stableId, stableId),
        eq(indexedContextArtifacts.type, "requirement"),
        eq(indexedContextArtifacts.authoritative, true),
        arrayContained(indexedContextArtifacts.capabilities, capabilities),
        revisions ? inArray(contextIndexRuns.revision, revisions) : undefined,
      ),
    )
    .orderBy(desc(contextIndexRuns.createdAt), desc(contextIndexRuns.revision));
}

async function traceImpact(
  db: Reader,
  runId: string,
  rootId: string,
  capabilities: Capability[],
) {
  const artifacts = await db
    .select({
      id: indexedContextArtifacts.id,
      path: indexedContextArtifacts.path,
      type: indexedContextArtifacts.type,
      title: indexedContextArtifacts.title,
      stableId: indexedContextArtifacts.stableId,
    })
    .from(indexedContextArtifacts)
    .where(
      and(
        eq(indexedContextArtifacts.runId, runId),
        eq(indexedContextArtifacts.authoritative, true),
        arrayContained(indexedContextArtifacts.capabilities, capabilities),
        or(
          eq(indexedContextArtifacts.id, rootId),
          inArray(indexedContextArtifacts.type, [
            "feature",
            "decision",
            "plan",
            "acceptance-evidence",
          ]),
        ),
      ),
    );
  const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
  const ids = [...byId.keys()];
  const edges = await db
    .select({
      source: indexedContextRelationships.sourceArtifactId,
      relationship: indexedContextRelationships.type,
      target: indexedContextRelationships.resolvedTargetArtifactId,
    })
    .from(indexedContextRelationships)
    .where(
      and(
        eq(indexedContextRelationships.runId, runId),
        inArray(indexedContextRelationships.sourceArtifactId, ids),
        inArray(indexedContextRelationships.resolvedTargetArtifactId, ids),
      ),
    )
    .orderBy(asc(indexedContextRelationships.key));
  const adjacency = new Map<string, typeof edges>();
  for (const edge of edges) {
    for (const id of [edge.source, edge.target!]) {
      if (!adjacency.has(id)) adjacency.set(id, []);
      adjacency.get(id)!.push(edge);
    }
  }
  const reached: {
    artifact: (typeof artifacts)[number];
    edge: {
      source: string;
      relationship: ArtifactRelationshipType;
      target: string;
    };
  }[] = [];
  const seen = new Set([rootId]);
  const queue = [rootId];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const from = queue[cursor]!;
    for (const edge of adjacency.get(from) ?? []) {
      const next = edge.source === from ? edge.target! : edge.source;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
      reached.push({
        artifact: byId.get(next)!,
        edge: {
          source: byId.get(edge.source)!.path,
          relationship: edge.relationship,
          target: byId.get(edge.target!)!.path,
        },
      });
    }
  }
  return reached;
}

export async function compareRequirement(
  db: Reader,
  workspaceId: string,
  stableId: string,
  capabilities: Capability[],
  selection: { before: string; after: string },
  code: CodePin,
): Promise<RequirementImpact | null> {
  const versions = await requirementVersions(
    db,
    workspaceId,
    stableId,
    capabilities,
    [selection.before, selection.after],
  );
  const before = versions.find(
    (version) => version.revision === selection.before,
  );
  const after = versions.find(
    (version) => version.revision === selection.after,
  );
  if (!before || !after || before.connectionId !== after.connectionId)
    return null;
  const notes = new Set<string>();
  if (after.sourceStatus !== "current")
    notes.add(
      `Current Product impact is unknown: the context source is ${after.sourceStatus}. Only the selected recorded revisions were compared.`,
    );
  const [currentIndex] = await db
    .select({ revision: contextIndexRuns.revision })
    .from(contextIndexRuns)
    .where(
      and(
        eq(contextIndexRuns.connectionId, after.connectionId),
        eq(contextIndexRuns.current, true),
        eq(contextIndexRuns.status, "completed"),
      ),
    );
  if (!after.sourceRevision || !currentIndex)
    notes.add(
      "Current context index coverage is unavailable. Only the selected recorded revisions were compared.",
    );
  else if (currentIndex.revision !== after.sourceRevision) {
    notes.add(
      `Stale context index: indexed ${currentIndex.revision}; source ${after.sourceRevision}. The newer source was not used as evidence.`,
    );
  }
  const previous = await traceImpact(db, before.runId, before.id, capabilities);
  // A removed edge, a move, or an inaccessible or invalid replacement at
  // the same path is not evidence that the artifact was deleted.
  const previousIds = previous.flatMap(({ artifact }) =>
    artifact.stableId ? [artifact.stableId] : [],
  );
  const retained = previous.length
    ? await db
        .select({
          stableId: indexedContextArtifacts.stableId,
          path: indexedContextArtifacts.path,
        })
        .from(indexedContextArtifacts)
        .where(
          and(
            eq(indexedContextArtifacts.runId, after.runId),
            or(
              inArray(indexedContextArtifacts.stableId, previousIds),
              inArray(
                indexedContextArtifacts.path,
                previous.map((item) => item.artifact.path),
              ),
            ),
          ),
        )
    : [];
  const retainedIds = new Set(retained.map((item) => item.stableId));
  const retainedPaths = new Set(retained.map((item) => item.path));
  const deletedArtifacts = previous.flatMap(({ artifact, edge }) =>
    artifact.stableId &&
    !retainedIds.has(artifact.stableId) &&
    !retainedPaths.has(artifact.path)
      ? [
          {
            stableId: artifact.stableId,
            path: artifact.path,
            before: before.revision,
            after: after.revision,
            edge,
          },
        ]
      : [],
  );
  const reached = await traceImpact(db, after.runId, after.id, capabilities);
  const dependencies = reached
    .filter((item) => item.artifact.type === "feature")
    .map(({ artifact, edge }) => ({ ...artifact, edge }));
  const relatedArtifacts = reached.flatMap(({ artifact, edge }) => {
    const type = artifact.type;
    if (
      type !== "decision" &&
      type !== "plan" &&
      type !== "acceptance-evidence"
    )
      return [];
    return [
      {
        path: artifact.path,
        type,
        revision: after.revision,
        text: artifact.title ?? artifact.path,
        edge,
      },
    ];
  });
  const { codeRevision, referencesByArtifact } =
    await resolveApplicationReferences(
      db,
      after.runId,
      dependencies.map((item) => item.id),
      code,
      notes,
    );
  const features = dependencies.map((feature) => ({
    path: feature.path,
    revision: after.revision,
    text: feature.title ?? feature.path,
    relationship: feature.edge.relationship,
    edge: feature.edge,
    references: referencesByArtifact.get(feature.id) ?? [],
  }));
  if (!features.length)
    notes.add("No connected feature was found in the after revision.");
  if (
    codeRevision &&
    !features.some((feature) =>
      feature.references.some((reference) => reference.testFile),
    )
  )
    notes.add("No linked test was verified in the application index.");
  notes.add(
    "A recorded relationship identifies work to review. It does not establish that the code implements the change or that a test passes.",
  );
  return {
    before: {
      path: before.path,
      revision: before.revision,
      text: before.text!,
    },
    after: { path: after.path, revision: after.revision, text: after.text! },
    contextConnectionId: after.connectionId,
    codeSource:
      codeRevision && code.connectionId && code.sourceGeneration
        ? {
            connectionId: code.connectionId,
            sourceGeneration: code.sourceGeneration,
          }
        : null,
    change: explainRequirementChange(before.text!, after.text!),
    codeRevision,
    features,
    relatedArtifacts,
    deletedArtifacts,
    notes: [...notes],
  };
}

async function resolveApplicationReferences(
  db: Reader,
  runId: string,
  artifactIds: string[],
  code: CodePin,
  notes: Set<string>,
) {
  const links = artifactIds.length
    ? await db
        .select()
        .from(indexedContextLinks)
        .where(
          and(
            eq(indexedContextLinks.runId, runId),
            eq(indexedContextLinks.kind, "markdown"),
            inArray(indexedContextLinks.sourceArtifactId, artifactIds),
          ),
        )
        .orderBy(asc(indexedContextLinks.start))
    : [];
  const references = links
    .filter((link) => link.target.startsWith("app:"))
    .flatMap((link) => {
      const [path, symbol, extra] = link.target.slice(4).split("#");
      if (
        !applicationRepositoryPathSchema.safeParse(path).success ||
        extra !== undefined ||
        symbol === ""
      ) {
        notes.add(`Invalid application reference: ${link.target}`);
        return [];
      }
      return [
        {
          featureId: link.sourceArtifactId,
          path: path!,
          symbol: symbol ?? null,
        },
      ];
    });
  const files =
    code.runId && references.length
      ? await db
          .select({
            id: indexedApplicationFiles.id,
            path: indexedApplicationFiles.path,
            content: indexedApplicationFiles.content,
          })
          .from(indexedApplicationFiles)
          .where(
            and(
              eq(indexedApplicationFiles.runId, code.runId),
              inArray(
                indexedApplicationFiles.path,
                references.map((reference) => reference.path),
              ),
            ),
          )
      : [];
  const names = references.flatMap((reference) =>
    reference.symbol ? [reference.symbol] : [],
  );
  const symbols =
    files.length && names.length
      ? await db
          .select({
            fileId: indexedApplicationSymbols.fileId,
            name: indexedApplicationSymbols.name,
            startLine: indexedApplicationSymbols.startLine,
          })
          .from(indexedApplicationSymbols)
          .where(
            and(
              eq(indexedApplicationSymbols.runId, code.runId!),
              inArray(
                indexedApplicationSymbols.fileId,
                files.map((file) => file.id),
              ),
              inArray(indexedApplicationSymbols.name, names),
            ),
          )
      : [];
  const codeRevision = code.runId ? (code.revision ?? null) : null;
  if (!codeRevision)
    notes.add(
      `Code and test coverage is unknown: ${code.unavailableReason ?? "no application index is available"}.`,
    );
  const referencesByArtifact = new Map<
    string,
    RequirementImpact["features"][number]["references"]
  >();
  if (codeRevision) {
    for (const reference of references) {
      const file = files.find((item) => item.path === reference.path);
      const matches = symbols.filter(
        (symbol) =>
          symbol.fileId === file?.id && symbol.name === reference.symbol,
      );
      if (!file || (reference.symbol && matches.length !== 1)) {
        notes.add(
          `Unresolved application reference: ${reference.path}${reference.symbol ? `#${reference.symbol}` : ""}`,
        );
        continue;
      }
      const line = matches[0]?.startLine ?? 1;
      const resolved = referencesByArtifact.get(reference.featureId) ?? [];
      resolved.push({
        path: file.path,
        revision: codeRevision,
        symbol: reference.symbol,
        line,
        text: file.content
          .split("\n")
          .slice(line - 1, line + 2)
          .join("\n"),
        testFile:
          /(?:^|\/)(?:tests?|__tests__)\//.test(file.path) ||
          /\.(?:test|spec)\.[^/]+$/.test(file.path),
      });
      referencesByArtifact.set(reference.featureId, resolved);
    }
  }
  return { codeRevision, referencesByArtifact };
}

export async function implementationPlanEvidence(
  db: Reader,
  workspaceId: string,
  requirementId: string,
  revision: string,
  connectionId: string,
  designPath: string | undefined,
  capabilities: Capability[],
  code: CodePin,
  webOrigin: string,
) {
  const versions = await requirementVersions(
    db,
    workspaceId,
    requirementId,
    capabilities,
    [revision],
  );
  const root = versions.find((item) => item.connectionId === connectionId);
  if (!root)
    return "## Evidence coverage\n\nThe requirement has no completed context index at the selected revision. Code, tests and dependencies are unknown.";
  const reached = await traceImpact(db, root.runId, root.id, capabilities);
  const sources = [
    { id: root.id, path: root.path },
    ...reached.map((item) => item.artifact),
  ];
  if (designPath) {
    const [design] = await db
      .select({
        id: indexedContextArtifacts.id,
        path: indexedContextArtifacts.path,
      })
      .from(indexedContextArtifacts)
      .where(
        and(
          eq(indexedContextArtifacts.runId, root.runId),
          eq(indexedContextArtifacts.path, designPath),
          eq(indexedContextArtifacts.authoritative, true),
          arrayContained(indexedContextArtifacts.capabilities, capabilities),
        ),
      );
    if (design) sources.push(design);
  }
  const notes = new Set<string>();
  const { referencesByArtifact } = await resolveApplicationReferences(
    db,
    root.runId,
    sources.map((item) => item.id),
    code,
    notes,
  );
  const [workspaceRow] = await db
    .select({ slug: workspaces.slug })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const base = workspaceRow?.slug
    ? `${webOrigin.replace(/\/$/, "")}/${workspaceRow.slug}`
    : `${webOrigin.replace(/\/$/, "")}/workspaces/${workspaceId}`;
  const contextCitation = (path: string) =>
    `[${path} @ ${revision}](${base}/context-evidence?${new URLSearchParams({ connectionId, revision, path })})`;
  const implementation: string[] = [],
    tests: string[] = [];
  const featurePaths = new Set(
    reached
      .filter(({ artifact }) => artifact.type === "feature")
      .map(({ artifact }) => artifact.path),
  );
  const symbolUsage = new Map<
    string,
    { symbol: string; features: Set<string> }
  >();
  for (const source of sources) {
    for (const ref of referencesByArtifact.get(source.id) ?? []) {
      if (!code.connectionId || !code.sourceGeneration) continue;
      const query = new URLSearchParams({
        connectionId: code.connectionId,
        sourceGeneration: String(code.sourceGeneration),
        rev: ref.revision,
      });
      const encodedPath = ref.path.split("/").map(encodeURIComponent).join("/");
      const citation = `[${ref.path}:${ref.line}${ref.symbol ? ` · ${ref.symbol}` : ""} @ ${ref.revision}](${base}/code/blob/${encodedPath}?${query}#L${ref.line})`;
      if (!ref.testFile && ref.symbol && featurePaths.has(source.path)) {
        const usage = symbolUsage.get(citation) ?? {
          symbol: ref.symbol,
          features: new Set<string>(),
        };
        usage.features.add(source.path);
        symbolUsage.set(citation, usage);
      }
      (ref.testFile ? tests : implementation).push(
        `${ref.testFile ? "Run" : "Review"} ${citation} (referenced by ${contextCitation(source.path)}).\n\n    ${ref.text.split("\n")[0]}`,
      );
    }
  }
  const dependencies = reached.map(
    ({ edge }) =>
      `${contextCitation(edge.source)} ${edge.relationship} ${contextCitation(edge.target)}.`,
  );
  const acceptance = reached
    .filter(({ artifact }) => artifact.type === "acceptance-evidence")
    .map(
      ({ artifact }) =>
        `Check ${artifact.title ?? artifact.path}: ${contextCitation(artifact.path)}.`,
    );
  const risks = [];
  for (const [citation, { symbol, features }] of symbolUsage) {
    if (features.size < 2) continue;
    const scope =
      features.size === 2 ? "both features" : `all ${features.size} features`;
    risks.push(
      `Changing ${symbol} could affect ${scope}: ${[...features].sort().map(contextCitation).join(", ")}. Each references ${citation}. Check each workflow before rollout.`,
    );
  }
  return [
    "## Implementation work",
    ...(implementation.length
      ? implementation
      : ["No linked implementation was verified."]),
    "## Tests to run",
    ...(tests.length ? tests : ["No linked test was verified."]),
    "## Dependencies",
    ...(dependencies.length
      ? dependencies
      : ["No connected dependency was found."]),
    "## Acceptance evidence",
    ...(acceptance.length
      ? acceptance
      : ["No connected acceptance record was found."]),
    "## Risks and evidence gaps",
    ...risks,
    ...notes,
    "Linked code and tests identify work to review. Test execution and acceptance outcomes are unverified.",
  ].join("\n\n");
}
