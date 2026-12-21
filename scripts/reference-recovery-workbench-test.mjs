import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../apps/api/dist/app.js";
import {
  callForge,
  executeForgeTool,
  forgeInput,
} from "../apps/api/dist/workbench-forge.js";
import { createRunnerApp } from "../apps/runner/dist/app.js";
import { startWorker } from "../apps/worker/dist/service.js";
import { closeInteractiveSession } from "../apps/api/dist/interactive-workbench.js";
import {
  createSession,
  sessionCookieName,
} from "../packages/auth/dist/index.js";
import {
  createDatabase,
  gitForgeConnections,
  workspaceAgentProfiles,
  users,
  workspaceMemberships,
  workspaceSchedules,
} from "../packages/database/dist/index.js";
import {
  createGitForgeOperations,
  createRunnerRepositoryResolver,
  createRunnerRepositorySnapshotReader,
  decryptRepositoryCredential,
  encryptRepositoryCredential,
} from "../packages/git/dist/index.js";

const [phase, directory] = process.argv.slice(2);
assert.ok(["park", "upgrade", "rollback", "answer", "reopen"].includes(phase));
const databaseUrl = process.env.DATABASE_URL;
assert.match(
  databaseUrl,
  /^postgres:\/\/postgres:fixture@127\.0\.0\.1:\d+\/postgres$/,
);
const { PgBoss } = createRequire(
  new URL("../apps/worker/package.json", import.meta.url),
)("pg-boss");
const queue = "schedule-sweep";
const boss = new PgBoss({ connectionString: databaseUrl, schedule: false });
const receipt = join(directory, "workbench-question.json");
const saved = phase === "park" ? {} : JSON.parse(await readFile(receipt));
const questions = [
  {
    id: "color",
    header: "Color",
    question: "Which color should the sample use?",
    options: [{ label: "Blue" }, { label: "Green" }],
  },
];
const answer = {
  kind: "answered",
  answers: [{ id: "color", values: ["Blue"] }],
};
const completion = "The sample will use blue.";
const scheduledPrompt = "Summarize the recovery rehearsal.";
const callId = "call_recovery_question";
let requests = 0;
const model = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { messages, model } = JSON.parse(Buffer.concat(chunks).toString());
  const result = messages.find(
    (m) => m.role === "tool" && m.tool_call_id === callId,
  );
  requests++;
  const scheduled = messages.some(
    (m) =>
      m.role === "user" && JSON.stringify(m.content).includes(scheduledPrompt),
  );
  if (result) {
    try {
      assert.deepEqual(JSON.parse(result.content), answer);
    } catch {
      res.writeHead(400);
      res.end("Expected the selected answer in the resumed model request");
      return;
    }
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta, finish_reason) =>
    res.write(
      `data: ${JSON.stringify({
        id: "chatcmpl-fixture",
        object: "chat.completion.chunk",
        model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`,
    );
  if (scheduled) {
    send({ role: "assistant", content: "Rehearsal complete." }, "stop");
  } else if (result) {
    send({ role: "assistant", content: completion }, "stop");
  } else {
    send(
      {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: callId,
            type: "function",
            function: {
              name: "question",
              arguments: JSON.stringify({ questions }),
            },
          },
        ],
      },
      null,
    );
    send({}, "tool_calls");
  }
  res.end("data: [DONE]\n\n");
});
model.listen(saved.port ?? 0, "127.0.0.1");
await once(model, "listening");
const port = model.address().port;
const { db, pool } = createDatabase();
const key = process.env.REPOSITORY_ENCRYPTION_KEY;
const internalToken = randomUUID();
const runner = await createRunnerApp({
  token: internalToken,
  checkoutRoot: join(directory, `runner-${phase}`),
  allowLocalRepositories: true,
  logger: false,
});
const runnerUrl = await runner.listen({ host: "127.0.0.1", port: 0 });
const api = await createApp({
  repositorySnapshotReader: createRunnerRepositorySnapshotReader(
    runnerUrl,
    internalToken,
  ),
  databaseUrl,
  repositoryEncryptionKey: key,
  webOrigin: "http://localhost",
  cookieSecure: false,
  logger: false,
});
let threadId = saved.threadId;
let scheduledThread;
const dispatches = [];
api.addHook("onRequest", async (request) => {
  if (request.url.startsWith("/api/internal/schedules/runs/"))
    dispatches.push(request.url);
});
async function runWorker() {
  const apiBaseUrl = await api.listen({ host: "127.0.0.1", port: 0 });
  return startWorker(databaseUrl, 0, {
    resolver: createRunnerRepositoryResolver(runnerUrl, internalToken),
    encryptionKey: key,
    workbenchApiUrl: apiBaseUrl,
  });
}
async function sweepJob(id) {
  assert.ok(id);
  const [job] = await boss.findJobs(queue, { id });
  assert.ok(job, `Missing Schedule sweep ${id}`);
  return job;
}
async function checkPaused(id) {
  const job = await sweepJob(id);
  assert.equal(job.state, "created");
  assert.equal(job.startedOn, null);
  assert.ok(job.startAfter <= new Date());
  console.log(phase, "unclaimed Schedule sweep", id);
}
async function deliverSweep(id) {
  const stopWorker = await runWorker();
  try {
    const deadline = Date.now() + 30000;
    for (;;) {
      const job = await sweepJob(id);
      assert.equal(job.retryCount, 0);
      if (job.state === "completed") break;
      assert.ok(
        ["created", "active"].includes(job.state) && Date.now() < deadline,
        JSON.stringify(job),
      );
      await delay(200);
    }
    console.log(phase, "completed Schedule sweep", id);
  } finally {
    await stopWorker();
  }
}
try {
  await boss.start();
  const {
    rows: [workspace],
  } = await pool.query("select id from workspaces where slug='recovery'");
  const base = `/api/workspaces/${workspace.id}`;
  async function checkWrite(context, input) {
    const [forge] = await db.select().from(gitForgeConnections);
    const token = decryptRepositoryCredential(
      forge.apiTokenEncrypted,
      key,
    ).token;
    const provider = createGitForgeOperations(
      "forgejo",
      forge.baseUrl,
      "recovery/context",
      token,
    );
    async function issues() {
      const all = [];
      for await (const batch of provider.issues()) all.push(...batch);
      return all;
    }
    const submit = () =>
      executeForgeTool(
        db,
        context,
        "create_forge_issue",
        input,
        async (name, args, reconcile) => {
          const result = await callForge(
            name,
            args,
            provider,
            token,
            reconcile,
          );
          if (phase === "park") throw Error("Lost Forgejo response");
          return result;
        },
      );
    if (phase === "park") {
      assert.deepEqual(await issues(), []);
      await assert.rejects(submit(), /Lost Forgejo response/);
    }
    const receipts = async () =>
      (
        await pool.query(
          "select receipt from workbench_forge_requests where id=$1",
          [input.requestId],
        )
      ).rows;
    const persisted = await receipts();
    if (phase === "answer" || phase === "reopen") {
      assert.equal(persisted.length, 1);
      assert.equal(
        persisted[0].receipt?.number,
        saved.issue,
        `${phase}: missing or changed Forgejo receipt before replay`,
      );
    } else assert.deepEqual(persisted, [{ receipt: null }]);
    const remote = await issues();
    assert.equal(remote.length, 1);
    assert.ok(
      ["werkli", "concord"].some((prefix) =>
        remote[0].body
          .trimEnd()
          .endsWith(`<!-- ${prefix}-request:${input.requestId} -->`),
      ),
    );
    if (phase !== "park") {
      const result = await submit();
      assert.equal(result.number, saved.issue);
      assert.equal(result.number, remote[0].number);
      assert.equal((await receipts())[0].receipt.number, result.number);
      assert.deepEqual(await issues(), remote);
    }
    console.log(
      phase,
      "request",
      input.requestId,
      "issue",
      remote[0].number,
      "remote count",
      remote.length,
    );
    return remote[0].number;
  }
  const writeScopes = ["workbench:read", "workbench:write"];
  async function workbenchRequest(session, scopes) {
    const pat = await api.inject({
      method: "POST",
      url: `${base}/access-tokens`,
      cookies: { [sessionCookieName]: session.token },
      payload: { name: `Recovery ${phase}`, scopes },
    });
    assert.equal(pat.statusCode, 201, pat.body);
    const headers = { authorization: `Bearer ${pat.json().secret}` };
    return async (path, status, payload) => {
      const res = await api.inject({
        method: payload ? "POST" : "GET",
        url: `${base}/workbench/threads${path}`,
        headers,
        payload,
      });
      assert.equal(res.statusCode, status, res.body);
      return res.json();
    };
  }
  async function view(request) {
    const detail = await request(`/${threadId}`, 200);
    assert.equal(detail.thread.id, threadId);
    return detail.view;
  }
  async function waitForView(request, predicate) {
    const deadline = Date.now() + 30000;
    for (;;) {
      const current = await view(request);
      if (predicate(current)) return current;
      assert.ok(
        Date.now() < deadline,
        `Timed out during ${phase}: ${JSON.stringify(current)}`,
      );
      await delay(200);
    }
  }
  if (phase === "park") {
    const stopWorker = await runWorker();
    await stopWorker();
    const {
      rows: [owner],
    } = await pool.query(
      "select id from users where email='reviewer@example.test'",
    );
    const [participant] = await db
      .insert(users)
      .values({
        name: "Participant",
        email: "participant@example.test",
        passwordHash: "fixture",
      })
      .returning();
    await db.insert(workspaceMemberships).values({
      workspaceId: workspace.id,
      userId: participant.id,
      roles: ["engineer"],
    });
    const encrypt = (token) => encryptRepositoryCredential({ token }, key);
    const [forge] = await db
      .insert(gitForgeConnections)
      .values({
        workspaceId: workspace.id,
        provider: "forgejo",
        baseUrl: process.env.FIXTURE_FORGE_URL,
        accountId: 1,
        accountUsername: "recovery",
        apiTokenEncrypted: encrypt(process.env.FIXTURE_FORGE_TOKEN),
        webhookSecretEncrypted: encrypt("unused"),
      })
      .returning();
    const {
      rows: [repo],
    } = await pool.query(
      `update repository_connections set git_forge_connection_id=$1, external_repository_id=1, full_name='recovery/context', default_branch='main'
      where workspace_id=$2 and kind='primary_application' returning id, source_generation`,
      [forge.id, workspace.id],
    );
    const [profile] = await db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId: workspace.id,
        scope: "workspace_bot",
        createdByUserId: owner.id,
        name: "Drill model",
        provider: "openai-completions",
        model: "gpt-4o-mini",
        encryptedCredential: encrypt("fixture"),
        baseUrl: `http://127.0.0.1:${port}/v1`,
      })
      .returning();
    const request = await workbenchRequest(
      await createSession(db, owner.id),
      writeScopes,
    );
    ({ id: threadId } = await request("", 201, {
      prompt: "Choose the sample color.",
      agentProfileId: profile.id,
    }));
    const current = await waitForView(
      request,
      (v) => v.pendingQuestions.length > 0,
    );
    assert.equal(current.pendingQuestions.length, 1);
    const [pending] = current.pendingQuestions;
    assert.deepEqual(pending.questions, questions);
    const context = { threadId, actorId: owner.id };
    const { input } = forgeInput("create_forge_issue", {
      connectionId: repo.id,
      sourceGeneration: repo.source_generation,
      requestId: randomUUID(),
      title: "Recovery fixture",
      body: "Verify only one issue exists.",
    });
    const issue = await checkWrite(context, input);
    const runAt = new Date();
    const [schedule] = await db
      .insert(workspaceSchedules)
      .values({
        workspaceId: workspace.id,
        createdByUserId: owner.id,
        updatedByUserId: owner.id,
        agentProfileId: profile.id,
        name: "Recovery",
        prompt: scheduledPrompt,
        triggerKind: "once",
        timezone: "UTC",
        runAt,
        nextRunAt: runAt,
      })
      .returning();
    const sweepId = await boss.send(queue, {});
    await checkPaused(sweepId);
    assert.deepEqual(
      (await pool.query("select id from workspace_schedule_runs")).rows,
      [],
    );
    console.log(
      "Thread",
      threadId,
      "task",
      pending.taskId,
      "Schedule",
      schedule.id,
      runAt.toISOString(),
      "Runs 0",
    );
    await writeFile(
      receipt,
      JSON.stringify({
        threadId,
        context,
        input,
        issue,
        scheduleId: schedule.id,
        sweepId,
        runAt,
        pending,
        participantId: participant.id,
        port,
      }),
    );
  } else {
    await pool.query(
      "update git_forge_connections set base_url=$1 where workspace_id=$2",
      [process.env.FIXTURE_FORGE_URL, workspace.id],
    );
    const session = await createSession(db, saved.participantId);
    async function runs() {
      const detail = await api.inject({
        url: `${base}/schedules/${saved.scheduleId}`,
        cookies: { [sessionCookieName]: session.token },
      });
      assert.equal(detail.statusCode, 200, detail.body);
      return detail.json().runs;
    }
    if (phase !== "reopen") {
      assert.ok(Date.parse(saved.runAt) <= Date.now());
      await checkPaused(saved.sweepId);
      assert.deepEqual(await runs(), []);
    }
    await checkWrite(saved.context, saved.input);
    async function checkPending(request) {
      const { pendingQuestions } = await view(request);
      assert.deepEqual(
        pendingQuestions.map((question) => ({ factual: false, ...question })),
        [{ factual: false, ...saved.pending }],
      );
    }
    if (phase === "upgrade" || phase === "rollback") {
      const request = await workbenchRequest(session, ["workbench:read"]);
      await checkPending(request);
    } else if (phase === "answer") {
      const request = await workbenchRequest(session, writeScopes);
      await checkPending(request);
      await request(
        `/${threadId}/questions/${saved.pending.taskId}/respond`,
        200,
        answer,
      );
      await waitForView(
        request,
        (v) => !v.busy && v.items.some((i) => i.text === completion),
      );
      await deliverSweep(saved.sweepId);
      const deadline = Date.now() + 30000;
      for (;;) {
        const history = await runs();
        assert.equal(history.length, 1);
        const [run] = history;
        assert.deepEqual(dispatches, [
          `/api/internal/schedules/runs/${run.id}/execute`,
        ]);
        assert.equal(run.scheduledFor, saved.runAt);
        scheduledThread = run.threadId;
        if (run.status === "completed" && run.worktreeCleaned) {
          assert.ok(scheduledThread);
          await writeFile(
            receipt,
            JSON.stringify({ ...saved, runId: run.id, scheduledThread }),
          );
          break;
        }
        assert.ok(Date.now() < deadline, JSON.stringify(run));
        await delay(200);
      }
    } else {
      assert.equal((await sweepJob(saved.sweepId)).state, "completed");
      await deliverSweep(await boss.send(queue, {}));
      assert.deepEqual(dispatches, []);
      const history = await runs();
      assert.equal(history.length, 1);
      assert.equal(history[0].id, saved.runId);
      assert.equal(history[0].threadId, saved.scheduledThread);
      assert.equal(history[0].scheduledFor, saved.runAt);
      assert.equal(history[0].status, "completed");
      console.log(
        "Run",
        history[0].id,
        "thread",
        history[0].threadId,
        "completed once",
      );
      const request = await workbenchRequest(session, ["workbench:read"]);
      const current = await view(request);
      assert.equal(current.busy, false);
      assert.deepEqual(current.pendingQuestions, []);
      const exchange = current.items.filter((i) =>
        ["tool_call", "question", "tool_result", "assistant"].includes(i.kind),
      );
      assert.deepEqual(
        exchange.map((i) => i.kind),
        ["tool_call", "question", "assistant"],
      );
      const [call, result, reply] = exchange;
      assert.equal(call.toolName, "question");
      assert.equal(call.toolCallId, callId);
      assert.deepEqual(JSON.parse(call.text), { questions });
      assert.equal(result.toolCallId, callId);
      assert.deepEqual(result.questionAnswers, [
        { prompt: questions[0].question, answer: "Blue" },
      ]);
      assert.equal(result.author.id, saved.participantId);
      assert.equal(reply.text, completion);
      const activity = await api.inject({
        url: `${base}/activity`,
        cookies: { [sessionCookieName]: session.token },
      });
      assert.equal(activity.statusCode, 200, activity.body);
      const responses = activity
        .json()
        .filter(
          (event) =>
            event.targetId === threadId &&
            event.action === "workbench.question_responded",
        );
      assert.equal(responses.length, 1);
      assert.equal(responses[0].actor.id, saved.participantId);
      assert.equal(responses[0].outcome, "succeeded");
      assert.deepEqual(responses[0].metadata, {
        kind: "answered",
        taskId: saved.pending.taskId,
      });
    }
  }
  assert.equal(requests, phase === "park" ? 1 : phase === "answer" ? 2 : 0);
} finally {
  await boss.stop();
  if (scheduledThread) await closeInteractiveSession(scheduledThread);
  if (threadId) await closeInteractiveSession(threadId);
  await api.close();
  await runner.close();
  await pool.end();
  model.close();
}
