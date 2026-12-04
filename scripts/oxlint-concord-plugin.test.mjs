import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "..");

function createFixtureRunner(dir) {
  return (name, source) => {
    const filePath = join(dir, name);
    writeFileSync(filePath, source);
    const res = spawnSync(
      "pnpm",
      [
        "exec",
        "oxlint",
        "--deny-warnings",
        "--config",
        ".oxlintrc.json",
        "--",
        filePath,
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    return {
      status: res.status,
      output: res.stdout + res.stderr,
    };
  };
}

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
