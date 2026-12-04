// Called by reference-recovery-test.sh on its disposable restored database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import { resolve } from "node:path";
import { createApp } from "../apps/api/dist/app.js";
import { createRunnerApp } from "../apps/runner/dist/app.js";
import { processRepositorySynchronization } from "../apps/worker/dist/service.js";
import {
  createRunnerRepositoryResolver,
  createForgejoProvider,
} from "../packages/git/dist/index.js";
import {
  createDatabase,
  analysisSessions,
  repositoryConnections,
} from "../packages/database/dist/index.js";
import {
  createSession,
  sessionCookieName,
} from "../packages/auth/dist/index.js";

const [directory, pin, advanced] = process.argv.slice(2);
const { db, pool } = createDatabase();
const token = randomUUID();
const runner = await createRunnerApp({
  token,
  checkoutRoot: resolve(directory, "runner"),
  allowLocalRepositories: true,
  logger: false,
});
const encryptionKey = process.env.REPOSITORY_ENCRYPTION_KEY;
const api = await createApp({
  databaseUrl: process.env.DATABASE_URL,
  webOrigin: "http://localhost",
  cookieSecure: false,
  repositoryEncryptionKey: encryptionKey,
  forgejoProviderFactory: createForgejoProvider,
  logger: false,
});
try {
  const base = await runner.listen({ host: "127.0.0.1", port: 0 });
  const resolver = createRunnerRepositoryResolver(base, token);
  const [session] = await db.select().from(analysisSessions);
  const repo = (await db.select().from(repositoryConnections)).find(
    (connection) => connection.kind === "context",
  );
  const cookie = await createSession(db, session.requestedByUserId);
  async function detail() {
    const response = await api.inject({
      url: `/api/workspaces/${session.workspaceId}/analysis-sessions/${session.id}`,
      cookies: { [sessionCookieName]: cookie.token },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().session;
  }
  async function synchronize() {
    await processRepositorySynchronization(
      db,
      {
        workspaceId: session.workspaceId,
        requestedByUserId: session.requestedByUserId,
        connectionId: repo.id,
        operationId: randomUUID(),
        generation: repo.generation,
        action: "repositories.manage",
      },
      "restore-drill",
      resolver,
      encryptionKey,
    );
    return (await db.select().from(repositoryConnections)).find(
      (connection) => connection.id === repo.id,
    );
  }
  assert.equal((await detail()).stale, false);
  assert.equal((await synchronize()).currentRevision, advanced);
  const changed = await detail();
  assert.equal(changed.stale, true);
  assert.equal(
    changed.sources.find((source) => source.kind === "context").revision,
    pin,
  );
  await rename(repo.url, `${repo.url}.offline`);
  assert.equal((await synchronize()).status, "unavailable");
  assert.equal(
    (await detail()).sources.find((source) => source.kind === "context")
      .revision,
    pin,
  );
  console.log(
    `PASS: restored session became stale at ${advanced}; original evidence ${pin} survived repository loss.`,
  );
} finally {
  await api.close();
  await runner.close();
  await pool.end();
}
