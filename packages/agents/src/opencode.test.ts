import { describe, expect, it } from "vitest";
import { createOpenCodeDriver, type OpenCodeJournal, type OpenCodeTurn } from "./opencode.js";

function journal(): OpenCodeJournal {
  let row: OpenCodeTurn | undefined;
  return {
    async initialize(value) { row ??= structuredClone(value); return structuredClone(row); },
    async read() { return row ? structuredClone(row) : undefined; },
    async replace(version, value) {
      if (row?.version !== version) return false;
      row = structuredClone(value); return true;
    },
  };
}

const request = {
  workspaceId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  operationId: "33333333-3333-4333-8333-333333333333",
  runtimeId: "44444444-4444-4444-8444-444444444444",
  directory: "/workspace", providerID: "managed", modelID: "vision-model",
  agent: "concord-review", instruction: "Review the supplied saved story.",
  inputHash: "a".repeat(64), permissions: [{ permission: "*", pattern: "*", action: "deny" as const }],
};

function fixture(options: { loseCreate?: boolean; losePrompt?: boolean; version?: string; hideCreated?: boolean } = {}) {
  const calls: { method: string; path: string; body: any }[] = [];
  let remote: any;
  let message: any;
  let replies: any[] = [];
  let hidden = options.hideCreated;
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const path = new URL(req.url).pathname;
    const body = req.body ? await req.json() : undefined;
    calls.push({ method: req.method, path, body });
    if (path === "/global/health") return Response.json({ healthy: true, version: options.version ?? "1.18.30" });
    if (path === "/session" && req.method === "POST") {
      remote = { id: "ses_test", directory: request.directory, metadata: body.metadata };
      if (options.loseCreate) throw new Error("private upstream error");
      return Response.json(remote);
    }
    if (path === "/session") return Response.json(remote && !hidden ? [remote] : []);
    if (path === "/session/ses_test") return Response.json(remote);
    if (path === "/session/ses_test/prompt_async") {
      message = { info: { id: body.messageID, sessionID: "ses_test", role: "user", model: body.model }, parts: body.parts };
      if (options.losePrompt) throw new Error("private upstream error");
      return new Response(null, { status: 204 });
    }
    if (path.startsWith("/session/ses_test/message/")) return message ? Response.json(message) : Response.json({ error: "missing" }, { status: 404 });
    if (path === "/session/ses_test/message") return Response.json(replies);
    if (path === "/session/ses_test/abort") return Response.json(true);
    throw new Error(`Unexpected request: ${req.method} ${path}`);
  };
  const store = journal();
  const driver = createOpenCodeDriver({ baseUrl: "http://runtime.invalid", password: "test-password", journal: store, fetch: transport, authorize: async () => {} });
  return { driver, store, calls, reveal: () => { hidden = false; }, changeTarget: () => { remote.directory = "/another-workspace"; }, complete: (text: unknown = "The acceptance criteria need an empty state.", finish = "stop") => {
    replies = [{ info: { id: "msg_answer", sessionID: "ses_test", role: "assistant", parentID: message.info.id, modelID: request.modelID, providerID: request.providerID, finish, time: { completed: 1 } }, parts: [{ type: "text", text }] }];
  } };
}

