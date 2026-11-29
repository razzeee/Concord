// Run against a disposable migrated database, object bucket and Concord API/web.
// CONCORD_ROOT points at the built checkout providing the production services.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { once } from "node:events";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cp } from "node:fs/promises";
import { createServer } from "node:http";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

const root = process.env.CONCORD_ROOT;
const api = createRequire(join(root, "apps/api/package.json"));
const d = api("@concord/database");
const { eq } = api("drizzle-orm");
const { chromium } = createRequire(join(root, "package.json"))("@playwright/test");
const { commandRequestSchema, commandLimits } = api("@concord/contracts");
const { recordCommandRequest } = api("@concord/commands");
const { createCommandArtifactStore, retainWorkbenchCapture, readWorkbenchCapture } = api("@concord/commands/artifact-store");
const { createRunnerApp } = await import(join(root, "apps/runner/dist/app.js"));
const { openCommandStore } = await import(join(root, "apps/runner/dist/command-store.js"));
const { installEngineActivation, admitEngineAction, requirePodmanExecution } = await import(join(root, "apps/runner/dist/command-engine-state.js"));
const { processCommandExecution, createCommandRunnerClient } = await import(join(root, "apps/worker/dist/commands.js"));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const token = process.env.RUNNER_TOKEN;
const origin = process.env.WEB_ORIGIN;

