import type { ContextArtifact } from "@concord/contracts";
import { describe, expect, test } from "vitest";
import {
  deriveApplicationIndex,
  deriveContextIndex,
  traverseContextNeighborhood,
} from "./index.js";

function artifact(
  path: string,
  overrides: Partial<ContextArtifact> = {},
): ContextArtifact {
  const name = path.slice(path.lastIndexOf("/") + 1, -3);
  return {
    path,
    id: name,
    type: "feature",
    title: `${name} title`,
    status: "active",
    owners: ["owner@example.com"],
    capabilities: ["product"],
    properties: {},
    markdown: "",
    links: [],
    relationships: [],
    errors: [],
    authoritative: true,
    ...overrides,
  };
}

describe("deriveApplicationIndex", () => {
  test("derives a searchable file and its TypeScript function symbol", () => {
    const result = deriveApplicationIndex([
      {
        path: "src/greet.ts",
        content:
          "export function greet(name: string) {\n  return `Hello ${name}`;\n}\n",
        byteCount: 67,
        language: "typescript",
      },
    ]);

    expect(result.files).toEqual([
      expect.objectContaining({
        key: "file:src/greet.ts",
        path: "src/greet.ts",
        searchDocument: expect.stringContaining("Hello"),
        checksum: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    ]);
    expect(result.symbols).toEqual([
      expect.objectContaining({
        fileKey: "file:src/greet.ts",
        path: "src/greet.ts",
        name: "greet",
        kind: "function",
        startLine: 1,
        startColumn: 1,
        endLine: 3,
        endColumn: 2,
        searchDocument: expect.stringContaining("greet"),
      }),
    ]);
  });

  test("keeps unsupported text searchable without inventing symbols", () => {
    const result = deriveApplicationIndex([
      {
        path: "scripts/deploy.py",
        content: "def deploy_release():\n    return 'searchable-marker'\n",
        byteCount: 54,
        language: "python",
      },
    ]);

    expect(result.files[0]?.searchDocument).toContain("searchable-marker");
    expect(result.symbols).toEqual([]);
  });

  test("extracts supported declarations and orders files and symbols deterministically", () => {
    const declarations = {
      path: "src/declarations.tsx",
      content: [
        "export interface Account { id: string }",
        "export type AccountId = string;",
        "export enum State { Ready }",
        "export const accountId = '1';",
        "export class AccountService {",
        "  find() { return accountId; }",
        "}",
        "export function createAccount() { return <div />; }",
      ].join("\n"),
      byteCount: 248,
      language: "tsx",
    };
    const javascript = {
      path: "src/entry.mjs",
      content: "export function main() {}\n",
      byteCount: 26,
      language: "javascript",
    };

    const forward = deriveApplicationIndex([javascript, declarations]);
    const reverse = deriveApplicationIndex([declarations, javascript]);

    expect(forward).toEqual(reverse);
    expect(forward.files.map(({ path }) => path)).toEqual([
      declarations.path,
      javascript.path,
    ]);
    expect(forward.symbols.map(({ name, kind }) => [name, kind])).toEqual([
      ["Account", "interface"],
      ["AccountId", "type_alias"],
      ["State", "enum"],
      ["accountId", "variable"],
      ["AccountService", "class"],
      ["find", "method"],
      ["createAccount", "function"],
      ["main", "function"],
    ]);
  });

  test("changes derived rows when source changes", () => {
    const file = {
      path: "src/value.cjs",
      content: "const value = 1;\n",
      byteCount: 17,
      language: "javascript",
    };
    const before = deriveApplicationIndex([file]);
    const after = deriveApplicationIndex([
      { ...file, content: "const renamed = 2;\n", byteCount: 19 },
    ]);

    expect(after.files[0]?.checksum).not.toBe(before.files[0]?.checksum);
    expect(before.symbols[0]?.name).toBe("value");
    expect(after.symbols[0]?.name).toBe("renamed");
  });

  test("keeps duplicate symbol names distinct with accurate locations", () => {
    const result = deriveApplicationIndex([
      {
        path: "src/duplicate.js",
        content: "function same() {}\n\nfunction same() {\n  return true;\n}\n",
        byteCount: 56,
        language: "javascript",
      },
    ]);

    expect(
      result.symbols.map(
        ({ name, startLine, startColumn, endLine, endColumn }) => ({
          name,
          startLine,
          startColumn,
          endLine,
          endColumn,
        }),
      ),
    ).toEqual([
      { name: "same", startLine: 1, startColumn: 1, endLine: 1, endColumn: 19 },
      { name: "same", startLine: 3, startColumn: 1, endLine: 5, endColumn: 2 },
    ]);
    expect(new Set(result.symbols.map(({ key }) => key)).size).toBe(2);
  });
});

describe("deriveContextIndex", () => {
  test("derives stable path-ordered rows and normalized searchable scalar values", () => {
    const alpha = artifact("context/product/features/alpha.md", {
      id: "feature-alpha",
      title: "  Alpha\n feature  ",
      owners: ["z@example.com", "a@example.com"],
      properties: {
        ignored: { value: "Nested value", flags: [true, 42, null] },
        object: { unsupported: { still: "searchable" } },
      },
      markdown: "# Alpha\n\nBody   copy",
    });
    const beta = artifact("context/product/features/beta.md");

    const forward = deriveContextIndex([beta, alpha]);
    const reverse = deriveContextIndex([alpha, beta]);

    expect(forward).toEqual(reverse);
    expect(forward.artifacts.map(({ path }) => path)).toEqual([
      alpha.path,
      beta.path,
    ]);
    expect(forward.artifacts[0]).toMatchObject({
      key: `artifact:${alpha.path}`,
      searchDocument:
        "feature-alpha Alpha feature context/product/features/alpha.md a@example.com z@example.com true 42 Nested value searchable # Alpha Body copy",
    });
  });

  test("derives every link and resolves only parsed target paths present in the index", () => {
    const target = artifact("context/product/requirements/target.md", {
      type: "requirement",
    });
    const source = artifact("context/product/features/source.md", {
      links: [
        {
          kind: "markdown",
          label: "Target",
          target: "../requirements/target.md",
          targetPath: target.path,
          start: 20,
          end: 55,
        },
        {
          kind: "markdown-image",
          label: "Diagram",
          target: "../assets/diagram.png",
          targetPath: null,
          start: 60,
          end: 90,
        },
        {
          kind: "wikilink",
          label: "Missing",
          target: "missing",
          targetPath: null,
          start: 100,
          end: 111,
        },
        {
          kind: "embed",
          label: "Deleted",
          target: "deleted",
          targetPath: "context/design/screens/deleted.md",
          start: 120,
          end: 131,
        },
      ],
    });

    const result = deriveContextIndex([target, source]);

    expect(result.links.map(({ kind }) => kind)).toEqual([
      "markdown",
      "markdown-image",
      "wikilink",
      "embed",
    ]);
    expect(result.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourcePath: source.path,
          targetPath: target.path,
          resolvedTargetPath: target.path,
          resolvedTargetArtifactKey: `artifact:${target.path}`,
        }),
        expect.objectContaining({
          kind: "wikilink",
          target: "missing",
          targetPath: null,
          resolvedTargetPath: null,
          resolvedTargetArtifactKey: null,
        }),
        expect.objectContaining({
          kind: "embed",
          targetPath: "context/design/screens/deleted.md",
          resolvedTargetPath: null,
          resolvedTargetArtifactKey: null,
        }),
      ]),
    );
    expect(new Set(result.links.map(({ key }) => key)).size).toBe(4);
  });

  test("derives every typed relationship including broken targets", () => {
    const target = artifact("context/product/requirements/target.md", {
      type: "requirement",
    });
    const types = [
      "implements",
      "verified-by",
      "represented-by",
      "depends-on",
      "supersedes",
    ] as const;
    const source = artifact("context/product/features/source.md", {
      relationships: [
        ...types.map((type) => ({
          type,
          target: target.id!,
          targetPath: target.path,
        })),
        { type: "depends-on", target: "missing", targetPath: null },
      ],
    });

    const result = deriveContextIndex([source, target]);

    expect(result.relationships.map(({ type }) => type)).toEqual([
      "depends-on",
      "depends-on",
      "implements",
      "represented-by",
      "supersedes",
      "verified-by",
    ]);
    expect(
      result.relationships.filter(
        ({ resolvedTargetPath }) => resolvedTargetPath === target.path,
      ),
    ).toHaveLength(5);
    expect(result.relationships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "depends-on",
          target: "missing",
          targetPath: null,
          resolvedTargetArtifactKey: null,
        }),
      ]),
    );
    expect(new Set(result.relationships.map(({ key }) => key)).size).toBe(6);
  });
});

