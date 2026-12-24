import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createVitest } from "vitest/node";
import { parse } from "yaml";
import { IntegrationSequencer } from "./integration-shards.mjs";

const workflow = new URL(
  "../.github/workflows/integration.yml",
  import.meta.url,
);
const { matrix } = parse(readFileSync(workflow, "utf8")).jobs.postgres.strategy;
const shards = matrix.include.map(({ shard }) => shard);

test("the integration matrix runs every shard exactly once", () => {
  assert.deepEqual(Object.keys(matrix), ["include"]);
  assert.deepEqual(
    shards.toSorted((a, b) => a - b),
    Array.from({ length: shards.length }, (_, i) => i + 1),
  );
});

async function assignmentsFor(vitest, files, selector) {
  const selected = [];
  for (const index of shards) {
    const sequencer = new IntegrationSequencer({
      config: {
        root: vitest.config.root,
        shard: { index, count: shards.length },
      },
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
    project: ["@werkli/api", "@werkli/worker"],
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
    if (file.moduleId.endsWith("/apps/api/src/app.test.ts")) {
      for (const part of assignments.get(file.moduleId)) {
        const count = names.filter((name) =>
          part.testNamePattern.test(name),
        ).length;
        assert.ok(
          count <= names.length / 2,
          `One shard runs ${count} of ${names.length} API tests`,
        );
      }
    }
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
