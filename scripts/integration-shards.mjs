import { relative } from "node:path";
import { BaseSequencer } from "vitest/node";

const groups = {
  "apps/api/src/app.test.ts": [
    /command |account |delivery respects|.*publication/,
    /(?:delivery|published) gap scans|artifact |code |deployment |registration |legacy |automatic delivery|.*(?:Board|Undo|placement)|skipped /,
    /document |public |private |owner|organization|workspace |only |Retry |.*\bsigned |.*Git (?:reset|restoration|team)|GitLab /,
  ],
  "apps/api/src/bearer-workbench-write.test.ts": [
    /approved reads|public fetch|only the Schedule |only another reviewer /,
    /child |Run |a child |a structured |a discovered |a shared handoff|writes /,
  ],
  "apps/worker/src/service.test.ts": [
    /pg-boss |an |analysis |queued |provisioning /,
    /a |draft /,
  ],
};

function partitions(patterns) {
  const excluded = [];
  const matches = patterns.map((pattern) => {
    const prefix = ` > (?:${pattern.source})`;
    const match = new RegExp(`^${excluded.join("")}.*${prefix}`, "s");
    excluded.push(`(?!.*${prefix})`);
    return match;
  });
  return [...matches, new RegExp(`^${excluded.join("")}`, "s")];
}

function intersect(partition, selector) {
  if (!selector) return partition;
  const search = selector.sticky ? "" : "(?s:.*?)";
  return new RegExp(
    `(?=(?s-im:${partition.source}))${search}(?:${selector.source})`,
    selector.flags,
  );
}

const seconds = {
  "apps/api/src/workbench-search.test.ts": 43,
  "apps/api/src/acp-bridge-integration.test.ts": 40,
  "apps/api/src/app.test.ts": 38,
  "apps/worker/src/service.test.ts": 34,
  "apps/api/src/bearer-workbench-write.test.ts": 30,
  "apps/api/src/platform-extensions.test.ts": 24,
  "apps/api/src/workbench-command-grants.test.ts": 18,
  "apps/api/src/schedules.test.ts": 16,
  "apps/api/src/invitations.test.ts": 10,
  "apps/api/src/workspace-imports.test.ts": 10,
  "apps/api/src/penpot.test.ts": 9,
  "apps/api/test/command-dispatch.test.ts": 8,
  "apps/worker/src/penpot.test.ts": 8,
  "apps/api/src/workbench-handoff.test.ts": 6,
  "apps/worker/src/workspace-imports.test.ts": 6,
  "apps/api/src/personal-runners.test.ts": 5,
};

export class IntegrationSequencer extends BaseSequencer {
  async shard(files) {
    const { index, count } = this.ctx.config.shard;
    const shards = Array.from({ length: count }, () => ({
      load: 0,
      files: [],
    }));
    const entries = files.map((file) => {
      const path = relative(this.ctx.config.root, file.moduleId);
      return { file, path, cost: seconds[path] ?? 2 };
    });
    entries.sort((a, b) => b.cost - a.cost || a.path.localeCompare(b.path));
    for (const { file, path, cost } of entries) {
      const patterns =
        groups[path] && count >= groups[path].length + 1
          ? partitions(groups[path])
          : [undefined];
      for (const partition of patterns) {
        const shard = shards.reduce((a, b) => (a.load <= b.load ? a : b));
        shard.load += cost;
        shard.files.push(
          partition
            ? file.project.createSpecification(file.moduleId, {
                ...file,
                testNamePattern: intersect(
                  partition,
                  file.testNamePattern ?? this.ctx.getGlobalTestNamePattern(),
                ),
              })
            : file,
        );
      }
    }
    return shards[index - 1].files;
  }
}