function claim(body, operationId, signedBodyDigest) {
  return fetch(`${origin}/api/internal/command-policy-decisions/${body}/claim-workbench`, {
    method: "POST", headers: { authorization: `Bearer ${process.env.RUNNER_VERIFICATION_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ operationId, signedBodyDigest }),
  });
}

async function runner(directory, activation, key, execute) {
  // The trial supplies a disposable inventory; admission and operation history
  // still use the production SQLite transactions across process boundaries.
  const engineGuard = {
    admit: async (db, identity, effect) => admitEngineAction(db, activation, identity, effect),
    assert: async identity => {
      const db = new DatabaseSync(join(directory, "command-state/operations.sqlite"), { readOnly: true });
      try { requirePodmanExecution(db, activation, identity); } finally { db.close(); }
    },
  };
  const app = await createRunnerApp({ checkoutRoot: directory, token, logger: false, commands: {
    signingKeys: { trial: key }, engineGuard, claimWorkbench: async (...args) => (await claim(...args)).json(),
    workbench: { available: async () => true, execute, cancel: async () => ({ state: "unknown" }) },
  } });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  return { app, client: createCommandRunnerClient(url, token, { keyId: "trial", key }) };
}

async function seed(db, revision) {
  const password = randomUUID(), email = `review-${randomUUID()}@example.test`;
  await api("@concord/auth").bootstrapAdministrator(db, email, password);
  const [reviewer] = await db.update(d.users).set({ isAdministrator: false }).where(eq(d.users.email, email)).returning();
  const [owner] = await db.insert(d.users).values({ email: `owner-${randomUUID()}@example.test`, name: "Requester", passwordHash: "unused" }).returning();
  const [ws] = await db.insert(d.workspaces).values({ name: "Frozen input", slug: `capture-${randomUUID()}` }).returning();
  const workspaceId = ws.id;
  await db.insert(d.workspaceMemberships).values([{ workspaceId, userId: owner.id, role: "owner" }, { workspaceId, userId: reviewer.id, role: "reviewer" }]);
  const url = "https://example.test/repo.git";
  const [repo] = await db.insert(d.repositoryConnections).values({ workspaceId, kind: "primary_application", url, ref: "main", currentRevision: revision, status: "current" }).returning();
  const coverage = { totalFileCount: 0, indexedFileCount: 0, excludedFileCount: 0, exclusionCounts: { binary: 0, oversized: 0, generated: 0, ignored: 0, policyDenied: 0, symlink: 0 } };
  const [run] = await db.insert(d.applicationIndexRuns).values({ workspaceId, connectionId: repo.id, revision, sourceUrl: url, sourceRef: "main", jobId: randomUUID(), status: "completed", current: true, coverage, completedAt: new Date() }).returning();
  const [profile] = await db.insert(d.workspaceAgentProfiles).values({ workspaceId, createdByUserId: owner.id, scope: "workspace_bot", name: "Fixture", provider: "fixture", model: "fixture" }).returning();
  const [thread] = await db.insert(d.interactiveThreads).values({ workspaceId, createdByUserId: owner.id, agentProfileId: profile.id, title: "Frozen input", branch: "trial", baseRevision: revision, worktreePath: "unused", storagePath: "unused" }).returning();
  const [session] = await db.insert(d.analysisSessions).values({ workspaceId, requestedByUserId: owner.id, operationId: randomUUID(), origin: { kind: "task", taskId: thread.id }, instruction: "Inspect frozen changes", capabilities: ["core"], status: "running", attemptCount: 1, executionProvenance: { agent: "trial", adapter: "pi", model: "fixture", provider: "fixture" } }).returning();
  const analysisSessionId = session.id;
  const [attempt] = await db.insert(d.analysisSessionAttempts).values({ workspaceId, analysisSessionId, attemptNumber: 1, operationId: randomUUID(), status: "running" }).returning();
  const sources = [
    { kind: "context", availability: "unavailable", connectionId: null, sourceGeneration: null, revision: null, snapshotId: null },
    { kind: "code", availability: "available", connectionId: repo.id, sourceGeneration: repo.sourceGeneration, revision, snapshotId: run.id },
  ];
  await db.insert(d.analysisSessionSources).values(sources.map(({ snapshotId, ...pin }) => ({ workspaceId, analysisSessionId, ...pin, applicationIndexRunId: snapshotId, unavailableReason: snapshotId ? null : "context repository is not configured" })));
  const request = commandRequestSchema.parse({ version: "command-request-v1", workspaceId, analysisSessionId, attemptId: attempt.id, commandRequestId: randomUUID(), generation: 1, sources,
    command: { executable: "git", arguments: ["diff", "--no-ext-diff", "--no-textconv", "--", "story.txt"], workingDirectory: "." }, network: "none", secrets: [], limits: commandLimits, resultContractVersion: "command-result-v1" });
  return { email, password, request, threadId: thread.id };
}

async function conversation(directory, env, command, requestCommand) {
  const { openInteractivePiSession } = await import(join(root, "packages/agents/dist/interactive.js"));
  const calls = [["write", { path: "story.txt", content: "review these edits\n" }], ["request_command", command]];
  const provider = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const call = calls.shift();
    const chunk = (delta, finish_reason) => res.write(`data: ${JSON.stringify({ id: "chatcmpl-trial", object: "chat.completion.chunk", model: "fixture", created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    chunk(call ? { role: "assistant", tool_calls: [{ index: 0, id: randomUUID(), type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { role: "assistant", content: "Waiting for review" }, null);
    chunk({}, call ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  let handle;
  try {
    handle = await openInteractivePiSession({ env, requestCommand, storageDir: join(directory, "conversation"), provider: "fixture", model: "fixture", apiKey: "trial", baseUrl: `http://127.0.0.1:${provider.address().port}/v1` });
    await handle.submit("Edit the story and request a diff.");
    await handle.conversation.waitForIdle(BACKGROUND_CONTEXT);
    const view = await handle.snapshot();
    assert.ok(view.items.some(item => item.kind === "tool_result" && item.text.includes("waiting_for_approval")), JSON.stringify(view));
  } finally { await handle?.close(); provider.close(); }
}

export async function reviewedDispatch({ directory, revision, baseMetadata, env, freeze, editAndRemoveGuest, runFrozen }) {
  const { db, pool } = d.createDatabase();
  const store = createCommandArtifactStore();
  const browser = await chromium.launch();
  let app, child;
  try {
    const { email, password, request, threadId } = await seed(db, revision);
    let capture, record, frozen, reviewDiff;
    await conversation(directory, env, request.command, async (command, eventId) => {
      assert.deepEqual(command, request.command);
      ({ frozen, reviewDiff } = await freeze());
      capture = await retainWorkbenchCapture(store, request, threadId, baseMetadata, frozen, reviewDiff);
      record = await recordCommandRequest(db, request, eventId, capture);
      return { id: record.id, status: record.status };
    });
    const page = await browser.newPage();
    const login = await page.request.post(`${origin}/api/auth/login`, { headers: { origin }, data: { email, password } });
    assert.equal(login.ok(), true);
    await page.goto(`${origin}/workspaces/${request.workspaceId}/sessions/${request.analysisSessionId}`);
    assert.equal(await page.getByLabel("Frozen diff").textContent(), reviewDiff);
    const decision = page.waitForResponse(response => response.url().endsWith(`/commands/${record.id}/approve`));
    await page.getByRole("button", { name: "Approve command" }).click();
    const approved = await decision;
    assert.equal(approved.status(), 200);
    assert.equal(approved.request().postDataJSON().expectedDigest, record.digest);
    await editAndRemoveGuest(frozen);
    const [review] = await db.select().from(d.commandReviews).where(eq(d.commandReviews.commandId, record.id));
    const [delivery] = await db.select().from(d.jobOutbox).where(eq(d.jobOutbox.id, review.consumingOperationId));
    const job = delivery.payload;
    const key = randomBytes(32).toString("base64");
    const activation = { version: "command-engine-activation-v1", activationId: randomUUID(), storeId: randomUUID(), journalId: randomUUID(), poolId: randomUUID(), markerId: hash("marker"), engineKind: "rootless-podman", serviceUid: 1000, serviceGid: 1000, inventoryDigest: hash("trial"), assessmentDigest: hash("trial") };
    const ledger = await openCommandStore(directory);
    installEngineActivation(ledger, activation, []);
    ledger.exec("UPDATE engine_activations SET state='finalized'");
    ledger.close();
    let launches = 0;
    const first = await runner(directory, activation, key, async (body, claimStart) => {
      const archives = await readWorkbenchCapture(store, body);
      const startedAt = new Date().toISOString();
      const { verificationDigest, stdout, imageDigest } = await runFrozen(body, archives, async () => {
        const verified = await claimStart(); launches++; return verified;
      });
      async function output(name, text) {
        const bytes = Buffer.from(text), key = `${body.objectPrefix}/${name}`, checksum = hash(bytes);
        await store.put(key, bytes, checksum);
        return { bucket: store.bucket, key, checksum, bytes: bytes.length, mediaType: "application/octet-stream" };
      }
      return { version: "command-result-v1", commandDigest: body.commandDigest, executionOperationId: job.operationId, verificationDigest, state: "completed", reason: "process_exited", exitCode: 0, signal: null, cleanup: "completed", sourceCleanup: "completed", limits: body.policy.limits, runtime: { kind: "rootless-podman", imageDigest }, startedAt, completedAt: new Date().toISOString(),
        stdout: { head: stdout, tail: "", omittedBytes: 0, artifact: await output("stdout", stdout) }, stderr: { head: "", tail: "", omittedBytes: 0, artifact: await output("stderr", "") }, changedFiles: { complete: true, files: [] }, diff: await output("diff", "") };
    });
    app = first.app;
    await assert.rejects(processCommandExecution(db, job, { ...first.client, executeWorkbench: async body => {
      const receipt = await first.client.executeWorkbench(body);
      assert.match(receipt.stdout.head, /\+review these edits/);
      assert.doesNotMatch(receipt.stdout.head, /later edits/);
      throw Error("disconnect after runner committed receipt");
    } }), /disconnect after runner committed receipt/);
    assert.equal(launches, 1);
    await app.close(); app = null;
    const [inFlight] = await db.select().from(d.commandExecutions).where(eq(d.commandExecutions.operationId, job.operationId));
    assert.equal(inFlight.state, "running");
    assert.equal((await claim(job.policyDecisionId, job.operationId, inFlight.signedBodyDigest)).status, 403);
    // Model a crash between durable launch verification and durable collection.
    // Use a separate ledger copy so both restart boundaries can be exercised.
    const interrupted = join(directory, "interrupted");
    await cp(join(directory, "command-state"), join(interrupted, "command-state"), { recursive: true });
    const incomplete = await openCommandStore(interrupted);
    incomplete.prepare("UPDATE operations SET result=NULL WHERE id=?").run(job.operationId);
    incomplete.close();
    const lost = fork(new URL(import.meta.url), ["interrupted"], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const lostExit = once(lost, "exit");
    lost.send({ directory: interrupted, activation, key, job });
    assert.equal((await lostExit)[0], 0);
    child = fork(new URL(import.meta.url), ["replay"], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const exit = once(child, "exit");
    child.send({ directory, activation, key, job });
    assert.equal((await exit)[0], 0);
    child = null;
    const [execution] = await db.select().from(d.commandExecutions).where(eq(d.commandExecutions.operationId, job.operationId));
    assert.equal(execution.state, "completed");
    assert.equal((await claim(job.policyDecisionId, job.operationId, execution.signedBodyDigest)).status, 403);
    await page.reload();
    await page.getByText("Exit code: 0;", { exact: false }).waitFor();
    assert.equal(await page.getByLabel("Frozen diff").textContent(), reviewDiff);
    console.log(`PASS: browser approved ${record.digest}; retained diff ${capture.reviewDiffChecksum}; live guest lost; Pi ran once; restarted runner and worker recovered operation ${job.operationId}; second claim HTTP 403.`);
  } finally { child?.kill(); await app?.close(); await browser.close(); store.close(); await pool.end(); }
}

if (["interrupted", "replay"].includes(process.argv[2])) {
  const [{ directory, activation, key, job }] = await once(process, "message");
  let calls = 0;
  const { app, client } = await runner(directory, activation, key, async () => { calls++; throw Error("duplicate launch"); });
  const { db, pool } = d.createDatabase();
  try {
    const delivery = processCommandExecution(db, job, client);
    if (process.argv[2] === "interrupted") await assert.rejects(delivery, /command_runner_unavailable/);
    else await delivery;
    assert.equal(calls, 0);
  }
  finally { await app.close(); await pool.end(); process.disconnect(); }
}
