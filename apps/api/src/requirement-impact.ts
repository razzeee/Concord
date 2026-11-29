import { and, arrayContained, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { applicationRepositoryPathSchema, type Capability, type RequirementImpact } from "@concord/contracts";
import { contextIndexRuns, indexedApplicationFiles, indexedApplicationSymbols, indexedContextArtifacts, indexedContextLinks,
  indexedContextRelationships, repositoryConnections, type createDatabase } from "@concord/database";

type Reader = Pick<ReturnType<typeof createDatabase>["db"], "select">;

export function requirementVersions(db: Reader, workspaceId: string, stableId: string, capabilities: Capability[], revisions?: string[]) {
  return db.select({ id: indexedContextArtifacts.id, runId: contextIndexRuns.id, revision: contextIndexRuns.revision, path: indexedContextArtifacts.path,
    ...(revisions ? { text: indexedContextArtifacts.markdown } : {}) }).from(indexedContextArtifacts)
    .innerJoin(contextIndexRuns, eq(contextIndexRuns.id, indexedContextArtifacts.runId))
    .innerJoin(repositoryConnections, and(eq(repositoryConnections.id, contextIndexRuns.connectionId), eq(repositoryConnections.workspaceId, workspaceId)))
    .where(and(eq(contextIndexRuns.workspaceId, workspaceId), eq(contextIndexRuns.status, "completed"), isNull(repositoryConnections.deletedAt),
      eq(repositoryConnections.kind, "context"), eq(indexedContextArtifacts.stableId, stableId), eq(indexedContextArtifacts.type, "requirement"),
      eq(indexedContextArtifacts.authoritative, true), arrayContained(indexedContextArtifacts.capabilities, capabilities),
      revisions ? inArray(contextIndexRuns.revision, revisions) : undefined))
    .orderBy(desc(contextIndexRuns.createdAt), desc(contextIndexRuns.revision));
}

export async function compareRequirement(db: Reader, workspaceId: string, stableId: string, capabilities: Capability[],
  selection: { before: string; after: string }, code: { runId?: string | null; revision?: string | null; unavailableReason?: string | null }): Promise<RequirementImpact | null> {
  const versions = await requirementVersions(db, workspaceId, stableId, capabilities, [selection.before, selection.after]);
  const before = versions.find(version => version.revision === selection.before);
  const after = versions.find(version => version.revision === selection.after);
  if (!before || !after) return null;
  const notes = new Set<string>();
  const dependencies = await db.select({ id: indexedContextArtifacts.id, path: indexedContextArtifacts.path, title: indexedContextArtifacts.title,
    relationship: indexedContextRelationships.type }).from(indexedContextRelationships)
    .innerJoin(indexedContextArtifacts, eq(indexedContextArtifacts.id, indexedContextRelationships.sourceArtifactId))
    .where(and(eq(indexedContextRelationships.runId, after.runId), eq(indexedContextRelationships.resolvedTargetArtifactId, after.id),
      eq(indexedContextArtifacts.type, "feature"), eq(indexedContextArtifacts.authoritative, true), arrayContained(indexedContextArtifacts.capabilities, capabilities)))
    .orderBy(asc(indexedContextArtifacts.path), asc(indexedContextRelationships.key));
  const links = dependencies.length ? await db.select().from(indexedContextLinks).where(and(eq(indexedContextLinks.runId, after.runId),
    eq(indexedContextLinks.kind, "markdown"), inArray(indexedContextLinks.sourceArtifactId, dependencies.map(item => item.id)))).orderBy(asc(indexedContextLinks.start)) : [];
  const references = links.filter(link => link.target.startsWith("app:")).flatMap(link => {
    const [path, symbol, extra] = link.target.slice(4).split("#");
    if (!applicationRepositoryPathSchema.safeParse(path).success || extra !== undefined || symbol === "") {
      notes.add(`Invalid application reference: ${link.target}`);
      return [];
    }
    return [{ featureId: link.sourceArtifactId, path: path!, symbol: symbol ?? null }];
  });
  const files = code.runId && references.length ? await db.select({ id: indexedApplicationFiles.id, path: indexedApplicationFiles.path, content: indexedApplicationFiles.content }).from(indexedApplicationFiles)
    .where(and(eq(indexedApplicationFiles.runId, code.runId), inArray(indexedApplicationFiles.path, references.map(reference => reference.path)))) : [];
  const names = references.flatMap(reference => reference.symbol ? [reference.symbol] : []);
  const symbols = files.length && names.length ? await db.select({ fileId: indexedApplicationSymbols.fileId, name: indexedApplicationSymbols.name, startLine: indexedApplicationSymbols.startLine }).from(indexedApplicationSymbols)
    .where(and(eq(indexedApplicationSymbols.runId, code.runId!), inArray(indexedApplicationSymbols.fileId, files.map(file => file.id)), inArray(indexedApplicationSymbols.name, names))) : [];
  const codeRevision = code.runId ? code.revision ?? null : null;
  if (!codeRevision) notes.add(code.unavailableReason ?? "Application index unavailable.");
  const features = dependencies.map(feature => ({
    path: feature.path, revision: after.revision, text: feature.title ?? feature.path, relationship: feature.relationship,
    references: references.filter(reference => reference.featureId === feature.id && codeRevision).flatMap(reference => {
      const file = files.find(item => item.path === reference.path);
      const matches = symbols.filter(symbol => symbol.fileId === file?.id && symbol.name === reference.symbol);
      if (!file || (reference.symbol && matches.length !== 1)) {
        notes.add(`Unresolved application reference: ${reference.path}${reference.symbol ? `#${reference.symbol}` : ""}`);
        return [];
      }
      const line = matches[0]?.startLine ?? 1;
      return [{ path: file.path, revision: codeRevision!, symbol: reference.symbol, line, text: file.content.split("\n").slice(line - 1, line + 2).join("\n"),
        testFile: /(?:^|\/)(?:tests?|__tests__)\//.test(file.path) || /\.(?:test|spec)\.[^/]+$/.test(file.path) }];
    }),
  }));
  if (!features.length) notes.add("No directly linked feature was found in the after revision.");
  if (!features.some(feature => feature.references.some(reference => reference.testFile))) notes.add("No linked test was verified in the application index.");
  notes.add("A recorded relationship identifies work to review. It does not establish that the code implements the change or that a test passes.");
  return { before: { path: before.path, revision: before.revision, text: before.text! }, after: { path: after.path, revision: after.revision, text: after.text! },
    codeRevision, features, notes: [...notes] };
}