describe("OpenCode durable turn driver", () => {
  it("dispatches once, retains the response, and resumes without another prompt", async () => {
    const f = fixture();
    await f.driver.prepare(request);
    expect((await f.driver.advance()).phase).toBe("running");
    f.complete();
    expect((await f.driver.advance()).output?.text).toContain("empty state");
    expect((await f.driver.advance()).phase).toBe("completed");
    expect(f.calls.filter(c => c.path.endsWith("prompt_async"))).toHaveLength(1);
  });
  it.each(["loseCreate", "losePrompt"] as const)("reconciles %s without repeating the external mutation", async (failure) => {
    const f = fixture({ [failure]: true });
    await f.driver.prepare(request);
    await expect(f.driver.advance()).rejects.toThrow(failure === "loseCreate" ? "opencode_session_creation_uncertain" : "opencode_prompt_dispatch_uncertain");
    expect((await f.driver.advance()).phase).toBe("running");
    expect(f.calls.filter(c => c.method === "POST" && c.path === "/session")).toHaveLength(1);
    expect(f.calls.filter(c => c.path.endsWith("prompt_async"))).toHaveLength(1);
  });
  it("rejects reuse of an operation with different input", async () => {
    const f = fixture(); await f.driver.prepare(request);
    await expect(f.driver.prepare({ ...request, instruction: "Different instruction" })).rejects.toThrow("opencode_operation_conflict");
    expect(f.calls).toHaveLength(0);
  });
  it("rejects a runtime version mismatch before session creation", async () => {
    const f = fixture({ version: "other" }); await f.driver.prepare(request);
    await expect(f.driver.advance()).rejects.toThrow("opencode_version_mismatch");
    expect(f.calls.filter(c => c.method === "POST")).toHaveLength(0);
  });
  it("refuses to read or abort a session that changed directory", async () => {
    const f = fixture(); await f.driver.prepare(request); await f.driver.advance(); f.changeTarget();
    await expect(f.driver.advance()).rejects.toThrow("opencode_session_mismatch");
    await expect(f.driver.cancel()).rejects.toThrow("opencode_session_mismatch");
    expect(f.calls.filter(c => c.path.endsWith("abort"))).toHaveLength(0);
  });
  it("fences simultaneous dispatch through the journal", async () => {
    const f = fixture(); await f.driver.prepare(request);
    await Promise.allSettled([f.driver.advance(), f.driver.advance()]);
    await f.driver.advance();
    expect(f.calls.filter(c => c.method === "POST" && c.path === "/session")).toHaveLength(1);
    expect(f.calls.filter(c => c.path.endsWith("prompt_async"))).toHaveLength(1);
  });
  it("retains cancellation when remote creation is not yet visible", async () => {
    const f = fixture({ loseCreate: true, hideCreated: true });
    await f.driver.prepare(request);
    await expect(f.driver.advance()).rejects.toThrow("opencode_session_creation_uncertain");
    expect((await f.driver.cancel()).cancellationRequested).toBe(true);
    f.reveal();
    await f.driver.advance();
    expect(f.calls.filter(c => c.path.endsWith("prompt_async"))).toHaveLength(0);
    expect((await f.driver.cancel()).phase).toBe("cancelling");
    expect(f.calls.filter(c => c.path.endsWith("abort"))).toHaveLength(1);
  });
  it("rejects malformed text instead of converting it into a successful result", async () => {
    const f = fixture(); await f.driver.prepare(request); await f.driver.advance();
    f.complete({ private: "not text" });
    await expect(f.driver.advance()).rejects.toThrow("opencode_invalid_message");
    expect((await f.store.read())?.output).toBeUndefined();
  });
  it("records exhausted model output as a failure", async () => {
    const f = fixture(); await f.driver.prepare(request); await f.driver.advance();
    f.complete("Truncated output", "length");
    expect(await f.driver.advance()).toMatchObject({ phase: "failed", errorCode: "opencode_turn_incomplete" });
  });
  it("stops an oversized response before decoding it", async () => {
    let cancelled = false;
    const store = journal();
    const driver = createOpenCodeDriver({ baseUrl: "http://runtime.invalid", password: "test", journal: store, authorize: async () => {}, fetch: async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(1_000_000)); },
      cancel() { cancelled = true; },
    }), { headers: { "content-type": "application/json" } }) });
    await driver.prepare(request);
    await expect(driver.advance()).rejects.toThrow("opencode_unavailable");
    expect(cancelled).toBe(true);
    expect((await store.read())?.phase).toBe("prepared");
  });
  it("does not reopen a completed operation when completion wins the cancellation race", async () => {
    const f = fixture(); await f.driver.prepare(request); await f.driver.advance();
    const original = f.store.replace.bind(f.store);
    let competing = true;
    f.store.replace = async (version, value) => {
      if (competing && value.cancellationRequested) {
        competing = false;
        const state = (await f.store.read())!;
        await original(version, { ...state, version: version + 1, phase: "completed", output: { messageId: "msg_done", text: "Done", providerID: request.providerID, modelID: request.modelID } });
        return false;
      }
      return original(version, value);
    };
    expect((await f.driver.cancel()).phase).toBe("completed");
    expect(f.calls.filter(c => c.path.endsWith("abort"))).toHaveLength(0);
  });
});
