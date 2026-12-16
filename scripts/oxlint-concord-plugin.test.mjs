import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "..");

function createFixtureRunner(dir, config = ".oxlintrc.json") {
  return (name, source) => {
    const filePath = join(dir, name);
    writeFileSync(filePath, source);
    const res = spawnSync(
      "pnpm",
      ["exec", "oxlint", "--deny-warnings", "--config", config, "--", filePath],
      { cwd: repoRoot, encoding: "utf8" },
    );
    return {
      status: res.status,
      output: res.stdout + res.stderr,
    };
  };
}

test("direct imports respect workspace boundaries", () => {
  const dir = mkdtempSync(join(tmpdir(), "concord-imports-"));
  try {
    for (const [workspace, source] of [
      ["apps/web", 'export * from "@concord/reporting/node"'],
      [
        "apps/runner",
        'export type { Account } from "@concord/database/schema"',
      ],
      ["packages/contracts", 'export * from "@concord/api"'],
      ["packages/policy", 'export * from "@concord/auth"'],
      [
        "apps/api",
        'export { createGitHubProvider as factory } from "@concord/git/github"',
      ],
      [
        "apps/worker",
        'import * as git from "@concord/git"; git.createGitForgeProvider();',
      ],
    ]) {
      mkdirSync(join(dir, workspace, "src"), { recursive: true });
      writeFileSync(join(dir, workspace, "src/imports.ts"), source);
    }
    mkdirSync(join(dir, "scripts"));
    for (const file of [".oxlintrc.json", "scripts/oxlint-concord-plugin.mjs"])
      copyFileSync(join(repoRoot, file), join(dir, file));
    const result = spawnSync(
      join(repoRoot, "node_modules/.bin/oxlint"),
      ["apps", "packages"],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(
      result.stdout.match(/no-restricted-imports/g)?.length,
      5,
      result.stdout,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("React Compiler opt-ins require stricter lint checks", () => {
  const dir = mkdtempSync(join(tmpdir(), "concord-compiler-"));
  try {
    writeFileSync(
      join(dir, ".oxlintrc.json"),
      JSON.stringify({ extends: [join(repoRoot, ".oxlintrc.json")] }),
    );
    const src = join(dir, "apps/web/src");
    mkdirSync(src, { recursive: true });
    const component = `export function Clock() { "use memo"; return <p>{Date.now()}</p>; }`;
    writeFileSync(join(src, "clock.tsx"), component);
    writeFileSync(join(src, "formatted-message.tsx"), component);
    writeFileSync(
      join(src, "ordinary.tsx"),
      component.replace('"use memo";', ""),
    );
    const result = spawnSync(
      join(repoRoot, "node_modules/.bin/oxlint"),
      ["--format", "json", "apps"],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const { diagnostics } = JSON.parse(result.stdout);
    assert.deepEqual(
      diagnostics.map(({ filename, code }) => `${filename}: ${code}`).sort(),
      [
        "apps/web/src/clock.tsx: concord(require-compiler-lint)",
        "apps/web/src/formatted-message.tsx: react(purity)",
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UI lint enforces shared styling and accessible composition", () => {
  const dir = mkdtempSync(join(repoRoot, "apps/web/lint-fixture-"));
  try {
    const lint = createFixtureRunner(dir, ".oxlintrc.ui.json");
    const source = (props) => `import { Button } from "@/components/ui/button";
      export const action = <Button ${props}>Save</Button>;`;

    const valid = lint(
      "layout.tsx",
      source('variant="outline" className="mt-2 md:w-full"'),
    );
    assert.equal(valid.status, 0, valid.output);

    const invalid = lint(
      "overrides.tsx",
      source('className="hover:bg-primary p-[13px]" style={{ padding: 4 }}'),
    );
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.output, /shadcn\(no-restyle\)/);
    assert.match(
      invalid.output,
      /"hover:bg-primary" is not allowed on <Button>/,
    );
    assert.match(invalid.output, /shadcn\(no-arbitrary-values\)/);
    assert.match(invalid.output, /shadcn\(no-inline-styles\)/);

    const imports = `
      import { Button as Action } from "@/components/ui/button";
      import { Avatar, AvatarFallback } from "@/components/ui/avatar";
      import { TabsList, TabsTrigger } from "@/components/ui/tabs";
      import { DialogContent } from "@/components/ui/dialog";
    `;
    const composed = lint(
      "composed.tsx",
      `${imports}
      export const view = <>
        <Action size="icon-sm" aria-label="Save"><SaveIcon /></Action>
        <Action size="icon"><SaveIcon /><span className="sr-only">Save</span></Action>
        <Action><SaveIcon data-icon="inline-start" />Save</Action>
        <Avatar><AvatarFallback>AB</AvatarFallback></Avatar>
        <TabsList>{items.map(item => <TabsTrigger key={item} />)}</TabsList>
        <DialogContent className="flex flex-col gap-2 text-2xs" />
        <div className="h-4 w-4/5" />
        <button className="bg-primary" aria-label="Select primary color" />
        <span className="inline-flex rounded-md border bg-card px-2">Ctrl K</span>
      </>`,
    );
    assert.equal(composed.status, 0, composed.output);

    const broken = lint(
      "broken.tsx",
      `${imports}
      import { Button } from "@ui-sdk/react/button";
      export const view = <>
        <Action size="icon"><SaveIcon className="size-4" /></Action>
        <Action><SaveIcon />Save</Action>
        <Avatar />
        <TabsTrigger />
        <DialogContent className="md:z-50" />
        <div className="h-4 w-4 space-y-3 text-[17px]" />
        <hr />
        <div className="animate-pulse" />
      </>`,
    );
    for (const diagnostic of [
      "no-restricted-imports",
      "shadcn(no-arbitrary-values)",
      "space-y-3",
      "Give icon buttons",
      "Button size variant",
      "Use data-icon",
      "Include AvatarFallback",
      "inside TabsList",
      "control stacking",
      "Use size-4",
      "Use Separator",
      "Use Skeleton",
    ])
      assert.ok(
        broken.output.includes(diagnostic),
        `${diagnostic}: ${broken.output}`,
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("oxlint flags explicit any and double type assertions in non-test files", () => {
  const dir = mkdtempSync(join(tmpdir(), "concord-oxlint-"));
  try {
    const lintFixture = createFixtureRunner(dir);

    const doubleCast = lintFixture(
      "double-cast.ts",
      `export function parse(v: { a: number }) {\n  return (v as unknown as { b: string }).b;\n}\n`,
    );
    assert.notEqual(doubleCast.status, 0);
    assert.match(doubleCast.output, /concord\(no-double-type-assertion\)/);

    const parenthesizedCast = lintFixture(
      "paren-cast.ts",
      `export function parse(v: { a: number }) {\n  return ((v as unknown) as { b: string }).b;\n}\n`,
    );
    assert.notEqual(parenthesizedCast.status, 0);
    assert.match(
      parenthesizedCast.output,
      /concord\(no-double-type-assertion\)/,
    );

    const nonUnknownDoubleCast = lintFixture(
      "object-double-cast.ts",
      `export function parse(v: { a: number }) {\n  return (v as object as { b: string }).b;\n}\n`,
    );
    assert.notEqual(nonUnknownDoubleCast.status, 0);
    assert.match(
      nonUnknownDoubleCast.output,
      /concord\(no-double-type-assertion\)/,
    );

    const explicitAny = lintFixture(
      "explicit-any.ts",
      `export function parse(v: any) {\n  return v;\n}\n`,
    );
    assert.notEqual(explicitAny.status, 0);
    assert.match(explicitAny.output, /no-explicit-any/);

    const testFile = lintFixture(
      "fixture.test.ts",
      `export const fake = ({} as unknown as { a: number });\n`,
    );
    assert.equal(testFile.status, 0, testFile.output);

    const cleanFile = lintFixture(
      "clean.ts",
      `export function parse(v: unknown): string {\n  return typeof v === "string" ? v : "";\n}\n`,
    );
    assert.equal(cleanFile.status, 0, cleanFile.output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
