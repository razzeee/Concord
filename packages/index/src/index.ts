import type { ArtifactLink, ArtifactRelationship, ArtifactRelationshipType, ContextArtifact } from "@concord/contracts";

export interface ContextArtifactIndexRow extends Omit<ContextArtifact, "links" | "relationships"> {
  key: string;
  searchDocument: string;
}

export interface ContextLinkIndexRow extends ArtifactLink {
  key: string;
  sourceArtifactKey: string;
  sourcePath: string;
  resolvedTargetArtifactKey: string | null;
  resolvedTargetPath: string | null;
}

export interface ContextRelationshipIndexRow extends ArtifactRelationship {
  key: string;
  sourceArtifactKey: string;
  sourcePath: string;
  resolvedTargetArtifactKey: string | null;
  resolvedTargetPath: string | null;
}

export interface ContextIndex {
  artifacts: ContextArtifactIndexRow[];
  links: ContextLinkIndexRow[];
  relationships: ContextRelationshipIndexRow[];
}

export interface ContextNeighborhoodNode {
  artifact: ContextArtifactIndexRow;
  distance: number;
}

export interface ContextNeighborhoodDistanceGroup {
  distance: number;
  nodes: ContextNeighborhoodNode[];
}

export interface ContextNeighborhood {
  rootPath: string;
  depth: number;
  nodes: ContextNeighborhoodNode[];
  edges: ContextRelationshipIndexRow[];
  groups: ContextNeighborhoodDistanceGroup[];
}

export interface ContextNeighborhoodOptions {
  depth: number;
  relationshipTypes?: readonly ArtifactRelationshipType[];
}

function artifactKey(path: string): string {
  return `artifact:${path}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function scalarValues(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return [String(value)];
  if (Array.isArray(value)) return value.flatMap(scalarValues);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().flatMap((key) => scalarValues((value as Record<string, unknown>)[key]));
  }
  return [];
}

function normalizeSearch(parts: readonly string[]): string {
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function compareRelationships(left: ContextRelationshipIndexRow, right: ContextRelationshipIndexRow): number {
  return compareText(left.sourcePath, right.sourcePath)
    || compareText(left.type, right.type)
    || compareText(left.target, right.target)
    || compareText(left.resolvedTargetPath ?? "", right.resolvedTargetPath ?? "")
    || compareText(left.key, right.key);
}

export function deriveContextIndex(input: readonly ContextArtifact[]): ContextIndex {
  const sortedInput = input.slice().sort((left, right) => compareText(left.path, right.path));
  const artifacts = sortedInput.map((artifact): ContextArtifactIndexRow => {
    const { links: _links, relationships: _relationships, ...fields } = artifact;
    return {
      ...fields,
      key: artifactKey(artifact.path),
      searchDocument: normalizeSearch([
        artifact.id ?? "",
        artifact.title ?? "",
        artifact.path,
        ...artifact.owners.slice().sort(),
        ...scalarValues(artifact.properties),
        artifact.markdown,
      ]),
    };
  });

  const byPath = new Map(artifacts.map((artifact) => [artifact.path, artifact]));
  const links = sortedInput.flatMap((artifact) => artifact.links.map((link): ContextLinkIndexRow => {
    const source = byPath.get(artifact.path)!;
    const resolved = link.targetPath === null ? undefined : byPath.get(link.targetPath);
    return {
      ...link,
      key: `link:${JSON.stringify([artifact.path, link.start, link.end, link.kind, link.target])}`,
      sourceArtifactKey: source.key,
      sourcePath: artifact.path,
      resolvedTargetArtifactKey: resolved?.key ?? null,
      resolvedTargetPath: resolved?.path ?? null,
    };
  })).sort((left, right) =>
    compareText(left.sourcePath, right.sourcePath)
    || left.start - right.start
    || left.end - right.end
    || compareText(left.key, right.key));

  const relationships = sortedInput.flatMap((artifact) => artifact.relationships.map((relationship, index): ContextRelationshipIndexRow => {
    const source = byPath.get(artifact.path)!;
    const resolved = relationship.targetPath === null ? undefined : byPath.get(relationship.targetPath);
    return {
      ...relationship,
      key: `relationship:${JSON.stringify([artifact.path, relationship.type, relationship.target, relationship.targetPath, index])}`,
      sourceArtifactKey: source.key,
      sourcePath: artifact.path,
      resolvedTargetArtifactKey: resolved?.key ?? null,
      resolvedTargetPath: resolved?.path ?? null,
    };
  })).sort(compareRelationships);

  return { artifacts, links, relationships };
}

export function traverseContextNeighborhood(
  index: ContextIndex,
  rootPath: string,
  options: ContextNeighborhoodOptions,
): ContextNeighborhood {
  if (!Number.isInteger(options.depth) || options.depth < 1 || options.depth > 3) {
    throw new RangeError("Context neighborhood depth must be an integer from 1 through 3");
  }

  const artifactsByKey = new Map(index.artifacts.map((artifact) => [artifact.key, artifact]));
  const root = index.artifacts.find((artifact) => artifact.path === rootPath);
  if (!root) throw new Error(`Context artifact not found: ${rootPath}`);

  const allowedTypes = options.relationshipTypes === undefined ? null : new Set(options.relationshipTypes);
  const relationships = index.relationships
    .filter((relationship) => allowedTypes === null || allowedTypes.has(relationship.type))
    .slice()
    .sort(compareRelationships);
  const adjacency = new Map<string, ContextRelationshipIndexRow[]>();
  for (const relationship of relationships) {
    if (relationship.resolvedTargetArtifactKey === null) continue;
    for (const key of new Set([relationship.sourceArtifactKey, relationship.resolvedTargetArtifactKey])) {
      const edges = adjacency.get(key) ?? [];
      edges.push(relationship);
      adjacency.set(key, edges);
    }
  }

  const distances = new Map([[root.key, 0]]);
  const queue = [root.key];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const currentKey = queue[cursor]!;
    const distance = distances.get(currentKey)!;
    if (distance >= options.depth) continue;
    for (const relationship of adjacency.get(currentKey) ?? []) {
      const otherKey = relationship.sourceArtifactKey === currentKey
        ? relationship.resolvedTargetArtifactKey!
        : relationship.sourceArtifactKey;
      if (distances.has(otherKey)) continue;
      distances.set(otherKey, distance + 1);
      queue.push(otherKey);
      if (distances.size > 500) throw new Error("Context neighborhood exceeds the 500 node limit");
    }
  }

  const nodes = [...distances].map(([key, distance]): ContextNeighborhoodNode => {
    const artifact = artifactsByKey.get(key);
    if (!artifact) throw new Error(`Context index relationship references unknown artifact key: ${key}`);
    return { artifact, distance };
  }).sort((left, right) => compareText(left.artifact.path, right.artifact.path));

  const visited = new Set(distances.keys());
  const edges = relationships.filter((relationship) => relationship.resolvedTargetArtifactKey === null
    ? visited.has(relationship.sourceArtifactKey)
    : visited.has(relationship.sourceArtifactKey) && visited.has(relationship.resolvedTargetArtifactKey));
  if (edges.length > 1_000) throw new Error("Context neighborhood exceeds the 1,000 edge limit");

  const groups = Array.from({ length: options.depth + 1 }, (_, distance): ContextNeighborhoodDistanceGroup => ({
    distance,
    nodes: nodes.filter((node) => node.distance === distance),
  })).filter(({ nodes: groupedNodes }) => groupedNodes.length > 0);

  return { rootPath, depth: options.depth, nodes, edges, groups };
}
