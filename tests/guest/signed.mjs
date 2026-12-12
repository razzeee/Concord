import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createDestinationReader } from "../../apps/runner/dist/command-destination.js";
import { createSecretDelivery } from "../../apps/runner/dist/command-secret.js";
import { digestCommandRequest } from "../../packages/contracts/dist/index.js";
import { createCommandArtifactStore } from "../../packages/commands/dist/artifact-store.js";
import { verifyExecutionAuthority } from "../../packages/commands/dist/execution.js";
import { createDatabase } from "../../packages/database/dist/index.js";
import {
  createRunnerAppWithStubAdmission,
  guestRuntimeFixture,
} from "../../apps/runner/dist/command-runtime-fixtures.js";
import { createCommandRunnerClient } from "../../apps/worker/dist/commands.js";

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const body = JSON.parse((await lines.next()).value);
const root = process.env.CONCORD_ARTIFACT_DIR;
const store = createCommandArtifactStore();
const source = body.command.sources.find((source) => source.kind === "code");
const archive = source.revision
  ? execFileSync("git", ["archive", "--format=tar.gz", source.revision], {
      cwd: join(root, "preview"),
    })
  : execFileSync("tar", ["-czf", "-", "--files-from=/dev/null"]);
const token = randomUUID();
const key = randomBytes(32).toString("base64");
const { db, pool } = createDatabase(process.env.TEST_DATABASE_URL);
const journalPath = join(root, "grants.sqlite");
const journal = new DatabaseSync(journalPath);
const guest = guestRuntimeFixture(root, archive, store, journal);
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
        sources: source.revision
          ? [
              {
                kind: "code",
                revision: source.revision,
                path: join(root, "preview"),
              },
            ]
          : [],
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
  if (body.secretGrant) {
    const deliver = createSecretDelivery(journal, root);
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
    await assert.rejects(
      deliver(other, async () => assert.fail()),
      /ENOENT/,
    );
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
  assert.deepEqual(await client.execute(body), result);
  assert.equal(guest.launches, 1);
  assert(!readdirSync(root).some((name) => name.startsWith("command-guest-")));
  const reopened = new DatabaseSync(journalPath);
  try {
    if (body.secretGrant) {
      await assert.rejects(
        createSecretDelivery(reopened, root)(body, async () => assert.fail()),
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
  journal.close();
  await pool.end();
}
