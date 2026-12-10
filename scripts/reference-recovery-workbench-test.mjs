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
  let actorId = saved.participantId;
  let profileId;
  let participantId = saved.participantId;
  if (phase === "park") {
    const {
      rows: [owner],
    } = await pool.query(
      "select id from users where email='reviewer@example.test'",
    );
    actorId = owner.id;
    const [participant] = await db
      .insert(users)
      .values({
        name: "Participant",
        email: "participant@example.test",
        passwordHash: "fixture",
      })
      .returning();
    participantId = participant.id;
    await db.insert(workspaceMemberships).values({
      workspaceId: workspace.id,
      userId: participantId,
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
    profileId = profile.id;
  }
  const session = await createSession(db, actorId);
  const pat = await api.inject({
    method: "POST",
    url: `${base}/access-tokens`,
    cookies: { [sessionCookieName]: session.token },
    payload: {
      name: `Recovery ${phase}`,
      scopes:
        phase === "reopen"
          ? ["workbench:read"]
          : ["workbench:read", "workbench:write"],
    },
  });
  assert.equal(pat.statusCode, 201, pat.body);
  const headers = { authorization: `Bearer ${pat.json().secret}` };
  async function request(path, status, payload) {
    const res = await api.inject({
      method: payload ? "POST" : "GET",
      url: `${base}/workbench/threads${path}`,
      headers,
      payload,
    });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  }
  async function view() {
    const detail = await request(`/${threadId}`, 200);
    assert.equal(detail.thread.id, threadId);
    return detail.view;
  }
  async function waitForView(predicate) {
    const deadline = Date.now() + 30000;
    for (;;) {
      const current = await view();
      if (predicate(current)) return current;
      assert.ok(
        Date.now() < deadline,
        `Timed out during ${phase}: ${JSON.stringify(current)}`,
      );
      await delay(200);
    }
  }
  if (phase === "park") {
    ({ id: threadId } = await request("", 201, {
      prompt: "Choose the sample color.",
      agentProfileId: profileId,
    }));
    const current = await waitForView((v) => v.pendingQuestions.length > 0);
    assert.equal(current.pendingQuestions.length, 1);
    const [pending] = current.pendingQuestions;
    assert.deepEqual(pending.questions, questions);
    await writeFile(
      receipt,
      JSON.stringify({ threadId, pending, participantId, port }),
    );
  } else if (phase === "answer") {
    assert.deepEqual((await view()).pendingQuestions, [saved.pending]);
    await request(
      `/${threadId}/questions/${saved.pending.taskId}/respond`,
      200,
      answer,
    );
    await waitForView(
      (v) => !v.busy && v.items.some((i) => i.text === completion),
    );
  } else {
    const current = await view();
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
    const audit = await pool.query(
      `select actor_id, metadata from audit_events where workspace_id=$1
      and target_id=$2 and action='workbench.question_responded' and outcome='succeeded'`,
      [workspace.id, threadId],
    );
    assert.deepEqual(audit.rows, [
      {
        actor_id: participantId,
        metadata: { kind: "answered", taskId: saved.pending.taskId },
      },
    ]);
    console.log(
      "PASS: reopened the restored Workbench thread with one attributed answer and one resumed reply.",
    );
  }
  assert.equal(requests, phase === "reopen" ? 0 : 1);
} finally {
  if (threadId) await closeInteractiveSession(threadId);
  await api.close();
  await pool.end();
  model.close();
}
