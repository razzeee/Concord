import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  createDatabase,
  gitForgeConnections,
  workspaces,
  workspaceMemberships,
  repositoryConnections,
  workspaceAgentProfiles,
  workbenchCommandGrants,
  workspaceSchedules,
} from "./packages/database/dist/index.js";
import { encryptRepositoryCredential } from "./packages/git/dist/index.js";

const [phase, context] = process.argv.slice(2);
const park = phase === "park";
const receipt = "/var/lib/concord-worktrees/install.json";
const saved = park ? {} : JSON.parse(await readFile(receipt));
const password = "private-fixture";
function client() {
  let cookie = "";
  return async (path, body, expected = 200, method = body ? "POST" : "GET") => {
    const response = await fetch(`http://web:8080/api${path}`, {
      method,
      headers: {
        origin: process.env.WEB_ORIGIN,
        cookie,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    });
    const session = response.headers
      .getSetCookie()
      .find((c) => c.startsWith("concord_session="));
    if (session) cookie = session.split(";")[0];
    const data = response.status === 204 ? undefined : await response.json();
    assert.ok(
      [expected].flat().includes(response.status),
      `${method} ${path}: ${response.status} ${data?.error?.code ?? ""}`,
    );
    return data;
  };
}
async function waitFor(label, read, ready) {
  const deadline = Date.now() + 100000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(500);
  } while (Date.now() < deadline);
  throw Error(`Timed out: ${label}`);
}
const admin = client(),
  member = client(),
  outsider = client(),
  anonymous = client();
const login = async (request, name) =>
  (await request("/auth/login", { email: `${name}@example.test`, password }))
    .user;
