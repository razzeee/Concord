import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../apps/api/dist/app.js";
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
} from "../packages/database/dist/index.js";
import { encryptRepositoryCredential } from "../packages/git/dist/index.js";

const [phase, directory] = process.argv.slice(2);
assert.ok(["park", "answer", "reopen"].includes(phase));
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
  if (result) {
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
const api = await createApp({
  databaseUrl: process.env.DATABASE_URL,
  repositoryEncryptionKey: key,
  webOrigin: "http://localhost",
  cookieSecure: false,
  logger: false,
});
let threadId = saved.threadId;
try {
  const {
    rows: [workspace],
  } = await pool.query("select id from workspaces where slug='recovery'");
  const base = `/api/workspaces/${workspace.id}`;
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
        apiTokenEncrypted: encrypt(process.env.FIXTURE_FORGE_PASSWORD),
        webhookSecretEncrypted: encrypt("unused"),
      })
      .returning();
    await pool.query(
      `update repository_connections set git_forge_connection_id=$1, external_repository_id=1, full_name='recovery/context', default_branch='main'
      where workspace_id=$2 and kind='primary_application'`,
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
    await writeFile(
      receipt,
      JSON.stringify({
        threadId,
        pending,
        participantId: participant.id,
        port,
      }),
    );
  } else if (phase === "answer") {
    const request = await workbenchRequest(
      await createSession(db, saved.participantId),
      writeScopes,
    );
    assert.deepEqual((await view(request)).pendingQuestions, [saved.pending]);
    await request(
      `/${threadId}/questions/${saved.pending.taskId}/respond`,
      200,
      answer,
    );
    await waitForView(
      request,
      (v) => !v.busy && v.items.some((i) => i.text === completion),
    );
  } else {
    const session = await createSession(db, saved.participantId);
    const request = await workbenchRequest(session, ["workbench:read"]);
    const current = await view(request);
    assert.equal(current.busy, false);
    assert.deepEqual(current.pendingQuestions, []);
    const exchange = current.items.filter((i) =>
      ["tool_call", "tool_result", "assistant"].includes(i.kind),
    );
    assert.deepEqual(
      exchange.map((i) => i.kind),
      ["tool_call", "tool_result", "assistant"],
    );
    const [call, result, reply] = exchange;
    assert.equal(call.toolName, "question");
    assert.equal(call.toolCallId, callId);
    assert.deepEqual(JSON.parse(call.text), { questions });
    assert.equal(result.toolCallId, callId);
    assert.deepEqual(JSON.parse(result.text), answer);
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
  assert.equal(requests, phase === "reopen" ? 0 : 1);
} finally {
  if (threadId) await closeInteractiveSession(threadId);
  await api.close();
  await pool.end();
  model.close();
}
