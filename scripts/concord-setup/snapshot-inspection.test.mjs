import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("installed inspection runs with source scripts only, without checkout dist or node_modules", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-installed-inspection-"));
  try {
    await cp(new URL("../", import.meta.url), join(root, "scripts"), {
      recursive: true,
    });
    const id = "11111111-1111-4111-8111-111111111111";
    const image = `localhost/test@sha256:${"a".repeat(64)}`;
    const result = spawnSync(
      process.execPath,
      [join(root, "scripts/concord-setup/trusted-inspection.mjs")],
      {
        cwd: root,
        env: { PATH: "/usr/bin:/bin" },
        encoding: "utf8",
        input: JSON.stringify({
          kind: "render",
          deployment: {
            installationId: id,
            poolId: id,
            sourceStoreId: id,
            serviceUid: 1001,
            serviceGid: 1001,
            commandImage: image,
            images: Object.fromEntries(
              ["api", "worker", "runner", "web", "postgres", "forgejo"].map(
                (role) => [role, image],
              ),
            ),
          },
        }),
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.match(output.compose, /services:/);
    assert.equal(output.services.runner.user, "1001:1001");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
