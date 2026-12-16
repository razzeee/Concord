import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { checkBoundaries } from "./architecture.mjs";

function check(files, manifests = {}) {
  const root = mkdtempSync(join(tmpdir(), "concord-boundaries-"));
  function write(path, source) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  try {
    for (const [file, source] of Object.entries(files)) {
      const [group, name] = file.split("/");
      const dir = `${group}/${name}`;
      write(
        `${dir}/package.json`,
        JSON.stringify({
          name: `@concord/${name}`,
          ...manifests[name],
          exports:
            group === "packages"
              ? {
                  ".": "./dist/index.js",
                  ...(name === "auth"
                    ? { "./workspace-roles": "./dist/workspace-roles.js" }
                    : {}),
                }
              : undefined,
        }),
      );
      write(
        `${dir}/tsconfig.json`,
        JSON.stringify({
          compilerOptions: {
            moduleResolution: "Bundler",
            paths: {
              "@/*": ["./src/*"],
              "shared/*": ["../../packages/contracts/src/*"],
            },
          },
        }),
      );
      write(file, source);
    }
    return checkBoundaries(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the generated browser client cannot reach database types through a lazy alias", () => {
  expect(
    check({
      "apps/web/src/api/generated/client.ts":
        'export const load = () => import("shared/bridge");',
      "packages/contracts/src/bridge.ts":
        'export type { Account } from "@concord/contracts";',
      "packages/contracts/src/index.ts":
        'export type Account = import("@concord/database").Account;',
      "packages/database/src/index.ts": "export type Account = string;",
    }),
  ).toEqual([
    expect.stringMatching(
      /generated\/client.ts:1.*bridge.ts:1.*contracts\/src\/index.ts:1.*database\/src\/index.ts/,
    ),
  ]);
});

test("workspace cycles include type re-exports and lazy imports in separate files", () => {
  const files = {
    "packages/first/src/index.ts":
      'export type { Role } from "@concord/second";',
    "packages/second/src/index.ts": "export type Role = string;",
    "packages/second/src/load.ts":
      'export const load = () => import("@concord/third");',
    "packages/third/src/index.ts": "export const value = 1;",
  };
  expect(check(files)).toEqual([]);
  const errors = check({
    ...files,
    "packages/third/src/index.ts": 'export * from "@concord/first";',
  });
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("Workspace cycle:");
  expect(errors[0]).toContain("packages/first/src/index.ts:1");
  expect(errors[0]).toContain("packages/second/src/load.ts:1");
  expect(errors[0]).toContain("packages/third/src/index.ts:1");
});

test("package dependencies cannot point into apps by manifest, relative path or name", () => {
  expect(
    check(
      {
        "apps/api/src/index.ts": "export const app = {};",
        "packages/contracts/src/index.ts":
          'export * from "../../../apps/api/src/index.js";',
        "packages/policy/src/index.ts": 'import "@concord/api";',
      },
      { contracts: { dependencies: { "@concord/api": "workspace:*" } } },
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/contracts\/package.json.*@concord\/api/),
      expect.stringMatching(/contracts\/src\/index.ts:1.*apps\/api/),
      expect.stringMatching(/policy\/src\/index.ts:1.*@concord\/api/),
    ]),
  );
});

test("incomplete paths fail with their importer instead of dropping graph edges", () => {
  expect(
    check({
      "apps/web/src/app.ts": `import "@/missing"; import("@concord/unknown"); export * from "./gone.js"; import(target); import "shared/gone";`,
      "packages/contracts/src/types.ts": "export {};",
    }),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/app.ts:1.*@\/missing/),
      expect.stringMatching(/app.ts:1.*@concord\/unknown/),
      expect.stringMatching(/app.ts:1.*gone.js/),
      expect.stringMatching(/app.ts:1.*computed/),
      expect.stringMatching(/app.ts:1.*shared\/gone/),
      expect.stringMatching(/contracts\/package.json.*index.ts/),
    ]),
  );
});

test(
  "the production graph includes every protected root",
  { timeout: 30000 },
  () => {
    expect(
      checkBoundaries(dirname(import.meta.dirname), [
        "apps/web/src/api/generated/",
        "apps/api/",
        "apps/worker/",
        "apps/runner/",
        "packages/policy/",
        "packages/git/",
        "packages/auth/",
        "packages/database/",
      ]),
    ).toEqual([]);
  },
);

test("apps can use the registry but cannot select a concrete provider through a barrel or namespace", () => {
  const registry = {
    "packages/git/src/index.ts":
      'import {createGitLabProvider} from "./gitlab.js"; export * from "./gitlab.js"; export const createGitForgeProvider = () => createGitLabProvider();',
    "packages/git/src/gitlab.ts": "export function createGitLabProvider() {}",
    "apps/api/src/use.ts":
      'import * as git from "@concord/git"; git.createGitForgeProvider();',
  };
  expect(check(registry)).toEqual([]);
  expect(
    check({
      ...registry,
      "apps/api/src/direct.ts": 'import "../../../packages/git/src/gitlab.js";',
      "apps/api/src/barrel.ts":
        'export {createGitLabProvider as make} from "@concord/git";',
      "apps/api/src/use.ts":
        'import * as git from "@concord/git"; git.createGitLabProvider();',
      "apps/api/src/lazy.ts":
        'const git = await import("@concord/git"); git["createGitLabProvider"]();',
      "apps/api/src/destructure.ts":
        'const { createGitLabProvider } = await import("@concord/git");',
    }),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/direct.ts:1.*gitlab.ts/),
      expect.stringMatching(/barrel.ts:1.*createGitLabProvider/),
      expect.stringMatching(/use.ts:1.*createGitLabProvider/),
      expect.stringMatching(/lazy.ts:1.*createGitLabProvider/),
      expect.stringMatching(/destructure.ts:1.*createGitLabProvider/),
    ]),
  );
});

test("policy can use roles and the Runner can use local journals, but neither can reach application storage", () => {
  const files = {
    "packages/policy/src/index.ts":
      'import type { Role } from "@concord/auth/workspace-roles";',
    "packages/auth/src/index.ts": 'export * from "@concord/database";',
    "packages/auth/src/workspace-roles.ts": "export type Role = string;",
    "apps/runner/src/journal.ts":
      'import "node:sqlite"; import "@concord/commands";',
    "packages/commands/src/index.ts": 'import "node:fs";',
    "packages/database/src/index.ts": "export const db = {};",
  };
  expect(check(files)).toEqual([]);
  expect(
    check({
      ...files,
      "packages/auth/src/workspace-roles.ts": 'export * from "./index.js";',
      "packages/commands/src/index.ts": 'export * from "@concord/database";',
    }),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/policy.*workspace-roles.*auth\/src\/index.ts/),
      expect.stringMatching(/runner.*commands.*database/),
    ]),
  );
});

test("only the Runner execution paths can open a command guest, while the API can stage a diff", () => {
  const files = {
    "packages/agents/src/index.ts":
      "export function openCommandGuest() {} export function stageWorkbenchDiff() {}",
    "apps/api/src/diff.ts":
      'import { stageWorkbenchDiff } from "@concord/agents";',
    "apps/runner/src/preview.ts":
      'import { openCommandGuest } from "@concord/agents";',
  };
  expect(check(files)).toEqual([]);
  expect(
    check({
      ...files,
      "apps/api/src/execute.ts":
        'import { openCommandGuest as launch } from "@concord/agents";',
    }),
  ).toEqual([expect.stringMatching(/execute.ts:1.*openCommandGuest/)]);
});
