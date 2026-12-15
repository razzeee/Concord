import type {
  ApplicationRepositorySnapshotFile,
  ApplicationSymbolKind,
  ArtifactLink,
  ArtifactRelationship,
  ArtifactRelationshipType,
  ContextArtifact,
} from "@concord/contracts";
import { createHash } from "node:crypto";
import ts from "typescript";

export interface ApplicationFileIndexRow extends ApplicationRepositorySnapshotFile {
  key: string;
  checksum: string;
  searchDocument: string;
}

export interface ApplicationSymbolIndexRow {
  key: string;
  fileKey: string;
  path: string;
  name: string;
  kind: ApplicationSymbolKind;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  searchDocument: string;
}

export interface ApplicationIndex {
  files: ApplicationFileIndexRow[];
  symbols: ApplicationSymbolIndexRow[];
}

export interface ContextArtifactIndexRow extends Omit<
  ContextArtifact,
  "links" | "relationships"
> {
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
  relationshipTypes?: readonly ArtifactRelationshipType[] | undefined;
}

function artifactKey(path: string): string {
  return `artifact:${path}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function scalarValues(value: unknown): string[] {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return [String(value)];
  if (Array.isArray(value)) return value.flatMap(scalarValues);
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .flatMap((key) => scalarValues((value as Record<string, unknown>)[key]));
  }
  return [];
}

function normalizeSearch(parts: readonly string[]): string {
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function applicationFileKey(path: string): string {
  return `file:${path}`;
}

function scriptKind(path: string): ts.ScriptKind | undefined {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (extension === ".ts") return ts.ScriptKind.TS;
  if (extension === ".tsx") return ts.ScriptKind.TSX;
  if ([".js", ".mjs", ".cjs"].includes(extension)) return ts.ScriptKind.JS;
  if (extension === ".jsx") return ts.ScriptKind.JSX;
  return undefined;
}

export function applicationSignals(path: string, content: string) {
  const signals: {
    label: string;
    value?: number;
    quote: string;
    line: number;
  }[] = [];
  const kind = scriptKind(path);
  if (kind === undefined || !/(<\w|const\s)/.test(content)) return signals;
  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    false,
    kind,
  );
  function lineAt(position: number) {
    return source.getLineAndCharacterOfPosition(position).line + 1;
  }
  function control(node: ts.JsxElement | ts.JsxSelfClosingElement) {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    const tag = opening.tagName.getText(source);
    function attribute(name: string) {
      for (const prop of opening.attributes.properties) {
        if (
          ts.isJsxAttribute(prop) &&
          prop.name.getText(source) === name &&
          prop.initializer &&
          ts.isStringLiteral(prop.initializer)
        )
          return prop.initializer;
      }
      return undefined;
    }
    const input =
      tag === "input" &&
      /^(submit|button)$/.test(attribute("type")?.text ?? "");
    if (!input && !["button", "Button", "a", "Link", "MenuItem"].includes(tag))
      return;
    if (
      tag === "a" &&
      !opening.attributes.properties.some(
        (p) =>
          ts.isJsxAttribute(p) &&
          ["href", "onClick"].includes(p.name.getText(source)),
      )
    )
      return;
    const literal =
      attribute("aria-label") ?? (input ? attribute("value") : undefined);
    if (literal) {
      const label = literal.text.trim();
      if (label && label.length <= 200)
        signals.push({
          line: lineAt(
            literal.getStart(source) + 1 + literal.text.indexOf(label),
          ),
          label,
          quote: label,
        });
      return;
    }
    if (!ts.isJsxElement(node)) return;
    let children = node.children;
    while (
      children.length === 1 &&
      children[0] &&
      ts.isJsxElement(children[0]) &&
      children[0].openingElement.tagName.getText(source) === "span"
    )
      children = children[0].children;
    const [text] = children;
    if (children.length !== 1 || !text || !ts.isJsxText(text)) return;
    const label = text.text.trim();
    if (label && label.length <= 200)
      signals.push({
        label,
        quote: label,
        line: lineAt(text.getFullStart() + text.text.indexOf(label)),
      });
  }
  function visit(node: ts.Node) {
    if (ts.isVariableDeclarationList(node) && node.flags & ts.NodeFlags.Const) {
      for (const declaration of node.declarations) {
        const { name, initializer } = declaration;
        if (
          !ts.isIdentifier(name) ||
          !initializer ||
          !ts.isNumericLiteral(initializer)
        )
          continue;
        const label = name.text
          .replace(/([a-z])([A-Z])/g, "$1 $2")
          .replaceAll("_", " ")
          .toLowerCase();
        if (
          /\b(days|weeks|months|minutes|hours)$/.test(label) &&
          /^\w+\s*=\s*\d+$/.test(declaration.getText(source))
        )
          signals.push({
            label,
            value: Number(initializer.text),
            quote: declaration.getText(source),
            line: lineAt(name.getStart(source)),
          });
      }
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))
      control(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return signals;
}

function symbolKind(node: ts.Node): ApplicationSymbolKind | undefined {
  if (ts.isFunctionDeclaration(node)) return "function";
  if (ts.isClassDeclaration(node)) return "class";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type_alias";
  if (ts.isEnumDeclaration(node)) return "enum";
  if (ts.isVariableDeclaration(node)) return "variable";
  if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node))
    return "method";
  return undefined;
}

function symbolName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))
    return node.name?.text;
  if (
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node)
  )
    return node.name.text;
  if (ts.isVariableDeclaration(node))
    return ts.isIdentifier(node.name) ? node.name.text : undefined;
  if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node))
    return node.name?.getText();
  return undefined;
}

export function deriveApplicationIndex(
  input: readonly ApplicationRepositorySnapshotFile[],
): ApplicationIndex {
  const files = input
    .slice()
    .sort((left, right) => compareText(left.path, right.path))
    .map((file): ApplicationFileIndexRow => ({
      ...file,
      key: applicationFileKey(file.path),
      checksum: createHash("sha256").update(file.content).digest("hex"),
      searchDocument: normalizeSearch([file.path, file.content]),
    }));
  const symbols = files
    .flatMap((file): ApplicationSymbolIndexRow[] => {
      const kind = scriptKind(file.path);
      if (kind === undefined) return [];
      const source = ts.createSourceFile(
        file.path,
        file.content,
        ts.ScriptTarget.Latest,
        true,
        kind,
      );
      const rows: ApplicationSymbolIndexRow[] = [];
      const visit = (node: ts.Node): void => {
        const extractedKind = symbolKind(node);
        const name = extractedKind === undefined ? undefined : symbolName(node);
        if (extractedKind !== undefined && name !== undefined) {
          const start = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          );
          const end = source.getLineAndCharacterOfPosition(node.end);
          rows.push({
            key: `symbol:${JSON.stringify([file.path, extractedKind, name, start.line + 1, start.character + 1, end.line + 1, end.character + 1])}`,
            fileKey: file.key,
            path: file.path,
            name,
            kind: extractedKind,
            startLine: start.line + 1,
            startColumn: start.character + 1,
            endLine: end.line + 1,
            endColumn: end.character + 1,
            searchDocument: normalizeSearch([name, extractedKind, file.path]),
          });
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return rows;
    })
    .sort(
      (left, right) =>
        compareText(left.path, right.path) ||
        left.startLine - right.startLine ||
        left.startColumn - right.startColumn ||
        left.endLine - right.endLine ||
        left.endColumn - right.endColumn ||
        compareText(left.kind, right.kind) ||
        compareText(left.name, right.name),
    );
  return { files, symbols };
}

function compareRelationships(
  left: ContextRelationshipIndexRow,
  right: ContextRelationshipIndexRow,
): number {
  return (
    compareText(left.sourcePath, right.sourcePath) ||
    compareText(left.type, right.type) ||
    compareText(left.target, right.target) ||
    compareText(
      left.resolvedTargetPath ?? "",
      right.resolvedTargetPath ?? "",
    ) ||
    compareText(left.key, right.key)
  );
}

export function deriveContextIndex(
  input: readonly ContextArtifact[],
): ContextIndex {
  const sortedInput = input
    .slice()
    .sort((left, right) => compareText(left.path, right.path));
  const artifacts = sortedInput.map((artifact): ContextArtifactIndexRow => {
    const {
      links: _links,
      relationships: _relationships,
      ...fields
    } = artifact;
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

  const byPath = new Map(
    artifacts.map((artifact) => [artifact.path, artifact]),
  );
  const links = sortedInput
    .flatMap((artifact) =>
      artifact.links.map((link): ContextLinkIndexRow => {
        const source = byPath.get(artifact.path)!;
        const resolved =
          link.targetPath === null ? undefined : byPath.get(link.targetPath);
        return {
          ...link,
          key: `link:${JSON.stringify([artifact.path, link.start, link.end, link.kind, link.target])}`,
          sourceArtifactKey: source.key,
          sourcePath: artifact.path,
          resolvedTargetArtifactKey: resolved?.key ?? null,
          resolvedTargetPath: resolved?.path ?? null,
        };
      }),
    )
    .sort(
      (left, right) =>
        compareText(left.sourcePath, right.sourcePath) ||
        left.start - right.start ||
        left.end - right.end ||
        compareText(left.key, right.key),
    );

  const relationships = sortedInput
    .flatMap((artifact) =>
      artifact.relationships.map(
        (relationship, index): ContextRelationshipIndexRow => {
          const source = byPath.get(artifact.path)!;
          const resolved =
            relationship.targetPath === null
              ? undefined
              : byPath.get(relationship.targetPath);
          return {
            ...relationship,
            key: `relationship:${JSON.stringify([artifact.path, relationship.type, relationship.target, relationship.targetPath, index])}`,
            sourceArtifactKey: source.key,
            sourcePath: artifact.path,
            resolvedTargetArtifactKey: resolved?.key ?? null,
            resolvedTargetPath: resolved?.path ?? null,
          };
        },
      ),
    )
    .sort(compareRelationships);

  return { artifacts, links, relationships };
}

export function traverseContextNeighborhood(
  index: ContextIndex,
  rootPath: string,
  options: ContextNeighborhoodOptions,
): ContextNeighborhood {
  if (
    !Number.isInteger(options.depth) ||
    options.depth < 1 ||
    options.depth > 3
  ) {
    throw new RangeError(
      "Context neighborhood depth must be an integer from 1 through 3",
    );
  }

  const artifactsByKey = new Map(
    index.artifacts.map((artifact) => [artifact.key, artifact]),
  );
  const root = index.artifacts.find((artifact) => artifact.path === rootPath);
  if (!root) throw new Error(`Context artifact not found: ${rootPath}`);

  const allowedTypes =
    options.relationshipTypes === undefined
      ? null
      : new Set(options.relationshipTypes);
  const relationships = index.relationships
    .filter(
      (relationship) =>
        allowedTypes === null || allowedTypes.has(relationship.type),
    )
    .slice()
    .sort(compareRelationships);
  const adjacency = new Map<string, ContextRelationshipIndexRow[]>();
  for (const relationship of relationships) {
    if (relationship.resolvedTargetArtifactKey === null) continue;
    for (const key of new Set([
      relationship.sourceArtifactKey,
      relationship.resolvedTargetArtifactKey,
    ])) {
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
      const otherKey =
        relationship.sourceArtifactKey === currentKey
          ? relationship.resolvedTargetArtifactKey!
          : relationship.sourceArtifactKey;
      if (distances.has(otherKey)) continue;
      distances.set(otherKey, distance + 1);
      queue.push(otherKey);
      if (distances.size > 500)
        throw new Error("Context neighborhood exceeds the 500 node limit");
    }
  }

  const nodes = [...distances]
    .map(([key, distance]): ContextNeighborhoodNode => {
      const artifact = artifactsByKey.get(key);
      if (!artifact)
        throw new Error(
          `Context index relationship references unknown artifact key: ${key}`,
        );
      return { artifact, distance };
    })
    .sort((left, right) =>
      compareText(left.artifact.path, right.artifact.path),
    );

  const visited = new Set(distances.keys());
  const edges = relationships.filter((relationship) =>
    relationship.resolvedTargetArtifactKey === null
      ? visited.has(relationship.sourceArtifactKey)
      : visited.has(relationship.sourceArtifactKey) &&
        visited.has(relationship.resolvedTargetArtifactKey),
  );
  if (edges.length > 1_000)
    throw new Error("Context neighborhood exceeds the 1,000 edge limit");

  const groups = Array.from(
    { length: options.depth + 1 },
    (_, distance): ContextNeighborhoodDistanceGroup => ({
      distance,
      nodes: nodes.filter((node) => node.distance === distance),
    }),
  ).filter(({ nodes: groupedNodes }) => groupedNodes.length > 0);

  return { rootPath, depth: options.depth, nodes, edges, groups };
}
