import assert from "node:assert/strict";
import { test } from "node:test";
import { createVitest } from "vitest/node";
import { IntegrationSequencer } from "./integration-shards.mjs";

test("the integration shards cover each test exactly once regardless of discovery order", async (t) => {
  const vitest = await createVitest("test", {
    config: "vitest.workspace.config.ts",
    project: ["@concord/api", "@concord/worker"],
    cliExclude: ["**/dist/**"],
    watch: false,
  });
  t.after(() => vitest.close());
  const files = await vitest.globTestSpecifications();
  const count = 15;
  const selected = [];
  for (let index = 1; index <= count; index++) {
    const sequencer = new IntegrationSequencer({
      config: { root: vitest.config.root, shard: { index, count } },
    });
    const shard = await sequencer.shard(index % 2 ? files.toReversed() : files);
    assert.ok(shard.length);
    selected.push(...shard);
  }
  const assignments = Map.groupBy(selected, (file) => file.moduleId);
  assert.equal(assignments.size, files.length);
  const split = files.filter((file) => {
    const parts = assignments.get(file.moduleId);
    assert.ok(parts, file.moduleId);
    if (parts.length > 1) return true;
    assert.equal(parts[0].testNamePattern, undefined);
    return false;
  });
  const { testModules, unhandledErrors } = await vitest.collectTests(split);
  assert.deepEqual(unhandledErrors, []);
  assert.equal(testModules.length, split.length);
  for (const file of testModules) {
    const names = Array.from(file.children.allTests(), (item) => item.fullName);
    assert.ok(names.length, file.moduleId);
    names.push("new test", "suite > owner > anonymous publication");
    for (const name of names) {
      const matches = assignments
        .get(file.moduleId)
        .filter((part) => part.testNamePattern.test(name));
      assert.equal(matches.length, 1, name);
    }
  }
});
