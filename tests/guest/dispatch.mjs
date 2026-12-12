import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createDatabase } from "../../packages/database/dist/index.js";
import { createRunnerApp } from "../../apps/runner/dist/app.js";
import { initializeGuestJournal } from "../../apps/runner/dist/command-bootstrap.js";
import { createHostCommandRuntime } from "../../apps/runner/dist/command-host-runtime.js";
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
if (!existsSync(checkoutRoot))
  await initializeGuestJournal(checkoutRoot, "fresh");
const host = await createHostCommandRuntime({ root: checkoutRoot });
const runtime = createWorkbenchRuntime(checkoutRoot, host.available);
const slot = join(checkoutRoot, "command-state", "workbench-slot");
const mode = process.argv[3];
if (mode === "interrupt") {
  const execute = runtime.execute;
  runtime.execute = (body, claim, checkpoint, lease) =>
    execute(
      body,
      claim,
      (result) => {
        checkpoint(result);
        process.exit(77);
      },
      lease,
    );
} else if (mode === "recover") {
  assert(existsSync(slot));
  runtime.execute = async () =>
    assert.fail("recovery attempted another launch");
}
const runner = await createRunnerApp({
  token,
  checkoutRoot,
  logger: false,
  commands: {
    signingKeys: { v1: key },
    workbench: runtime,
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
      const session = await pool.query(
        "update analysis_sessions set stale_at=now() where id=(select analysis_session_id from command_executions where operation_id=$1) returning id",
        [operationId],
      );
      assert.equal(session.rowCount, 1);
      assert.equal((await claim(signedBodyDigest)).status, 403);
      await pool.query(
        "update analysis_sessions set stale_at=null where id=$1",
        [session.rows[0].id],
      );
      const response = await claim(signedBodyDigest);
      assert.equal(response.status, 200);
      assert.equal((await claim(signedBodyDigest)).status, 403);
      return response.json();
    },
  },
});
try {
  const url = await runner.listen({ host: "127.0.0.1", port: 0 });
  if (mode === "recover") assert(!existsSync(slot));
  const { rows } = await pool.query(
    "select payload from job_outbox where queue='command-execute' and payload->>'commandId'=$1",
    [process.argv[2]],
  );
  const denied = process.argv[3] === "denied";
  assert.equal(rows.length, denied ? 0 : 1);
  if (!denied)
    await processCommandExecution(
      db,
      rows[0].payload,
      createCommandRunnerClient(url, token, { keyId: "v1", key }),
    );
} finally {
  await runner.close();
  await host.close();
  await pool.end();
}
