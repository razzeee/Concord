import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { createDatabase } from "../../packages/database/dist/index.js";
import { createRunnerApp } from "../../apps/runner/dist/app.js";
import { createWorkbenchRuntime } from "../../apps/runner/dist/workbench-runtime.js";
import {
  createCommandRunnerClient,
  processCommandExecution,
} from "../../apps/worker/dist/commands.js";

const { ROOT, TEST_DATABASE_URL, API, RUNNER_VERIFICATION_TOKEN } = process.env;
const { db, pool } = createDatabase(TEST_DATABASE_URL);
const token = randomUUID();
const key = randomBytes(32).toString("base64");
const checkoutRoot = join(ROOT, "runner");
process.env.CONCORD_ARTIFACT_DIR = join(ROOT, "artifacts");
const runner = await createRunnerApp({
  token,
  checkoutRoot,
  logger: false,
  commands: {
    signingKeys: { v1: key },
    workbench: createWorkbenchRuntime(checkoutRoot),
    async claimWorkbench(decision, operationId, signedBodyDigest) {
      const claim = (digest) =>
        fetch(
          `${API}/api/internal/command-policy-decisions/${decision}/claim-workbench`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${RUNNER_VERIFICATION_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ operationId, signedBodyDigest: digest }),
          },
        );
      assert.equal((await claim("0".repeat(64))).status, 403);
      const response = await claim(signedBodyDigest);
      assert.equal(response.status, 200);
      assert.equal((await claim(signedBodyDigest)).status, 403);
      return response.json();
    },
  },
});
try {
  const url = await runner.listen({ host: "127.0.0.1", port: 0 });
  const { rows } = await pool.query(
    "select payload from job_outbox where queue='command-execute' and payload->>'commandId'=$1",
    [process.argv[2]],
  );
  assert.equal(rows.length, 1);
  await processCommandExecution(
    db,
    rows[0].payload,
    createCommandRunnerClient(url, token, { keyId: "v1", key }),
  );
} finally {
  await runner.close();
  await pool.end();
}
