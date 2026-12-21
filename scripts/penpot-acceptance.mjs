import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { Writable } from "node:stream";
import { createApp } from "../apps/api/dist/app.js";
import {
  createDatabase,
  migrateDatabase,
  users,
  workspaces,
  workspaceMemberships,
} from "../packages/database/dist/index.js";
import { bootstrapAdministrator } from "../packages/auth/dist/index.js";
import { createPenpotProvider } from "../packages/penpot/dist/index.js";
import {
  processPenpotSynchronization,
  processPenpotWebhookDelivery,
  reconcilePenpotSources,
} from "../apps/worker/dist/penpot.js";
import { createPenpotDocumentStorage } from "../apps/worker/dist/penpot-storage.js";

const base = process.env.PENPOT_TEST_URL;
assert.equal(
  base,
  "http://penpot-frontend:8080",
  "Run inside the disposable compose receiver",
);
assert.equal(new URL(process.env.DATABASE_URL).hostname, "werkli-postgres");
let cookie = "";
let token;
async function rpc(method, body = {}) {
  const response = await fetch(`${base}/api/main/methods/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Client": "werkli",
      ...(token ? { Authorization: `Token ${token}` } : { Cookie: cookie }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.headers.get("set-cookie"))
    cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .join("; ");
  const text = await response.text();
  assert(response.ok, `${method}: HTTP ${response.status}`);
  return text ? JSON.parse(text) : null;
}
async function until(label, test, timeout = 240_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await test();
    if (result) return result;
    await sleep(1000);
  }
  throw new Error(`Timed out: ${label}`);
}
await until("Penpot startup", async () => {
  try {
    return (
      await fetch(`${base}/api/main/methods/get-profile`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(2000),
      })
    ).ok;
  } catch {
    return false;
  }
});
const email = `acceptance-${randomUUID()}@example.com`;
const password = `Acceptance!1-${randomUUID()}`;
const prepared = await rpc("prepare-register-profile", {
  email,
  password,
  fullname: "Werkli Acceptance",
});
await rpc("register-profile", { token: prepared.token });
const profile = await rpc("login-with-password", { email, password });
const pat = await rpc("create-access-token", {
  name: "Werkli disposable qualification",
});
token = pat.token;
assert(token);
const file = await rpc("create-file", {
  name: "Acceptance design",
  projectId: profile.defaultProjectId,
});
const fileId = file.id;
let current = await rpc("get-file", { id: fileId });
const pageId = current.data.pages[0];
const zero = "00000000-0000-0000-0000-000000000000";
const boardId = randomUUID();
const flowId = randomUUID();
const componentId = randomUUID();
async function update(changes) {
  current = await rpc("get-file", { id: fileId });
  return rpc("update-file", {
    id: fileId,
    sessionId: randomUUID(),
    revn: current.revn,
    vern: current.vern,
    changes,
  });
}
const board = {
  ...current.data.pagesIndex[pageId].objects[zero],
  id: boardId,
  name: "Acceptance board",
  frameId: zero,
  parentId: zero,
  shapes: [],
  componentId,
  componentFile: fileId,
  componentRoot: true,
  mainInstance: true,
};
await update([
  {
    type: "add-obj",
    id: boardId,
    pageId,
    frameId: zero,
    parentId: zero,
    obj: board,
  },
  {
    type: "set-flow",
    id: flowId,
    pageId,
    params: { id: flowId, name: "Acceptance flow", startingFrame: boardId },
  },
  {
    type: "add-component",
    id: componentId,
    name: "Acceptance component",
    path: "",
    mainInstanceId: boardId,
    mainInstancePage: pageId,
  },
]);
await rpc("create-file-snapshot", {
  fileId,
  label: "Retained acceptance version",
});
console.log(
  "PASS real RPC user/PAT/file/board/flow/component/saved-version provisioned",
  { fileId, boardId, flowId, componentId },
);
const provider = createPenpotProvider(base, token);
const importedObjects = (await provider.readFile(fileId)).objects;
assert.deepEqual(
  new Set(importedObjects.map((item) => item.kind)),
  new Set(["file", "board", "flow", "component"]),
);
assert.deepEqual(
  new Set(importedObjects.map((item) => item.id)),
  new Set([fileId, boardId, flowId, componentId]),
);
for (const item of importedObjects) assert(item.sourceUrl.includes(fileId));
const tests = spawnSync(
  process.execPath,
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "packages/penpot/src/penpot.integration.test.ts",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      PENPOT_TEST_TOKEN: token,
      PENPOT_TEST_FILE_ID: fileId,
    },
  },
);
assert.equal(tests.status, 0, "Actual provider live integration suite failed");

await migrateDatabase(process.env.DATABASE_URL);
const database = createDatabase(process.env.DATABASE_URL);
const { db, pool } = database;
const encryptionKey = Buffer.alloc(32, 9).toString("base64");
let logs = "";
const app = await createApp({
  databaseUrl: process.env.DATABASE_URL,
  webOrigin: "http://callback:8080",
  publicApiUrl: "http://callback:8080",
  cookieSecure: false,
  repositoryEncryptionKey: encryptionKey,
  penpotProviderFactory: createPenpotProvider,
  forgejoProviderFactory: () => {
    throw new Error("Not used by Penpot acceptance");
  },
  logger: {
    stream: new Writable({
      write(chunk, _encoding, done) {
        logs += chunk.toString();
        done();
      },
    }),
  },
});
let nativeHeads = 0;
let nativePosts = 0;
app.addHook("onRequest", async (request) => {
  if (
    request.method === "HEAD" &&
    request.headers["user-agent"]?.includes("Java")
  )
    nativeHeads++;
  if (
    request.method === "POST" &&
    request.headers["user-agent"]?.startsWith("penpot/")
  )
    nativePosts++;
});
await app.listen({ host: "0.0.0.0", port: 4100 });
try {
  await bootstrapAdministrator(db, email, password);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email, password },
  });
  const werkliCookie = String(login.headers["set-cookie"]).split(";", 1)[0];
  const [user] = await db.select().from(users);
  const [workspace] = await db
    .insert(workspaces)
    .values({
      name: "Penpot acceptance",
      slug: `penpot-${randomUUID()}`,
      capabilities: ["core", "design"],
    })
    .returning();
  await db
    .insert(workspaceMemberships)
    .values({ workspaceId: workspace.id, userId: user.id, roles: ["admin"] });
  const path = `/api/workspaces/${workspace.id}/penpot`;
  async function api(method, url, payload, status = 200) {
    const response = await app.inject({
      method,
      url,
      headers: { cookie: werkliCookie },
      payload,
    });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }
  await api("PUT", path, { baseUrl: base, token });
  const { source } = await api("POST", `${path}/sources`, { fileId }, 202);
  const { url: callback } = await api("POST", `${path}/webhook`);
  const hook = await rpc("create-webhook", {
    teamId: profile.defaultTeamId,
    uri: callback,
    mtype: "application/json",
  });
  await rpc("update-webhook", {
    id: hook.id,
    uri: callback,
    mtype: "application/json",
    isActive: true,
  });
  assert(
    nativeHeads > 0,
    "Penpot must validate the callback with a real HEAD request",
  );
  assert.equal(
    (await fetch(`${callback}wrong`, { method: "HEAD" })).status,
    401,
  );
  assert.equal(
    (
      await fetch(`${callback}wrong`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    401,
  );
  console.log("PASS native create-webhook HEAD and invalid-secret rejection");

  const storage = await createPenpotDocumentStorage();
  const workerOptions = {
    encryptionKey,
    providerFactory: createPenpotProvider,
    storage,
  };
  const rows = async (query, args = []) => (await pool.query(query, args)).rows;
  const sourceRow = async () =>
    (await rows("select * from penpot_sources where id=$1", [source.id]))[0];
  async function synchronize(options = workerOptions) {
    const [job] = await rows(
      "select * from job_outbox where queue='penpot-synchronize' and payload->>'sourceId'=$1 order by created_at desc limit 1",
      [source.id],
    );
    assert(job, "API or webhook worker must persist the synchronization job");
    return processPenpotSynchronization(db, job.payload, job.id, options);
  }
  await synchronize();
  assert.equal((await sourceRow()).status, "current");
  const evidence = await rows(
    "select * from penpot_snapshots where source_id=$1",
    [source.id],
  );
  assert(evidence.length >= 2);
  for (const snapshot of evidence) {
    const path = join(process.env.WERKLI_ARTIFACT_DIR, snapshot.document_key);
    const content = await readFile(path);
    assert.equal(
      createHash("sha256").update(content).digest("hex"),
      snapshot.document_checksum,
    );
    assert.equal(Buffer.byteLength(content), snapshot.document_bytes);
    await storage.put(snapshot.document_key, content.toString("utf8"));
    await assert.rejects(
      storage.put(snapshot.document_key, "must not overwrite retained object"),
    );
    assert.deepEqual(await readFile(path), content);
  }
  console.log(
    "PASS real worker import and local artifact checksum/bytes/conditional-write qualification",
    { snapshots: evidence.length },
  );

  const changedAt = Date.now();
  await update([
    { type: "mod-page", id: pageId, name: "Native delayed update" },
  ]);
  console.log(
    "Waiting for native update-file batching, normally at least two minutes",
  );
  const delivery = await until(
    "native update-file POST",
    async () =>
      (
        await rows(
          "select * from penpot_webhook_deliveries where raw_body::jsonb->>'name'='update-file' and raw_body::jsonb->'props'->>'id'=$1 order by created_at desc limit 1",
          [fileId],
        )
      )[0],
    300_000,
  );
  assert(
    nativePosts > 0,
    "A native Penpot sender must POST over the Docker network",
  );
  assert.equal(
    delivery.checksum,
    createHash("sha256").update(delivery.raw_body).digest("hex"),
  );
  assert.equal((await sourceRow()).status, "stale");
  const deliveryCount = (
    await rows("select count(*)::int n from penpot_webhook_deliveries")
  )[0].n;
  const outboxCount = (await rows("select count(*)::int n from job_outbox"))[0]
    .n;
  for (let i = 0; i < 2; i++)
    assert.equal(
      (
        await fetch(callback, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: delivery.raw_body,
        })
      ).status,
      204,
    );
  assert.equal(
    (await rows("select count(*)::int n from penpot_webhook_deliveries"))[0].n,
    deliveryCount,
  );
  assert.equal(
    (await rows("select count(*)::int n from job_outbox"))[0].n,
    outboxCount,
  );
  await processPenpotWebhookDelivery(db, delivery.id, randomUUID());
  await processPenpotWebhookDelivery(db, delivery.id, randomUUID());
  assert.equal(
    (await rows("select count(*)::int n from job_outbox"))[0].n,
    outboxCount + 1,
  );
  await synchronize();
  assert.equal((await sourceRow()).status, "current");
  assert.equal(
    (await rpc("get-webhooks", { teamId: profile.defaultTeamId })).find(
      (item) => item.id === hook.id,
    ).errorCount,
    0,
  );
  console.log(
    "PASS native delayed POST, durable intake, duplicate POST/job idempotency",
    { delayMs: Date.now() - changedAt },
  );

  await rpc("update-webhook", {
    id: hook.id,
    uri: callback,
    mtype: "application/json",
    isActive: false,
  });
  await update([
    { type: "mod-page", id: pageId, name: "Polling recovery update" },
  ]);
  const beforePoll = await sourceRow();
  await pool.query(
    "update penpot_sources set next_poll_at='epoch' where id=$1",
    [source.id],
  );
  await reconcilePenpotSources(db);
  assert.equal((await sourceRow()).generation, beforePoll.generation + 1);
  const prior = beforePoll.current_snapshot_id;
  const failingStorage = await createPenpotDocumentStorage({
    WERKLI_ARTIFACT_DIR: join(
      process.env.WERKLI_ARTIFACT_DIR,
      evidence[0].document_key,
    ),
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt < 3)
      await assert.rejects(
        synchronize({ ...workerOptions, storage: failingStorage }),
        { code: "penpot_storage_unavailable" },
      );
    else await synchronize({ ...workerOptions, storage: failingStorage });
    assert.equal((await sourceRow()).current_snapshot_id, prior);
    assert.equal((await sourceRow()).attempts, attempt);
  }
  assert.equal((await sourceRow()).status, "failed");
  for (const old of evidence)
    assert.equal(
      (
        await rows(
          "select document_checksum from penpot_snapshots where id=$1",
          [old.id],
        )
      )[0].document_checksum,
      old.document_checksum,
    );
  await api("POST", `${path}/sources/${source.id}/synchronize`, undefined, 202);
  await synchronize();
  assert.equal((await sourceRow()).status, "current");
  assert.notEqual((await sourceRow()).current_snapshot_id, prior);
  console.log(
    "PASS missed-webhook polling, real storage failure x3, terminal failed state, retained evidence, owner retry recovery",
  );
  const callbackSecret = new URL(callback).pathname.split("/").at(-1);
  assert(
    logs.includes("incoming request"),
    "Production logging must be enabled for redaction qualification",
  );
  assert(
    !logs.includes(callbackSecret),
    "Callback bearer credential leaked in production logs",
  );
  assert(!logs.includes(token), "PAT leaked in production logs");
  assert(
    !JSON.stringify(await rows("select * from audit_events")).includes(
      callbackSecret,
    ),
  );
  console.log(
    "PASS callback/PAT log redaction and credential-free audit events",
  );
  console.log("PASS disposable live Penpot 2.19.5 acceptance");
} finally {
  await app.close();
  await pool.end();
}
