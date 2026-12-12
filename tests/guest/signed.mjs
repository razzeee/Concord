import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createDestinationReader } from "../../apps/runner/dist/command-destination.js";
import { createSecretDelivery } from "../../apps/runner/dist/command-secret.js";
import { digestCommandRequest } from "../../packages/contracts/dist/index.js";
import {
  verifyExecutionAuthority,
  consumePrivateResponse,
  verifyCommandPreparationAuthority,
} from "../../packages/commands/dist/execution.js";
import {
  recordCommandSourceDelivery,
  finishCommandSourceDelivery,
} from "../../packages/commands/dist/source-preparation.js";
import { createDatabase } from "../../packages/database/dist/index.js";
import { createRunnerApp } from "../../apps/runner/dist/app.js";
import { createCommandSources } from "../../apps/runner/dist/command-sources.js";
import {
  initializeGuestJournal,
  verifyRestoredJournal,
} from "../../apps/runner/dist/command-bootstrap.js";
import { createHostCommandRuntime } from "../../apps/runner/dist/command-host-runtime.js";
import { createCommandRunnerClient } from "../../apps/worker/dist/commands.js";

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const body = JSON.parse((await lines.next()).value);
const root = process.env.CONCORD_ARTIFACT_DIR;
const checkoutRoot = join(root, "runner");
const mode = process.argv[2];
if (mode === "retry") await verifyRestoredJournal(checkoutRoot);
else await initializeGuestJournal(checkoutRoot, "fresh");
const sources = await createCommandSources(
  join(checkoutRoot, "command-sources"),
  { localRepository: () => join(root, "preview") },
);
const token = randomUUID();
const key = randomBytes(32).toString("base64");
const { db, pool } = createDatabase(process.env.TEST_DATABASE_URL);
const journalPath = join(checkoutRoot, "command-runtime", "runtime.sqlite");
const journal = new DatabaseSync(journalPath);
if (
  process.env.TEST_GUEST_ACCEPTANCE &&
  !body.secretGrant &&
  !body.destinationGrant
) {
  process.env.CONCORD_ARTIFACT_DIR = join(root, "missing-artifacts");
  const unavailable = await createHostCommandRuntime({ root: checkoutRoot });
  try {
    assert.equal(await unavailable.available(), false);
  } finally {
    await unavailable.close();
    process.env.CONCORD_ARTIFACT_DIR = root;
  }
}
let claims = 0;
const consumePrivate = async (...args) => {
  claims++;
  if (mode === "before") throw Error("disconnected before claim");
  const bytes = await consumePrivateResponse(
    db,
    ...args,
    Buffer.alloc(32, 9).toString("base64"),
  );
  if (mode === "after" && bytes) {
    bytes.fill(0);
    throw Error("disconnected after claim");
  }
  return bytes;
};
const runtime = await createHostCommandRuntime({
  root: checkoutRoot,
  secretRoot: root,
  consumePrivate,
});
const runner = await createRunnerApp({
  checkoutRoot,
  token,
  logger: false,
  commands: {
    signingKeys: { v1: key },
    verifyDecision: (...args) => verifyExecutionAuthority(db, ...args),
    verifyPreparation: (id, request) =>
      verifyCommandPreparationAuthority(db, id, request),
    sources,
    runtime,
  },
});
try {
  const url = await runner.listen({ host: "127.0.0.1", port: 0 });
  const client = createCommandRunnerClient(url, token, { keyId: "v1", key });
  assert(await client.available());
  const {
    workspaceId,
    analysisSessionId,
    attemptId,
    commandRequestId: commandId,
  } = body.command;
  const job = {
    workspaceId,
    analysisSessionId,
    attemptId,
    commandId,
    operationId: body.executionOperationId,
    policyDecisionId: body.policyDecisionId,
  };
  if (mode !== "retry") {
    assert.equal(
      (await client.execute(body)).version,
      "command-preparation-required-v1",
    );
    const delivery = await recordCommandSourceDelivery(
      db,
      job,
      [],
      body.command.sources.map((source) => ({
        ...source,
        credentialEncrypted: null,
      })),
    );
    const prepared = await client.prepare(delivery);
    assert.equal(prepared.state, "prepared", JSON.stringify(prepared));
    await finishCommandSourceDelivery(db, job, delivery, prepared);
    if (body.secretGrant) {
      const deliver = createSecretDelivery(journal, root, consumePrivate);
      const changed = structuredClone(body);
      changed.command.command.arguments = ["-e", "process.exit(0)"];
      await assert.rejects(
        deliver(changed, async () => assert.fail()),
        /command_secret_unavailable/,
      );
      const other = structuredClone(body);
      other.command.workspaceId = randomUUID();
      other.objectPrefix = other.objectPrefix.replace(
        body.command.workspaceId,
        other.command.workspaceId,
      );
      other.commandDigest = await digestCommandRequest(other.command);
      await assert.rejects(client.execute(other));
      other.secretGrant.commandDigest = other.commandDigest;
      if (body.secretGrant.name !== null)
        await assert.rejects(
          deliver(other, async () => assert.fail()),
          /ENOENT/,
        );
    }
  }
  const pending = client.execute(body);
  if (process.argv[2] === "cancel") {
    const event = await Promise.race([
      lines.next(),
      pending.then(() => assert.fail("command ended before cancellation")),
    ]);
    assert.equal(event.value, "cancel");
    const cancelled = await client.cancel({
      version: "command-cancellation-v1",
      requestOperationId: randomUUID(),
      executionOperationId: body.executionOperationId,
      policyDecisionId: body.policyDecisionId,
      commandDigest: body.commandDigest,
    });
    assert.equal(cancelled.started, true);
  }
  const result = await pending;
  const receipt = join(root, "receipt.sha256");
  const digest = createHash("sha256")
    .update(JSON.stringify(result))
    .digest("hex");
  if (["before", "after", "receipt"].includes(mode)) {
    assert.equal(claims, 1);
    writeFileSync(receipt, digest);
    process.exit(75);
  }
  if (mode === "retry") {
    assert.equal(claims, 0);
    assert.equal(digest, readFileSync(receipt, "utf8"));
  }
  await verifyRestoredJournal(checkoutRoot);
  assert.deepEqual(await client.execute(body), result);
  assert(
    !readdirSync(join(checkoutRoot, "command-state")).includes(
      "execution-slot",
    ),
  );
  const reopened = new DatabaseSync(journalPath);
  try {
    if (body.secretGrant) {
      await assert.rejects(
        createSecretDelivery(
          reopened,
          root,
          consumePrivate,
        )(body, async () => assert.fail()),
        /command_secret_unavailable/,
      );
      assert(!readdirSync(root).includes("workspaces"));
    }
    if (body.destinationGrant) {
      assert.deepEqual(
        await createDestinationReader(reopened)(
          body,
          body.destinationGrant.origin + "/allowed",
          new AbortController().signal,
        ),
        { status: 403 },
      );
    }
  } finally {
    reopened.close();
  }
  process.stdout.write(JSON.stringify(result));
} finally {
  await runner.close();
  await runtime.close();
  sources.close();
  journal.close();
  await pool.end();
}