describe("traverseContextNeighborhood", () => {
  test("traverses in both directions, handles cycles, and exposes grouped distances", () => {
    const paths = ["alpha", "beta", "charlie", "delta", "outside"].map(
      (name) => `context/product/features/${name}.md`,
    );
    const [alphaPath, betaPath, charliePath, deltaPath, outsidePath] =
      paths as [string, string, string, string, string];
    const alpha = artifact(alphaPath, {
      relationships: [
        { type: "implements", target: "beta", targetPath: betaPath },
      ],
    });
    const beta = artifact(betaPath, {
      relationships: [
        { type: "depends-on", target: "charlie", targetPath: charliePath },
      ],
    });
    const charlie = artifact(charliePath, {
      relationships: [
        { type: "supersedes", target: "alpha", targetPath: alphaPath },
        { type: "represented-by", target: "delta", targetPath: deltaPath },
      ],
    });
    const delta = artifact(deltaPath, {
      relationships: [
        { type: "verified-by", target: "missing", targetPath: null },
      ],
    });
    const outside = artifact(outsidePath, {
      relationships: [
        { type: "verified-by", target: "missing-outside", targetPath: null },
      ],
    });
    const index = deriveContextIndex([outside, delta, charlie, beta, alpha]);

    const result = traverseContextNeighborhood(index, betaPath, { depth: 2 });

    expect(
      result.nodes.map(({ artifact: { path }, distance }) => [path, distance]),
    ).toEqual([
      [alphaPath, 1],
      [betaPath, 0],
      [charliePath, 1],
      [deltaPath, 2],
    ]);
    expect(
      result.groups.map(({ distance, nodes }) => [
        distance,
        nodes.map(({ artifact }) => artifact.path),
      ]),
    ).toEqual([
      [0, [betaPath]],
      [1, [alphaPath, charliePath]],
      [2, [deltaPath]],
    ]);
    expect(
      result.edges.map(({ sourcePath, type, target }) => [
        sourcePath,
        type,
        target,
      ]),
    ).toEqual([
      [alphaPath, "implements", "beta"],
      [betaPath, "depends-on", "charlie"],
      [charliePath, "represented-by", "delta"],
      [charliePath, "supersedes", "alpha"],
      [deltaPath, "verified-by", "missing"],
    ]);
    expect(
      result.edges.some(({ target }) => target === "missing-outside"),
    ).toBe(false);
    expect(new Set(result.nodes.map(({ artifact }) => artifact.key)).size).toBe(
      result.nodes.length,
    );
    expect(new Set(result.edges.map(({ key }) => key)).size).toBe(
      result.edges.length,
    );
  });

  test("applies relationship type filters while finding incoming and outgoing nodes", () => {
    const alphaPath = "context/product/features/alpha.md";
    const betaPath = "context/product/features/beta.md";
    const charliePath = "context/product/features/charlie.md";
    const index = deriveContextIndex([
      artifact(alphaPath, {
        relationships: [
          { type: "implements", target: "beta", targetPath: betaPath },
        ],
      }),
      artifact(betaPath, {
        relationships: [
          { type: "depends-on", target: "charlie", targetPath: charliePath },
        ],
      }),
      artifact(charliePath),
    ]);

    const result = traverseContextNeighborhood(index, betaPath, {
      depth: 3,
      relationshipTypes: ["implements"],
    });

    expect(result.nodes.map(({ artifact }) => artifact.path)).toEqual([
      alphaPath,
      betaPath,
    ]);
    expect(result.edges).toMatchObject([{ type: "implements" }]);
  });

  test.each([0, 4, 1.5])("rejects invalid depth %s", (depth) => {
    const root = artifact("context/product/features/root.md");
    expect(() =>
      traverseContextNeighborhood(deriveContextIndex([root]), root.path, {
        depth,
      }),
    ).toThrow("depth must be an integer from 1 through 3");
  });

  test("fails instead of truncating more than 500 nodes", () => {
    const rootPath = "context/product/features/root.md";
    const targets = Array.from({ length: 500 }, (_, index) =>
      artifact(
        `context/product/features/node-${String(index).padStart(3, "0")}.md`,
      ),
    );
    const root = artifact(rootPath, {
      relationships: targets.map((target) => ({
        type: "depends-on",
        target: target.id!,
        targetPath: target.path,
      })),
    });

    expect(() =>
      traverseContextNeighborhood(
        deriveContextIndex([root, ...targets]),
        rootPath,
        { depth: 1 },
      ),
    ).toThrow("500 node limit");
  });

  test("fails instead of truncating more than 1,000 edges", () => {
    const rootPath = "context/product/features/root.md";
    const targetPath = "context/product/features/target.md";
    const root = artifact(rootPath, {
      relationships: Array.from({ length: 1_001 }, (_, index) => ({
        type: "depends-on" as const,
        target: `target-${index}`,
        targetPath,
      })),
    });
    const target = artifact(targetPath);

    expect(() =>
      traverseContextNeighborhood(
        deriveContextIndex([root, target]),
        rootPath,
        { depth: 1 },
      ),
    ).toThrow("1,000 edge limit");
  });
});
