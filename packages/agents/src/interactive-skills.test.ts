import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { expect, test } from "vitest";
import { discoverRepoSkills } from "./interactive.js";

test("skill discovery reads the conversation's worktree and skips linked and oversized instructions", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-skills-"));
  try {
    const worktree = join(root, "worktree");
    await mkdir(join(worktree, "skills", "review"), { recursive: true });
    await writeFile(join(worktree, "AGENTS.md"), "Repository instructions");
    await writeFile(join(worktree, "skills", "review", "SKILL.md"), 'name: "Review"\nRead the diff');
    await writeFile(join(worktree, "skills", "SKILL.md"), "x".repeat(64_001));
    await writeFile(join(root, "outside.md"), "Outside the worktree");
    await symlink(join(root, "outside.md"), join(worktree, "CLAUDE.md"));
    const skills = await discoverRepoSkills(new NodeExecutionEnv({ cwd: worktree }), BACKGROUND_CONTEXT);
    expect(skills).toEqual([
      { path: "AGENTS.md", name: "AGENTS.md", content: "Repository instructions" },
      { path: "skills/review/SKILL.md", name: "Review", content: 'name: "Review"\nRead the diff' },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