const owner = await login(admin, "admin");
assert.equal(owner.isAdministrator, true);
if (park) {
  for (const name of ["member", "outsider"])
    await admin(
      "/admin/users",
      { name, email: `${name}@example.test`, password, isAdministrator: false },
      201,
    );
}
const participant = await login(member, "member");
assert.equal(participant.isAdministrator, false);
const recipient = await login(outsider, "outsider");
for (const path of ["/auth/signup", "/auth/register"]) {
  await anonymous(
    path,
    { name: "Visitor", email: "visitor@example.test", password },
    [403, 404],
  );
}
assert.equal((await admin("/admin/users")).users.length, 3);
await member("/admin/users", undefined, 403);
assert.deepEqual(await outsider("/workspaces"), []);
if (park) {
  const { db, pool } = createDatabase();
  try {
    const [workspace] = await db
      .insert(workspaces)
      .values({
        name: "Private",
        slug: "private",
        capabilities: ["core", "product", "delivery"],
      })
      .returning();
    const workspaceId = workspace.id;
    await db.insert(workspaceMemberships).values(
      [
        [owner, "admin"],
        [participant, "engineer"],
      ].map(([user, role]) => ({
        workspaceId,
        userId: user.id,
        ...("roles" in workspaceMemberships ? { roles: [role] } : { role }),
      })),
    );
    const baseUrl = "http://forgejo:3000";
    async function forge(path, body) {
      const response = await fetch(`${baseUrl}/api/v1/${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Basic ${Buffer.from(`fixture:${password}`).toString("base64")}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      assert.ok(response.ok, `Forgejo ${path}: ${response.status}`);
      return response.json();
    }
    const repo = await forge("user/repos", {
      name: "application",
      private: true,
      auto_init: true,
      default_branch: "main",
    });
    assert.equal(repo.private, true);
    const branch = await forge("repos/fixture/application/branches/main");
    const token = await forge("users/fixture/tokens", {
      name: "installation",
      scopes: ["all"],
    });
    const encrypt = (token) =>
      encryptRepositoryCredential(
        { token },
        process.env.REPOSITORY_ENCRYPTION_KEY,
      );
    const [connection] = await db
      .insert(gitForgeConnections)
      .values({
        workspaceId,
        provider: "forgejo",
        baseUrl,
        accountId: repo.owner.id,
        accountUsername: "fixture",
        apiTokenEncrypted: encrypt(token.sha1),
        webhookSecretEncrypted: encrypt("unused"),
      })
      .returning();
    await db.insert(repositoryConnections).values([
      {
        workspaceId,
        kind: "context",
        url: "/var/lib/concord-runner/context",
        ref: "main",
        currentRevision: context,
        status: "current",
      },
      {
        workspaceId,
        kind: "primary_application",
        url: repo.clone_url,
        ref: "main",
        currentRevision: branch.commit.id,
        status: "current",
        gitForgeConnectionId: connection.id,
        externalRepositoryId: repo.id,
        fullName: repo.full_name,
        defaultBranch: "main",
      },
    ]);
    const [profile] = await db
      .insert(workspaceAgentProfiles)
      .values({
        workspaceId,
        scope: "workspace_bot",
        createdByUserId: owner.id,
        name: "Local",
        provider: "openai-completions",
        model: "gpt-4o-mini",
        baseUrl: "http://model:8081/v1",
        encryptedCredential: encrypt("fixture"),
      })
      .returning();
    const base = `/workspaces/${workspaceId}`;
    const draft = await admin(
      `${base}/drafts`,
      {
        path: "context/product/features/refunds.md",
        artifact: {
          id: "feature-refunds",
          type: "feature",
          title: "Refunds",
          status: "proposed",
          owners: [owner.email],
          capabilities: ["product"],
          relationships: [],
          markdown: "Refund policy.\n",
        },
      },
      201,
    );
    const thread = await admin(
      `${base}/workbench/threads`,
      { prompt: "Choose a color.", agentProfileId: profile.id },
      201,
    );
    await db.insert(workbenchCommandGrants).values({
      workspaceId,
      threadId: thread.id,
      executable: "pnpm",
      commandPrefix: ["test"],
      matchKey: '["pnpm","test"]',
      commandPattern: "pnpm test",
      grantedByUserId: owner.id,
    });
    const runAt = new Date();
    const [schedule] = await db
      .insert(workspaceSchedules)
      .values({
        workspaceId,
        createdByUserId: owner.id,
        updatedByUserId: owner.id,
        agentProfileId: profile.id,
        name: "Installation",
        prompt: "Check the installation.",
        triggerKind: "once",
        timezone: "UTC",
        runAt,
        nextRunAt: runAt,
      })
      .returning();
    Object.assign(saved, {
      base,
      threadId: thread.id,
      draftId: draft.id,
      scheduleId: schedule.id,
      runAt: runAt.toISOString(),
      context,
    });
  } finally {
    await pool.end();
  }
}
const { base, threadId, draftId, scheduleId } = saved;
const threadPath = `${base}/workbench/threads/${threadId}`;
const draftPath = `${base}/drafts/${draftId}`;
if (phase === "compare") {
  assert.equal((await anonymous("/auth/signup")).version, null);
  assert.equal((await admin("/admin/auth/registration")).mode, "closed");
  const inbox = "/workspace-invitations";
  const invitations = `${base}/invitations`;
  const roles = ["product_owner"];
  const invite = async () => {
    await admin(
      invitations,
      { userId: recipient.id, email: recipient.email, roles },
      204,
    );
    const pending = await outsider(inbox);
    assert.equal(pending.length, 1);
    assert.equal(`/workspaces/${pending[0].workspaceId}`, base);
    assert.deepEqual(pending[0].roles, roles);
    assert.deepEqual(await member(inbox), []);
    assert.deepEqual(await admin(inbox), []);
    assert.deepEqual(await outsider("/workspaces"), []);
    await outsider(draftPath, undefined, 404);
    return `${invitations}/${pending[0].id}/accept`;
  };
  const revoked = await invite();
  await member(revoked, {}, 404);
  await admin(`${invitations}/revoke`, { email: recipient.email }, 204);
  assert.deepEqual(await outsider(inbox), []);
  await outsider(revoked, {}, 404);
  const fresh = await invite();
  await outsider(revoked, {}, 404);
  await outsider(fresh, {}, 204);
  await outsider(fresh, {}, 404);
  assert.deepEqual(await outsider(inbox), []);
  const memberships = await outsider("/workspaces");
  assert.equal(memberships.length, 1);
  assert.equal(`/workspaces/${memberships[0].id}`, base);
  assert.deepEqual(memberships[0].roles, roles);
  assert.equal((await outsider(draftPath)).id, draftId);
  await admin(`${base}/members/${recipient.id}`, undefined, 204, "DELETE");
  assert.deepEqual(await outsider("/workspaces"), []);
  await outsider(draftPath, undefined, 404);
  console.log(phase, "closed registration, private invitation, revoked access");
}
const readThread = () => member(threadPath);
const history = () => member(`${base}/schedules/${scheduleId}`);
const calls = async () => (await fetch("http://model:8081/calls")).json();
await anonymous(threadPath, undefined, 401);
await outsider(threadPath, undefined, [403, 404]);
const access = [];
for (const request of [admin, member]) {
  const [workspace] = await request("/workspaces");
  access.push({
    id: workspace.id,
    roles: workspace.roles ?? [workspace.role],
    actions: workspace.actions.sort(),
  });
}
assert.deepEqual(
  access.map((a) => a.roles),
  [["admin"], ["engineer"]],
);
const thread = park
  ? await waitFor("question", readThread, (t) => t.view.pendingQuestions.length)
  : await readThread();
assert.equal(thread.commandGrants.length, 1);
const state = {
  owner: owner.id,
  participant: participant.id,
  access,
  grants: thread.commandGrants,
};
if (park) saved.state = state;
assert.deepEqual(state, saved.state);
const draft = await admin(draftPath);
if (phase !== "reopen") {
  assert.equal(draft.status, "draft");
  assert.equal(draft.baseRevision, saved.context);
  assert.equal(draft.artifact.markdown, "Refund policy.\n");
  assert.equal(thread.view.pendingQuestions.length, 1);
  if (park) saved.pending = thread.view.pendingQuestions[0];
  assert.deepEqual(thread.view.pendingQuestions, [saved.pending]);
  if (phase !== "answer") {
    assert.equal((await history()).totalRuns, 0);
    assert.deepEqual(await calls(), ["question"]);
    const preview = await admin(`${draftPath}/preview`, {});
    assert.ok(preview.contentHash);
    if (park) saved.hash = preview.contentHash;
    assert.equal(preview.contentHash, saved.hash);
    await writeFile(receipt, JSON.stringify(saved));
    console.log(
      phase,
      "private access, grant, draft, pending question, zero Runs",
      threadId,
      scheduleId,
    );
  }
}
const answer = {
  kind: "answered",
  answers: [{ id: "color", values: ["Blue"] }],
};
if (phase === "answer") {
  const respond = `${threadPath}/questions/${saved.pending.taskId}/respond`;
  await outsider(respond, answer, [403, 404]);
  await member(respond, answer);
  await waitFor(
    "resumed reply",
    readThread,
    (t) =>
      !t.view.busy && t.view.items.some((i) => i.text === "Blue selected."),
  );
  await member(respond, answer, [404, 409]);
  await admin(`${draftPath}/publish`, { contentHash: saved.hash }, 202);
  const published = await waitFor(
    "publication",
    () => admin(draftPath),
    (d) => d.status === "published",
  );
  assert.match(published.publishedRevision, /^[a-f0-9]{40}$/);
  assert.notEqual(published.publishedRevision, saved.context);
  saved.published = published.publishedRevision;
  const { runs } = await waitFor("Run", history, ({ runs }) => {
    assert.ok(runs.length <= 1);
    if (!runs.length) return false;
    assert.ok(
      ["queued", "running", "completed", "starting", "pending"].includes(
        runs[0].status,
      ),
      runs[0].status,
    );
    return runs[0].status === "completed" && runs[0].worktreeCleaned;
  });
  saved.run = runs[0];
  assert.ok(saved.run.threadId);
  assert.equal(saved.run.scheduledFor, saved.runAt);
  await writeFile(receipt, JSON.stringify(saved));
  console.log(phase, "published", saved.published, "Run", saved.run.id);
}
if (phase === "reopen") {
  assert.equal(context, saved.published);
  assert.equal(draft.publishedRevision, saved.published);
  assert.equal(draft.status, "published");
  assert.deepEqual(thread.view.pendingQuestions, []);
  const exchanges = thread.view.items.filter(
    (i) => i.toolCallId === "call_install" && i.kind !== "tool_call",
  );
  assert.equal(exchanges.length, 1);
  if (exchanges[0].kind === "tool_result") {
    assert.deepEqual(JSON.parse(exchanges[0].text), answer);
  } else {
    assert.equal(exchanges[0].kind, "question");
    assert.equal(exchanges[0].author.id, participant.id);
    assert.deepEqual(exchanges[0].questionAnswers, [
      { prompt: "Which color?", answer: "Blue" },
    ]);
  }
  const events = (await member(`${base}/activity`)).filter(
    (e) =>
      e.targetId === threadId && e.action === "workbench.question_responded",
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].actor.id, participant.id);
  const { totalRuns, runs } = await history();
  assert.equal(totalRuns, 1);
  assert.equal(runs[0].id, saved.run.id);
  assert.equal(runs[0].threadId, saved.run.threadId);
  assert.equal(runs[0].status, "completed");
  const requests = await calls();
  assert.deepEqual(
    requests.filter((c) => c !== "run"),
    ["question", answer],
  );
  assert.equal(requests.filter((c) => c === "run").length, 1);
  console.log(phase, "one answer, one Run, original grant and access");
}
