import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createCommandArtifactStore } from "../../packages/commands/dist/artifact-store.js";
import { verifyExecutionAuthority } from "../../packages/commands/dist/execution.js";
import { createDatabase } from "../../packages/database/dist/index.js";
import {
  createRunnerAppWithStubAdmission,
  guestRuntimeFixture,
} from "../../apps/runner/dist/command-runtime-fixtures.js";
import { createCommandRunnerClient } from "../../apps/worker/dist/commands.js";

const body = JSON.parse(readFileSync(0, "utf8"));
const root = process.env.CONCORD_ARTIFACT_DIR;
const store = createCommandArtifactStore();
const source = body.command.sources.find((source) => source.kind === "code");
const archive = execFileSync(
  "git",
  ["archive", "--format=tar.gz", source.revision],
  { cwd: join(root, "preview") },
);
const token = randomUUID();
const key = randomBytes(32).toString("base64");
const { db, pool } = createDatabase(process.env.TEST_DATABASE_URL);
const guest = guestRuntimeFixture(root, archive, store);
const runner = await createRunnerAppWithStubAdmission({
  checkoutRoot: join(root, "runner"),
  token,
  logger: false,
  commands: {
    signingKeys: { v1: key },
    verifyDecision: (...args) => verifyExecutionAuthority(db, ...args),
    sources: {
      prepare: async () => assert.fail("unexpected preparation"),
      recoverExecution: async () => ({
        version: "command-source-manifest-v1",
        executionOperationId: body.executionOperationId,
        descriptorDigest: createHash("sha256").update(archive).digest("hex"),
        sources: [
          {
            kind: "code",
            revision: source.revision,
            path: join(root, "preview"),
          },
        ],
      }),
      cleanup: async () => "completed",
      fence: async () => {},
      lock: async (_, action) => action(),
    },
    runtime: guest.runtime,
  },
});
try {
  const url = await runner.listen({ host: "127.0.0.1", port: 0 });
  const client = createCommandRunnerClient(url, token, { keyId: "v1", key });
  const result = await client.execute(body);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await client.execute(body), result);
  assert.equal(guest.launches, 1);
  process.stdout.write(JSON.stringify(result));
} finally {
  await runner.close();
  await pool.end();
}
