import { describe, expect, test } from "vitest";
import { deriveCommandGrantPattern, matchesCommandGrant } from "./grants.js";

describe("command grant patterns", () => {
  test("derives pnpm and npm script/subcommand patterns and matches subsequent invocations", () => {
    const pnpmTest = deriveCommandGrantPattern({
      executable: "pnpm",
      arguments: ["test", "--run", "src/foo.test.ts"],
      workingDirectory: ".",
    });
    expect(pnpmTest).toEqual({
      executable: "pnpm",
      commandPrefix: ["test"],
      matchKey: JSON.stringify(["pnpm", "test"]),
      commandPattern: "pnpm test",
    });
    expect(
      matchesCommandGrant(
        {
          executable: "pnpm",
          arguments: ["test", "--watch=false"],
          workingDirectory: ".",
        },
        pnpmTest,
      ),
    ).toBe(true);
    expect(
      matchesCommandGrant(
        {
          executable: "pnpm",
          arguments: ["build"],
          workingDirectory: ".",
        },
        pnpmTest,
      ),
    ).toBe(false);

    const pnpmExec = deriveCommandGrantPattern({
      executable: "pnpm",
      arguments: ["exec", "vitest", "run", "a.test.ts"],
      workingDirectory: ".",
    });
    expect(pnpmExec).toEqual({
      executable: "pnpm",
      commandPrefix: ["exec", "vitest"],
      matchKey: JSON.stringify(["pnpm", "exec", "vitest"]),
      commandPattern: "pnpm exec vitest",
    });
    expect(
      matchesCommandGrant(
        {
          executable: "pnpm",
          arguments: ["exec", "vitest", "run", "b.test.ts"],
          workingDirectory: ".",
        },
        pnpmExec,
      ),
    ).toBe(true);
    expect(
      matchesCommandGrant(
        {
          executable: "pnpm",
          arguments: ["exec", "eslint", "."],
          workingDirectory: ".",
        },
        pnpmExec,
      ),
    ).toBe(false);
  });

  test("derives git subcommand patterns without matching other git subcommands", () => {
    const gitDiff = deriveCommandGrantPattern({
      executable: "git",
      arguments: ["diff", "--stat", "HEAD"],
      workingDirectory: ".",
    });
    expect(gitDiff).toEqual({
      executable: "git",
      commandPrefix: ["diff"],
      matchKey: JSON.stringify(["git", "diff"]),
      commandPattern: "git diff",
    });
    expect(
      matchesCommandGrant(
        {
          executable: "git",
          arguments: ["diff", "--cached"],
          workingDirectory: ".",
        },
        gitDiff,
      ),
    ).toBe(true);
    expect(
      matchesCommandGrant(
        {
          executable: "git",
          arguments: ["add", "-A"],
          workingDirectory: ".",
        },
        gitDiff,
      ),
    ).toBe(false);
  });

  test("derives executable-only pattern when first argument is a flag or absent", () => {
    const nodeEval = deriveCommandGrantPattern({
      executable: "node",
      arguments: ["-e", "console.log(1)"],
      workingDirectory: ".",
    });
    expect(nodeEval).toEqual({
      executable: "node",
      commandPrefix: [],
      matchKey: JSON.stringify(["node"]),
      commandPattern: "node",
    });
    expect(
      matchesCommandGrant(
        {
          executable: "node",
          arguments: ["--version"],
          workingDirectory: ".",
        },
        nodeEval,
      ),
    ).toBe(true);
  });
});
