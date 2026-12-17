import assert from "node:assert/strict";
import { test } from "node:test";
import { createVitest } from "vitest/node";
import { IntegrationSequencer } from "./integration-shards.mjs";

async function assignmentsFor(vitest, files, selector) {
  const count = 14;
  const selected = [];
  for (let index = 1; index <= count; index++) {
    const sequencer = new IntegrationSequencer({
      config: { root: vitest.config.root, shard: { index, count } },
      getGlobalTestNamePattern: () => selector,
    });
    const shard = await sequencer.shard(index % 2 ? files.toReversed() : files);
    assert.ok(shard.length);
    selected.push(...shard);
  }
  return Map.groupBy(selected, (file) => file.moduleId);
}

test("the integration shards cover each selected test exactly once regardless of discovery order", async (t) => {
  const vitest = await createVitest("test", {
    config: "vitest.workspace.config.ts",
    project: ["@concord/api", "@concord/worker"],
    cliExclude: ["**/dist/**"],
    watch: false,
  });
  t.after(() => vitest.close());
  const files = await vitest.globTestSpecifications();
  const assignments = await assignmentsFor(vitest, files);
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
  assert.ok(split.length);
  const selector = /OWNER|command|^new test$/im;
  const filtered = await assignmentsFor(vitest, files, selector);
  const empty = await assignmentsFor(vitest, files, /NO_SUCH_TEST/);
  for (const file of testModules) {
    const names = Array.from(file.children.allTests(), (item) => item.fullName);
    assert.ok(names.length, file.moduleId);
    names.push(
      "new test",
      "suite > owner > anonymous publication",
      "suite > Command\nnew test",
    );
    for (const name of names) {
      const matches = (map) =>
        map.get(file.moduleId).map((part) => part.testNamePattern.test(name));
      const original = matches(assignments);
      assert.equal(original.filter(Boolean).length, 1, name);
      assert.deepEqual(
        matches(filtered),
        original.map((match) => match && selector.test(name)),
        name,
      );
      assert.ok(!matches(empty).some(Boolean), name);
    }
  }
});
