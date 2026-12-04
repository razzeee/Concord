import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("every Docker build stage installing pnpm has a stage-scoped pinned PNPM argument", async () => {
  for (const path of ["../../Dockerfile", "../../apps/web/Dockerfile"]) {
    const dockerfile = await readFile(new URL(path, import.meta.url), "utf8");
    const globals = new Map(),
      stages = new Map();
    let scope = globals,
      stage,
      checked = 0;
    for (const instruction of dockerfile
      .replace(/\\\r?\n/g, " ")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))) {
      const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(
        instruction,
      );
      if (from) {
        stage = from[2] ?? from[1];
        scope = new Map(stages.get(from[1]) ?? []);
        stages.set(stage, scope);
      }
      const arg = /^ARG\s+(\w+)(?:=(.*))?$/.exec(instruction);
      if (arg) scope.set(arg[1], arg[2] ?? globals.get(arg[1]));
      if (
        /^RUN\s/.test(instruction) &&
        instruction.includes("pnpm@") &&
        instruction.includes("PNPM_VERSION")
      ) {
        assert.ok(stage, `${path}: pnpm installation outside a stage`);
        assert.equal(
          scope.get("PNPM_VERSION"),
          "10.33.2",
          `${path}: ${stage} must redeclare its PNPM version`,
        );
        checked++;
      }
    }
    assert.ok(checked > 0, `${path}: no pnpm installation instruction checked`);
  }
});
