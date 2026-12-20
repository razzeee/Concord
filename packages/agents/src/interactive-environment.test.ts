import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createRegistry,
  Harness,
  type ConversationView,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemPrompt,
  type Context as ModelContext,
  type StreamOptions,
} from "@earendil-works/pi-ai";
import { expect, test, vi } from "vitest";
import {
  classifyRunFailure,
  createConcordMcpExtension,
  MAX_MCP_TOOL_OUTPUT_BYTES,
  normalizeConversationView,
  openInteractivePiSession,
  readInteractivePendingQuestions,
  readInteractiveTranscriptPage,
} from "./interactive.js";
import * as pi from "./pi-durable.js";

test.each(["answer", "dismiss", "abort"] as const)(
  "reopens a parked question and handles %s",
  async (outcome) => {
    const storageDir = await mkdtemp(join(tmpdir(), "concord-question-"));
    const config = {
      storageDir,
      worktreeDir: storageDir,
      model: "fixture",
      provider: "fixture",
    };
    const models = await pi.createConfiguredModelsWithStore(config);
    const faux = fauxProvider({
      provider: config.provider,
      models: [{ id: config.model }],
    });
    const questions = [
      {
        id: "color",
        header: "Color",
        question: "Which color?",
        options: [{ label: "Blue" }],
      },
    ];
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("question", { questions }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("Finished"),
    ]);
    models.models.setProvider(faux.provider);
    const provider = vi
      .spyOn(pi, "createConfiguredModelsWithStore")
      .mockResolvedValue(models);
    let session;
    try {
      session = await openInteractivePiSession(config);
      const update = vi.fn();
      const unsubscribe = await session.subscribe(update);
      await session.submit("Choose a color");
      await vi.waitFor(() =>
        expect(update).toHaveBeenCalledWith(
          expect.objectContaining({
            pendingQuestions: [expect.objectContaining({ questions })],
          }),
        ),
      );
      await unsubscribe();
      const [pending] = (await session.snapshot()).pendingQuestions;
      expect(pending!.questions).toEqual(questions);
      await session.close();
      expect(await readInteractivePendingQuestions(storageDir)).toEqual([
        pending,
      ]);
      session = await openInteractivePiSession(config);
      expect((await session.snapshot()).pendingQuestions).toEqual([pending]);
      const task = pending!.taskId;
      const watch = await session.conversation.watch(BACKGROUND_CONTEXT);
      try {
        const live = watch.value.docs["pi.live"] as { run: { taskId: number } };
        expect(
          await session.respond(String(live.run.taskId), { kind: "dismissed" }),
        ).toBe("not_found");
      } finally {
        await watch.stop();
      }
      if (outcome === "abort") await session.abort();
      else {
        expect(
          await session.respond(task, { kind: "answered", answers: [] }),
        ).toBe("invalid");
        const response =
          outcome === "dismiss"
            ? { kind: "dismissed" as const }
            : {
                kind: "answered" as const,
                answers: [{ id: "color", values: ["Blue"] }],
              };
        const results = await Promise.all([
          session.respond(task, response),
          session.respond(task, response),
        ]);
        expect(results).toContain("delivered");
        expect(results.filter((result) => result === "delivered")).toHaveLength(
          1,
        );
        await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
        expect((await session.snapshot()).items).toContainEqual(
          expect.objectContaining(
            outcome === "answer"
              ? {
                  kind: "question",
                  questionAnswers: [{ prompt: "Which color?", answer: "Blue" }],
                }
              : { kind: "tool_result", text: JSON.stringify(response) },
          ),
        );
      }
      expect((await session.snapshot()).pendingQuestions).toEqual([]);
      expect(await readInteractivePendingQuestions(storageDir)).toEqual([]);
      expect(await session.respond(task, { kind: "dismissed" })).toBe("closed");
      expect(await session.respond("999999", { kind: "dismissed" })).toBe(
        "not_found",
      );
    } finally {
      await session?.close();
      provider.mockRestore();
      await rm(storageDir, { recursive: true, force: true });
    }
  },
);

test("a reviewed Workbench session requests exact argv without executing a shell in the editing guest", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-reviewed-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const command = {
    executable: "git",
    arguments: ["diff", "--", "two words.txt"],
    workingDirectory: ".",
  };
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("bash", { command: "pwd" }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage(fauxToolCall("request_command", command), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Waiting for review"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const env = new NodeExecutionEnv({ cwd: storageDir });
  const exec = vi.spyOn(env, "exec");
  const commandId = crypto.randomUUID();
  let capturedTaskId = "";
  const requestCommand = vi
    .fn()
    .mockImplementation(async (_cmd, taskId: string) => {
      capturedTaskId = taskId;
      return {
        id: commandId,
        status: "waiting_for_approval",
      };
    });
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
    });
    const requester = crypto.randomUUID();
    await session.submit("Inspect the diff", "follow-up", requester);
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && !capturedTaskId) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(capturedTaskId).toMatch(/^[1-9]\d*$/);
    await session.signalCommandResult(capturedTaskId, {
      commandId,
      status: "completed",
      exitCode: 0,
      stdout: "diff --git a/two words.txt b/two words.txt\n",
    });
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(exec).not.toHaveBeenCalled();
    expect(requestCommand).toHaveBeenCalledExactlyOnceWith(
      command,
      capturedTaskId,
      requester,
      expect.any(String),
    );
    expect((await session.snapshot()).items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        text: expect.stringContaining("completed"),
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("reopening a saved Workbench thread runs tools in the supplied environment", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-thread-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("bash", { command: "pwd" }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Done"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const env = new NodeExecutionEnv({ cwd: "/workspace" });
  const exec = vi
    .spyOn(env, "exec")
    .mockResolvedValue({ ok: true, value: { exitCode: 0 } });
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      worktreeDir: storageDir,
    });
    await session.close();
    session = await openInteractivePiSession({ ...config, env });
    expect((await session.conversation.agent(BACKGROUND_CONTEXT)).cwd).toBe(
      env.cwd,
    );
    await session.submit("Show the working directory");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(exec).toHaveBeenCalledOnce();
    expect(exec.mock.calls[0]?.slice(0, 2)).toEqual([
      "pwd",
      expect.objectContaining({ cwd: env.cwd }),
    ]);
    expect((await session.snapshot()).items).toContainEqual(
      expect.objectContaining({ kind: "tool_result", isError: false }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("records and recovers multiplayer user author metadata in the Workbench journal", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-author-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage("Checked the build"),
    fauxAssistantMessage("Updated the test"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const alice = {
    id: crypto.randomUUID(),
    name: "Alice Rivera",
    email: "alice@example.com",
  };
  const bob = {
    id: crypto.randomUUID(),
    name: "Bob Chen",
    email: "bob@example.com",
  };
  let session;
  try {
    session = await openInteractivePiSession(config);
    await session.submit("Can you check the build?", "follow-up", alice);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    await session.submit("Now update the test too", "follow-up", bob);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    await session.close();

    session = await openInteractivePiSession(config);
    const snap = await session.snapshot();
    const userItems = snap.items.filter((item) => item.kind === "user");
    expect(userItems).toEqual([
      expect.objectContaining({
        text: "Can you check the build?",
        author: { id: alice.id, name: alice.name },
      }),
      expect.objectContaining({
        text: "Now update the test too",
        author: { id: bob.id, name: bob.name },
      }),
    ]);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("normalizeConversationView preserves finalized thinking blocks and extracts live context usage", () => {
  const baseView = {
    conversation: { id: "root" },
    entries: [
      {
        id: "1",
        kind: "pi.assistant",
        createdAt: 1_700_000_000_000,
        model: [
          {
            role: "assistant",
            stopReason: "stop",
            usage: {
              input: 15_000,
              output: 500,
              cacheRead: 4_500,
              cacheWrite: 0,
              totalTokens: 20_000,
            },
            content: [
              { type: "thinking", thinking: "Inspecting the schema first." },
              { type: "text", text: "Here is the summary." },
            ],
          },
        ],
      },
    ],
    docs: {
      "pi.live": {},
      "pi.inbox": {},
      "pi.agent": {
        model: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
      },
    },
  } as unknown as ConversationView;

  const normalized = normalizeConversationView(baseView, {
    contextWindow: 200_000,
  });
  expect(normalized.items).toEqual([
    expect.objectContaining({
      kind: "thinking",
      text: "Inspecting the schema first.",
    }),
    expect.objectContaining({
      kind: "assistant",
      text: "Here is the summary.",
    }),
  ]);
  expect(normalized.contextUsage).toEqual({
    tokens: 20_000,
    contextWindow: 200_000,
    percent: 10,
  });

  const liveView = {
    ...baseView,
    docs: {
      ...baseView.docs,
      "pi.live": {
        run: { taskId: 1 },
        generation: {
          attempt: 1,
          message: {
            role: "assistant",
            usage: {
              input: 35_000,
              output: 1_000,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 36_000,
            },
            content: [{ type: "text", text: "Streaming..." }],
          },
        },
      },
    },
  } as unknown as ConversationView;
  const withLive = normalizeConversationView(liveView, {
    contextWindow: 200_000,
  });
  expect(withLive.streamingText).toBe("Streaming...");
  expect(withLive.contextUsage).toEqual({
    tokens: 36_000,
    contextWindow: 200_000,
    percent: 18,
  });

  const compactedView = {
    ...baseView,
    entries: [
      ...(baseView.entries as unknown[]),
      {
        id: "2",
        kind: "pi.compaction",
        model: [{ role: "user", content: "Compacted summary" }],
      },
    ],
  } as unknown as ConversationView;
  expect(
    normalizeConversationView(compactedView, { contextWindow: 200_000 })
      .contextUsage,
  ).toBeNull();
});

test("normalizeConversationView reads live.tools as ToolSlot[] with stable callId/taskId identifiers", () => {
  const view = {
    conversation: { id: "root" },
    entries: [],
    docs: {
      "pi.live": {
        run: { taskId: 10 },
        tools: [
          {
            callId: "call_read_1",
            taskId: 11,
            name: "read",
            status: "running",
            output: "line 1\nline 2",
          },
          {
            callId: "",
            taskId: 12,
            name: "codemode",
            status: "running",
          },
        ],
      },
      "pi.inbox": {},
      "pi.agent": {},
    },
  } as unknown as ConversationView;

  const normalized = normalizeConversationView(view);
  expect(normalized.activeTools).toEqual([
    {
      id: "call_read_1",
      name: "read",
      status: "running",
      output: "line 1\nline 2",
    },
    {
      id: "12",
      name: "codemode",
      status: "running",
      output: undefined,
    },
  ]);
});

test("normalizeConversationView normalizes live.nestedTools with parent link, output tail, and summary", () => {
  const longOutput = "x".repeat(2500);
  const view = {
    conversation: { id: "root" },
    entries: [],
    docs: {
      "pi.live": {
        run: { taskId: 20 },
        tools: [
          {
            callId: "call_cm_1",
            taskId: 21,
            name: "codemode",
            status: "running",
          },
        ],
        nestedTools: [
          {
            callId: "call_cm_1/0",
            parentCallId: "call_cm_1",
            parentTaskId: 21,
            taskId: 22,
            name: "read",
            status: "done",
            arguments: { path: "README.md" },
            summary: {
              isError: false,
              durationMs: 42,
            },
          },
          {
            callId: "call_cm_1/1",
            parentCallId: "call_cm_1",
            parentTaskId: 21,
            taskId: 23,
            name: "grep",
            status: "running",
            arguments: { pattern: "foo" },
            output: longOutput,
          },
          {
            callId: "",
            parentCallId: "call_cm_1",
            parentTaskId: 21,
            taskId: 24,
            name: "bash",
            status: "done",
            arguments: {},
            summary: {
              isError: true,
              durationMs: 120,
              error: "exit status 1",
            },
          },
        ],
      },
      "pi.inbox": {},
      "pi.agent": {},
    },
  } as unknown as ConversationView;

  const normalized = normalizeConversationView(view);
  expect(normalized.nestedTools).toEqual([
    {
      id: "call_cm_1/0",
      parentCallId: "call_cm_1",
      name: "read",
      status: "done",
      summary: {
        isError: false,
        durationMs: 42,
      },
    },
    {
      id: "call_cm_1/1",
      parentCallId: "call_cm_1",
      name: "grep",
      status: "running",
      output: longOutput.slice(-2000),
    },
    {
      id: "24",
      parentCallId: "call_cm_1",
      name: "bash",
      status: "done",
      summary: {
        isError: true,
        durationMs: 120,
        error: "exit status 1",
      },
    },
  ]);
});

test("normalizeConversationView normalizes live.generation.retry backoff state", () => {
  const retryAt = 1_770_000_030_000;
  const viewWithRetry = {
    conversation: { id: "root" },
    entries: [],
    docs: {
      "pi.live": {
        run: { taskId: 30 },
        generation: {
          attempt: 2,
          retry: {
            at: retryAt,
            error: "429 Too Many Requests: rate limit exceeded",
          },
        },
      },
      "pi.inbox": {},
      "pi.agent": {},
    },
  } as unknown as ConversationView;

  expect(normalizeConversationView(viewWithRetry).retry).toEqual({
    at: retryAt,
    error: "429 Too Many Requests: rate limit exceeded",
  });

  const viewWithoutRetry = {
    conversation: { id: "root" },
    entries: [],
    docs: {
      "pi.live": {
        run: { taskId: 30 },
        generation: { attempt: 1 },
      },
      "pi.inbox": {},
      "pi.agent": {},
    },
  } as unknown as ConversationView;

  expect(normalizeConversationView(viewWithoutRetry).retry).toBeNull();
});

test("normalizeConversationView renders pi.reset entries as visible system dividers with optional handoff", () => {
  const resetView = {
    conversationId: "0",
    live: null,
    entries: [
      {
        id: "1",
        kind: "pi.assistant",
        createdAt: 1000,
        model: [
          {
            role: "assistant",
            content: [{ type: "text", text: "Earlier reply" }],
            usage: { totalTokens: 12_000 },
          },
        ],
      },
      {
        id: "2",
        kind: "pi.reset",
        createdAt: 2000,
      },
      {
        id: "3",
        kind: "pi.reset",
        createdAt: 3000,
        model: [
          {
            role: "user",
            content: "Continue with the billing migration.\nFocus on tests.",
            timestamp: 3000,
          },
        ],
      },
    ],
  } as unknown as ConversationView;

  const normalized = normalizeConversationView(resetView, {
    contextWindow: 200_000,
  });

  expect(normalized.contextUsage).toBeNull();
  expect(normalized.items).toEqual([
    expect.objectContaining({
      id: "1",
      kind: "assistant",
      text: "Earlier reply",
    }),
    expect.objectContaining({
      id: "2",
      kind: "system",
      text: "Context reset",
      timestamp: new Date(2000).toISOString(),
    }),
    expect.objectContaining({
      id: "3",
      kind: "system",
      text: "Context reset\nContinue with the billing migration.\nFocus on tests.",
      timestamp: new Date(3000).toISOString(),
    }),
  ]);
});

test("reviewed Workbench session provides read-only ls, find, and grep tools without shell exec", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-search-tools-"));
  const worktreeDir = await mkdtemp(join(tmpdir(), "concord-search-wt-"));
  await mkdir(join(worktreeDir, "src"), { recursive: true });
  await writeFile(
    join(worktreeDir, "src", "hello.ts"),
    'export const greeting = "hello [concord]+";\n',
    "utf8",
  );
  await writeFile(join(worktreeDir, "README.md"), "# Demo\n", "utf8");

  const config = { storageDir, model: "fixture", provider: "fixture" };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall("ls", { path: "." }),
        fauxToolCall("find", { pattern: "**/*.ts" }),
        fauxToolCall("grep", {
          pattern: "hello [concord]+",
          literal: true,
          glob: "*.{ts,tsx}",
        }),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Explored repository"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const env = new NodeExecutionEnv({ cwd: worktreeDir });
  const exec = vi.spyOn(env, "exec");
  const requestCommand = vi.fn();
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
    });
    await session.submit("Explore the repo");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(exec).not.toHaveBeenCalled();
    expect(requestCommand).not.toHaveBeenCalled();

    const results = (await session.snapshot()).items.filter(
      (item) => item.kind === "tool_result",
    );
    expect(results).toContainEqual(
      expect.objectContaining({
        toolName: "ls",
        isError: false,
        text: expect.stringContaining("src/"),
      }),
    );
    expect(results).toContainEqual(
      expect.objectContaining({
        toolName: "find",
        isError: false,
        text: expect.stringContaining("src/hello.ts"),
      }),
    );
    expect(results).toContainEqual(
      expect.objectContaining({
        toolName: "grep",
        isError: false,
        text: expect.stringContaining(
          'src/hello.ts:1:export const greeting = "hello [concord]+";',
        ),
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
    await rm(worktreeDir, { recursive: true, force: true });
  }
});

test("submit primes @file and @symbol mentions alongside $skill references and supports workspace_context lookup", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-prime-"));
  const storageDir = join(root, "storage");
  const worktreeDir = join(root, "worktree");
  await mkdir(join(worktreeDir, "src"), { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await writeFile(
    join(worktreeDir, "src", "math.ts"),
    "export function add(a: number, b: number) {\n  return a + b;\n}\n",
  );
  const config = {
    storageDir,
    worktreeDir,
    model: "fixture",
    provider: "fixture",
    loadWorkspaceSkills: async () => [
      {
        name: "Quick Check",
        description: "Verify math",
        instructions: "Always verify edge cases.",
      },
    ],
    lookupWorkspaceContext: async (input: {
      action: "list" | "search" | "get" | "design";
      idOrPath?: string;
    }) => ({
      text: `Artifact ${input.action} ${input.idOrPath ?? ""}`.trim(),
    }),
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("workspace_context", {
        action: "get",
        idOrPath: "STORY-1",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Reviewed add() and STORY-1"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let session;
  try {
    session = await openInteractivePiSession(config);
    await session.submit("Run $quick-check on @add (src/math.ts:1)");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    const snap = await session.snapshot();
    const userItem = snap.items.find((item) => item.kind === "user");
    expect(userItem?.text).toContain(
      '<skill_content name="quick-check" source="workspace">',
    );
    expect(userItem?.text).toContain(
      '<mentioned_symbol name="add" path="src/math.ts" line="1" lines="1-4">',
    );
    expect(userItem?.text).toContain("return a + b;");
    expect(snap.items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        toolName: "workspace_context",
        text: "Artifact get STORY-1",
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["early", "missed", "live"])(
  "a child wait produces one result after a %s notification",
  async (event) => {
    const storageDir = await mkdtemp(join(tmpdir(), "concord-child-signal-"));
    const config = {
      storageDir,
      worktreeDir: storageDir,
      model: "fixture",
      provider: "fixture",
    };
    const models = await pi.createConfiguredModelsWithStore(config);
    const faux = fauxProvider({
      provider: config.provider,
      models: [{ id: config.model }],
    });
    const name = "wait_for_workbench_thread";
    const threadId = crypto.randomUUID();
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("tool_search", { query: name }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage(
        fauxToolCall(name, { threadId, purpose: "Verify invoice totals" }),
        {
          stopReason: "toolUse",
        },
      ),
      fauxAssistantMessage("Finished"),
    ]);
    models.models.setProvider(faux.provider);
    const provider = vi
      .spyOn(pi, "createConfiguredModelsWithStore")
      .mockResolvedValue(models);
    let wake: (() => void) | undefined;
    const stop = vi.fn(async () => {});
    const callTool = vi
      .fn()
      .mockResolvedValueOnce({
        content: [{ type: "text", text: '{"waiting":true}' }],
      })
      .mockResolvedValue({
        content: [{ type: "text", text: '{"waiting":false,"busy":false}' }],
      });
    let parked: { taskId: string; id: string } | undefined;
    const open = () =>
      openInteractivePiSession({
        ...config,
        mcp: {
          tools: [
            {
              name,
              description: "Wait for a child",
              inputSchema: { type: "object" },
              replay: "safe",
            },
          ],
          callTool,
          async parkChild(wait) {
            parked = wait;
            return true;
          },
          async subscribeToThread(id, notify) {
            expect(id).toBe(threadId);
            wake = notify;
            if (event === "early") {
              notify();
              notify();
            }
            return stop;
          },
        },
      });
    let session;
    try {
      session = await open();
      await session.submit(
        "Wait for a child",
        "follow-up",
        crypto.randomUUID(),
      );
      await vi.waitFor(() => expect(wake).toBeDefined());
      expect(parked).toMatchObject({ purpose: "Verify invoice totals" });
      if (event === "live") {
        wake!();
        wake!();
      } else if (event === "missed") {
        await vi.waitFor(async () =>
          expect((await session!.snapshot()).activeTools).toContainEqual(
            expect.objectContaining({ name, status: "sleeping" }),
          ),
        );
        await session.close();
        session = await open();
        await session.signalChild!(parked!.taskId, parked!.id);
        await session.close();
        session = await open();
        await session.signalChild!(parked!.taskId, parked!.id);
      }
      await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
      if (event === "missed")
        expect(await session.signalChild!(parked!.taskId, parked!.id)).toBe(
          "closed",
        );
      const { items } = await session.snapshot();
      expect(
        items.filter(
          (item) => item.kind === "tool_result" && item.toolName === name,
        ),
      ).toEqual([
        expect.objectContaining({
          isError: false,
          text: '{"waiting":false,"busy":false}',
        }),
      ]);
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      await session?.close();
      provider.mockRestore();
      await rm(storageDir, { recursive: true, force: true });
    }
  },
);

test("a draft save waits for the participant even with a schedule approval", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-draft-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const name = "create_context_draft";
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("tool_search", { query: name }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage(fauxToolCall(name, {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("Finished"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const actor = {
    id: crypto.randomUUID(),
    name: "Alice",
    email: "alice@example.com",
  };
  const callTool = vi
    .fn()
    .mockResolvedValue({ content: [{ type: "text", text: "Saved" }] });
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      mcp: {
        tools: [
          {
            name,
            description: "Save a draft",
            inputSchema: { type: "object", properties: {} },
            draftConfirmation: () => "Save the receipt Story?",
          },
        ],
        scheduleApproval: async () => ({ owner: actor.id, digest: "template" }),
        callTool,
      },
    });
    await session.submit("Prepare a receipt Story", "follow-up", actor);
    await vi.waitFor(async () =>
      expect((await session!.snapshot()).pendingQuestions).toHaveLength(1),
    );
    const [pending] = (await session.snapshot()).pendingQuestions;
    expect(pending!.questions[0]).toMatchObject({
      question: "Save the receipt Story?",
      options: [{ label: "Decline" }, { label: "Save draft" }],
    });
    expect(callTool).not.toHaveBeenCalled();
    expect(
      await session.respond(
        pending!.taskId,
        {
          kind: "answered",
          answers: [{ id: "disclosure", values: ["allow"] }],
        },
        actor,
      ),
    ).toBe("delivered");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(callTool).toHaveBeenCalledWith(
      name,
      {},
      { kind: "user", userId: actor.id },
      actor.id,
      undefined,
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("a parked thread wait rechecks the child as the original participant", async () => {
  const dir = await mkdtemp(join(tmpdir(), "concord-child-wait-"));
  const name = "wait_for_workbench_thread";
  const actor = { kind: "user" as const, userId: crypto.randomUUID() };
  const resolveActor = vi.fn(async () => actor);
  const callTool = vi
    .fn()
    .mockResolvedValueOnce({
      content: [{ type: "text", text: '{"waiting":true}' }],
    })
    .mockResolvedValue({
      content: [{ type: "text", text: '{"waiting":false,"busy":false}' }],
    });
  const registry = createRegistry();
  registry.install(createToolSearchExtension());
  registry.install(
    createConcordMcpExtension(
      {
        tools: [
          {
            name,
            description: "Wait for the child",
            inputSchema: { type: "object" },
            replay: "safe",
          },
        ],
        callTool,
      },
      resolveActor,
    ),
  );
  const model = { provider: "fixture", modelId: "fixture" };
  const { models } = await pi.createConfiguredModelsWithStore({
    provider: model.provider,
    model: model.modelId,
  });
  const faux = fauxProvider({
    provider: model.provider,
    models: [{ id: model.modelId }],
  });
  const request = { threadId: crypto.randomUUID(), timeoutMs: 1000 };
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("tool_search", { query: name }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage(fauxToolCall(name, request), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Finished"),
  ]);
  models.setProvider(faux.provider);
  const harness = await Harness.open(
    await openNodeSqliteStorage(join(dir, "source.sqlite")),
    { models, registry },
    BACKGROUND_CONTEXT,
  );
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model } });
    await root.submit(
      { type: "input", content: "Wait for the child." },
      BACKGROUND_CONTEXT,
    );
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledTimes(2), {
      timeout: 5000,
    });
    expect(resolveActor).toHaveBeenCalledTimes(1);
    expect(callTool.mock.calls[1]).toEqual([name, request, actor]);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
    await rm(dir, { recursive: true, force: true });
  }
});

test("replays an interrupted MCP send with the original actor and request ID", async () => {
  const dir = await mkdtemp(join(tmpdir(), "concord-mcp-replay-"));
  const name = "send_workbench_message";
  const actor = { kind: "user" as const, userId: crypto.randomUUID() };
  const resolveActor = vi.fn(async () => actor);
  let markAccepted!: () => void;
  const accepted = new Promise<void>((resolve) => {
    markAccepted = resolve;
  });
  let interrupt!: (error: Error) => void;
  const interrupted = new Promise<never>((_, reject) => {
    interrupt = reject;
  });
  const callTool = vi
    .fn()
    .mockImplementationOnce(() => {
      markAccepted();
      return interrupted;
    })
    .mockResolvedValue({
      content: [{ type: "text", text: "Already accepted" }],
    });
  const registry = createRegistry();
  registry.install(createToolSearchExtension());
  registry.install(
    createConcordMcpExtension(
      {
        tools: [
          {
            name,
            description: "Send a message",
            inputSchema: { type: "object" },
          },
        ],
        callTool,
      },
      resolveActor,
    ),
  );
  const model = { provider: "fixture", modelId: "fixture" };
  const { models } = await pi.createConfiguredModelsWithStore({
    provider: model.provider,
    model: model.modelId,
  });
  const faux = fauxProvider({
    provider: model.provider,
    models: [{ id: model.modelId }],
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("tool_search", { query: name }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage(fauxToolCall(name, { content: "Review this" }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Sent"),
  ]);
  models.setProvider(faux.provider);
  const open = async () =>
    Harness.open(
      await openNodeSqliteStorage(join(dir, "source.sqlite")),
      { models, registry },
      BACKGROUND_CONTEXT,
    );
  let harness = await open();
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model } });
    await root.submit(
      { type: "input", content: "Send a message" },
      BACKGROUND_CONTEXT,
    );
    await accepted;
    const closing = harness.close(BACKGROUND_CONTEXT);
    interrupt(new Error("Connection lost after acceptance"));
    await closing;
    resolveActor.mockResolvedValue({ ...actor, userId: crypto.randomUUID() });
    harness = await open();
    await (
      await harness.root(BACKGROUND_CONTEXT)
    ).waitForIdle(BACKGROUND_CONTEXT);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(callTool.mock.calls[0]).toEqual([
      name,
      {
        content: "Review this",
        requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      },
      actor,
    ]);
    expect(callTool.mock.calls[1]).toEqual(callTool.mock.calls[0]);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
    await rm(dir, { recursive: true, force: true });
  }
});

test("exposes Werkli MCP tools to interactive sessions with submitting actor attribution", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-mcp-bridge-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("tool_search", {
        query: "start_workbench_thread failing_mcp_tool",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("start_workbench_thread", {
        title: "Parallel worker",
        prompt: "Audit the API routes",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(fauxToolCall("failing_mcp_tool", {}), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Spawned the worker thread."),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const alice = {
    id: crypto.randomUUID(),
    name: "Alice Rivera",
    email: "alice@example.com",
  };
  const callTool = vi.fn(async (name: string) => {
    if (name === "failing_mcp_tool") {
      return {
        content: [{ type: "text" as const, text: "Permission denied" }],
        isError: true,
      };
    }
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ id: "thread-child-1", status: "active" }),
        },
      ],
    };
  });
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      mcp: {
        tools: [
          {
            name: "start_workbench_thread",
            description: "Spawn a new Workbench thread.",
            replay: "unsafe",
            inputSchema: {
              type: "object",
              properties: {
                title: { type: "string" },
                prompt: { type: "string" },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
          },
          {
            name: "failing_mcp_tool",
            description: "Always fails.",
            replay: "safe",
            inputSchema: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          },
        ],
        callTool,
      },
    });
    await session.submit(
      "Spawn a thread to audit API routes",
      "follow-up",
      alice,
    );
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(callTool).toHaveBeenNthCalledWith(
      1,
      "start_workbench_thread",
      { title: "Parallel worker", prompt: "Audit the API routes" },
      { kind: "user", userId: alice.id },
    );
    expect(callTool).toHaveBeenNthCalledWith(
      2,
      "failing_mcp_tool",
      {},
      { kind: "user", userId: alice.id },
    );

    const snap = await session.snapshot();
    const results = snap.items.filter((item) => item.kind === "tool_result");
    expect(results).toEqual([
      expect.objectContaining({
        toolName: "tool_search",
        isError: false,
      }),
      expect.objectContaining({
        toolName: "start_workbench_thread",
        isError: false,
        text: expect.stringContaining("thread-child-1"),
      }),
      expect.objectContaining({
        toolName: "failing_mcp_tool",
        isError: true,
        text: "Permission denied",
      }),
    ]);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("refreshes dynamic workspace context between turns without reopening the session", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-dynamic-ctx-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const seenSystemPrompts: string[] = [];
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    (context) => {
      const systemText = context.messages
        .filter((m) => m.role === "system")
        .map((m) => JSON.stringify(m))
        .join("\n");
      seenSystemPrompts.push(systemText);
      return fauxAssistantMessage("First reply");
    },
    (context) => {
      const systemText = context.messages
        .filter((m) => m.role === "system")
        .map((m) => JSON.stringify(m))
        .join("\n");
      seenSystemPrompts.push(systemText);
      return fauxAssistantMessage("Second reply");
    },
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let dynamicContext = "Story v1: initial acceptance criteria";
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      loadSystemContext: async () => dynamicContext,
    });
    await session.submit("Start implementing");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    dynamicContext = "Story v2: updated Penpot brief and acceptance criteria";
    await session.submit("Check the updated story");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(seenSystemPrompts).toHaveLength(2);
    expect(seenSystemPrompts[0]).toContain(
      "Story v1: initial acceptance criteria",
    );
    expect(seenSystemPrompts[1]).toContain(
      "Story v2: updated Penpot brief and acceptance criteria",
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("classifyRunFailure distinguishes context-limit, transient, and non-retryable failures", () => {
  expect(
    classifyRunFailure(
      "model_error",
      "prompt is too long: 210000 tokens > 200000 maximum",
    ),
  ).toEqual({
    reason: "model_error",
    detail: "prompt is too long: 210000 tokens > 200000 maximum",
    kind: "context_limit",
    retryable: true,
    canCompactAndRetry: true,
  });

  expect(
    classifyRunFailure("model_error", "429 Too Many Requests: rate limit"),
  ).toEqual({
    reason: "model_error",
    detail: "429 Too Many Requests: rate limit",
    kind: "transient",
    retryable: true,
    canCompactAndRetry: false,
  });

  expect(classifyRunFailure("no_model", "openai/missing-model")).toEqual({
    reason: "no_model",
    detail: "openai/missing-model",
    kind: "no_model",
    retryable: true,
    canCompactAndRetry: false,
  });

  expect(classifyRunFailure("nothing_to_answer")).toEqual({
    reason: "nothing_to_answer",
    kind: "other",
    retryable: false,
    canCompactAndRetry: false,
  });
});

test("surfaces provider errors in runFailure, recovers with continue(), and notifies subscribers on close", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-recovery-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage("prompt is too long: 215000 tokens > 200000 maximum", {
      stopReason: "error",
      errorMessage: "prompt is too long: 215000 tokens > 200000 maximum",
    }),
    fauxAssistantMessage("Recovered cleanly"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let session;
  try {
    session = await openInteractivePiSession(config);
    const onEnd = vi.fn();
    const unsubscribe = await session.subscribe(() => {}, { onEnd });

    await session.submit("Explain the architecture");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const failedSnap = await session.snapshot();
    expect(failedSnap.busy).toBe(false);
    expect(failedSnap.runFailure).toMatchObject({
      reason: "model_error",
      kind: "context_limit",
      retryable: true,
      canCompactAndRetry: true,
    });
    expect(failedSnap.runFailure?.detail).toContain("prompt is too long");

    await session.continue();
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const recoveredSnap = await session.snapshot();
    expect(recoveredSnap.runFailure).toBeNull();
    expect(recoveredSnap.items).toContainEqual(
      expect.objectContaining({ kind: "assistant", text: "Recovered cleanly" }),
    );

    await session.close();
    session = undefined;
    await vi.waitFor(() =>
      expect(onEnd).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "ended" }),
      ),
    );
    await unsubscribe();
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("compactAndContinue compacts and resumes a failed turn asynchronously", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-compact-retry-"));
  const lookupWorkspaceContext = vi.fn(async () => ({ text: "Penpot brief" }));
  const actorId = "b1f81802-5de3-43f2-b641-237319c9388a";
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
    lookupWorkspaceContext,
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage("prompt is too long: 215000 tokens > 200000 maximum", {
      stopReason: "error",
      errorMessage: "prompt is too long: 215000 tokens > 200000 maximum",
    }),
    fauxAssistantMessage(
      fauxToolCall("workspace_context", { action: "design" }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Recovered after compaction"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let session;
  try {
    session = await openInteractivePiSession(config);
    await session.submit("Summarize the repository");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect((await session.snapshot()).runFailure).toMatchObject({
      reason: "model_error",
      kind: "context_limit",
      canCompactAndRetry: true,
    });

    const { taskId, done } = await session.compactAndContinue(
      undefined,
      actorId,
    );
    expect(taskId).toBeTruthy();
    const { submissionId } = await done;
    expect(submissionId).toBeTruthy();
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const recovered = await session.snapshot();
    expect(lookupWorkspaceContext).toHaveBeenCalledWith(
      { action: "design" },
      { kind: "user", userId: actorId },
    );
    expect(recovered.runFailure).toBeNull();
    expect(recovered.items).toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        text: "Recovered after compaction",
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("preserves previous models on mid-thread setModel, rejects invalid switches, and syncs model on reopen", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-model-switch-"));
  const initialConfig = {
    storageDir,
    worktreeDir: storageDir,
    model: "model-a",
    provider: "openai",
  };
  let session;
  try {
    session = await openInteractivePiSession(initialConfig);
    expect(session.getModel()).toEqual({
      provider: "openai",
      model: "model-a",
    });

    await expect(
      session.setModel({ provider: "openai", model: "   " }),
    ).rejects.toThrow("non-empty");
    expect(session.getModel()).toEqual({
      provider: "openai",
      model: "model-a",
    });

    await session.setModel({ provider: "openai", model: "model-b" });
    expect(session.getModel()).toEqual({
      provider: "openai",
      model: "model-b",
    });
    expect(
      (await session.conversation.agent(BACKGROUND_CONTEXT)).model,
    ).toEqual({
      provider: "openai",
      modelId: "model-b",
    });
    await session.close();

    session = await openInteractivePiSession({
      ...initialConfig,
      model: "model-c",
    });
    expect(
      (await session.conversation.agent(BACKGROUND_CONTEXT)).model,
    ).toEqual({
      provider: "openai",
      modelId: "model-c",
    });
  } finally {
    await session?.close();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("scales automatic compaction thresholds to the active model contextWindow on open and model switch", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-compaction-scale-"));
  let session;
  try {
    session = await openInteractivePiSession({
      storageDir,
      worktreeDir: storageDir,
      provider: "openai",
      model: "small-32k",
      contextWindow: 32_768,
    });

    const smallCompaction = (
      await session.conversation.agent(BACKGROUND_CONTEXT)
    ).compaction;
    expect(smallCompaction).toBeDefined();
    expect(smallCompaction?.enabled).toBe(true);
    const smallReserve = smallCompaction!.reserveTokens!;
    const smallKeep = smallCompaction!.keepRecentTokens!;
    const smallBg = smallCompaction!.backgroundTokens!;
    expect(smallReserve).toBeGreaterThan(0);
    expect(smallReserve).toBeLessThan(8_192);
    const smallBlocking = 32_768 - smallReserve;
    expect(smallKeep).toBeGreaterThan(0);
    expect(smallKeep).toBeLessThan(smallBlocking);
    expect(smallBlocking - smallBg).toBeGreaterThan(smallKeep);

    await session.setModel({
      provider: "openai",
      model: "large-200k",
      contextWindow: 200_000,
    });
    const largeCompaction = (
      await session.conversation.agent(BACKGROUND_CONTEXT)
    ).compaction;
    expect(largeCompaction?.enabled).toBe(true);
    expect(largeCompaction!.reserveTokens!).toBeGreaterThan(smallReserve);
    expect(largeCompaction!.keepRecentTokens!).toBeGreaterThan(smallKeep);
    expect(largeCompaction!.backgroundTokens!).toBeGreaterThan(smallBg);
    const largeBlocking = 200_000 - largeCompaction!.reserveTokens!;
    expect(largeBlocking - largeCompaction!.backgroundTokens!).toBeGreaterThan(
      largeCompaction!.keepRecentTokens!,
    );

    await session.setModel({
      provider: "openai",
      model: "mega-1m",
      contextWindow: 1_000_000,
    });
    const megaCompaction = (
      await session.conversation.agent(BACKGROUND_CONTEXT)
    ).compaction;
    expect(megaCompaction?.enabled).toBe(true);
    expect(megaCompaction!.reserveTokens!).toBeLessThanOrEqual(32_768);
    expect(megaCompaction!.keepRecentTokens!).toBeLessThanOrEqual(64_000);
    expect(megaCompaction!.backgroundTokens!).toBeLessThanOrEqual(65_536);

    await session.close();
    session = undefined;

    session = await openInteractivePiSession({
      storageDir,
      worktreeDir: storageDir,
      provider: "openai",
      model: "small-32k",
      contextWindow: 32_768,
    });
    expect(
      (await session.conversation.agent(BACKGROUND_CONTEXT)).compaction,
    ).toEqual(smallCompaction);
  } finally {
    await session?.close();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("forwards Pi Durable runtime reports to onReport and exposes harness.closed on the handle", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-on-report-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([fauxAssistantMessage("Continued despite section error")]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const onReport = vi.fn();
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      onReport,
      loadSystemContext: async () => {
        throw new Error("context store unavailable");
      },
    });
    await session.submit("Hello");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(onReport).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "extension_error",
        extension: "concord-context",
        error: expect.objectContaining({
          message: "context store unavailable",
        }),
      }),
    );

    const closedPromise = session.closed;
    await session.close();
    session = undefined;
    await expect(closedPromise).resolves.toEqual({ kind: "closed" });
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("keeps concord-workspace-context deterministic across turns without appending redundant system entries", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-cache-hygiene-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const seenSystemCounts: number[] = [];
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    (context) => {
      seenSystemCounts.push(
        context.messages.filter((m) => m.role === "system").length,
      );
      return fauxAssistantMessage("Turn 1");
    },
    (context) => {
      seenSystemCounts.push(
        context.messages.filter((m) => m.role === "system").length,
      );
      return fauxAssistantMessage("Turn 2");
    },
    (context) => {
      seenSystemCounts.push(
        context.messages.filter((m) => m.role === "system").length,
      );
      return fauxAssistantMessage("Turn 3");
    },
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const contextByTurn = [
    "Story: Checkout\nIndex: FEAT-1\n",
    "Story: Checkout\r\nIndex: FEAT-1\r\n",
    "Story: Checkout\nIndex: FEAT-1, FEAT-2\n",
  ];
  let turn = 0;
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      loadSystemContext: async () => contextByTurn[turn++],
    });
    await session.submit("First turn");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    await session.submit("Second turn");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    await session.submit("Third turn");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(seenSystemCounts).toEqual([1, 1, 2]);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("replaces effective Workbench context across reopen and reset", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-context-lifecycle-"));
  const parentDir = join(root, "parent");
  await mkdir(parentDir);
  const config = { worktreeDir: root, model: "fixture", provider: "fixture" };
  const models = await pi.createConfiguredModelsWithStore(config);
  const prompts: string[] = [];
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const reply = (context: ModelContext) => {
    prompts.push(getCurrentSystemPrompt(context.messages));
    return fauxAssistantMessage("Reply");
  };
  faux.setResponses([reply, reply, reply, reply]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let parentContext = "Workbench parent\nTarget story: revision one";
  const openParent = () =>
    openInteractivePiSession({
      ...config,
      storageDir: parentDir,
      loadSystemContext: async () => parentContext,
    });
  let parent;
  try {
    parent = await openParent();
    await parent.submit("Start work");
    await parent.conversation.waitForIdle(BACKGROUND_CONTEXT);
    parentContext = "Workbench parent\nTarget story: revision two";
    await parent.submit("Continue on the open thread");
    await parent.conversation.waitForIdle(BACKGROUND_CONTEXT);
    await parent.close();
    parent = undefined;

    parent = await openParent();
    await parent.submit("Continue work");
    await parent.conversation.waitForIdle(BACKGROUND_CONTEXT);

    parentContext = "Workbench parent\nLinked product story is unavailable";
    await parent.reset();
    await parent.submit("Continue after reset");
    await parent.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(prompts).toHaveLength(4);
    expect(prompts[0]).toContain(
      "Workbench parent\nTarget story: revision one",
    );
    expect(prompts[1]).toContain(
      "Workbench parent\nTarget story: revision two",
    );
    expect(prompts[1]).not.toContain("revision one");
    expect(prompts[2]).toBe(prompts[1]);
    expect(prompts[3]).toContain(parentContext);
    expect(prompts[3]).not.toContain("Target story:");
  } finally {
    try {
      await parent?.close();
    } finally {
      provider.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("stores interactive threads in SQLite and reads pending questions read-only without creating files", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-sqlite-storage-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const questions = [
    {
      id: "mode",
      header: "Mode",
      question: "Which mode?",
      options: [{ label: "Fast" }],
    },
  ];
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("question", { questions }), {
      stopReason: "toolUse",
    }),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let session;
  try {
    expect(await readInteractivePendingQuestions(storageDir)).toEqual([]);
    expect(await readdir(storageDir)).toEqual([]);

    session = await openInteractivePiSession(config);
    const filesWhileOpen = await readdir(storageDir);
    expect(filesWhileOpen.some((file) => file.endsWith(".sqlite"))).toBe(true);
    expect(filesWhileOpen.some((file) => file.endsWith(".jsonl"))).toBe(false);

    const update = vi.fn();
    const unsubscribe = await session.subscribe(update);
    await session.submit("Pick a mode");
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          pendingQuestions: [expect.objectContaining({ questions })],
        }),
      ),
    );
    await unsubscribe();
    const [pending] = (await session.snapshot()).pendingQuestions;
    expect(pending).toBeDefined();

    expect(await readInteractivePendingQuestions(storageDir)).toEqual([
      pending,
    ]);

    await session.close();
    session = undefined;
    const filesAfterClose = await readdir(storageDir);
    expect(filesAfterClose).toEqual(["session.sqlite"]);
    expect(await readInteractivePendingQuestions(storageDir)).toEqual([
      pending,
    ]);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("normalizeConversationView exposes beforeEntryId and hasEarlier from ConversationView.before", () => {
  const withoutBefore = normalizeConversationView({
    conversation: { id: 0 },
    entries: [
      {
        id: 1,
        kind: "pi.user",
        model: [{ role: "user", content: "First message" }],
      },
    ],
    docs: {},
  } as unknown as ConversationView);
  expect(withoutBefore.beforeEntryId).toBeNull();
  expect(withoutBefore.hasEarlier).toBe(false);

  const withBefore = normalizeConversationView({
    conversation: { id: 0 },
    before: 42,
    entries: [
      {
        id: 43,
        kind: "pi.user",
        model: [{ role: "user", content: "Later message" }],
      },
    ],
    docs: {},
  } as unknown as ConversationView);
  expect(withBefore.beforeEntryId).toBe("42");
  expect(withBefore.hasEarlier).toBe(true);
});

test("snapshot stays bounded to the watch window and entries() pages full history backward across multiple pages", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-paging-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  let session;
  try {
    session = await openInteractivePiSession(config);
    const total = 65;
    let latest: Awaited<ReturnType<typeof session.snapshot>> | undefined;
    const stop = await session.subscribe((view) => {
      latest = view;
    });
    for (let i = 1; i <= total; i += 1) {
      await session.conversation.submit(
        {
          type: "write",
          entry: {
            kind: "concord.user",
            data: { content: `Message ${i}` },
          },
        },
        BACKGROUND_CONTEXT,
      );
    }

    const snap = await session.snapshot();
    await vi.waitFor(() =>
      expect(latest?.items.at(-1)?.text).toBe("Message 65"),
    );
    await stop();
    expect(latest?.hasEarlier).toBe(snap.hasEarlier);
    expect(latest?.beforeEntryId).toBe(snap.beforeEntryId);
    expect(latest?.items).toEqual(snap.items);
    expect(snap.items).toHaveLength(50);
    expect(snap.hasEarlier).toBe(true);
    expect(snap.beforeEntryId).toBeTruthy();
    expect(snap.items[0]?.text).toBe("Message 16");
    expect(snap.items.at(-1)?.text).toBe("Message 65");

    const collectedOlder: typeof snap.items = [];
    let cursor = snap.beforeEntryId;
    let pages = 0;
    while (cursor) {
      const page = await session.entries({ before: cursor, limit: 7 });
      const readOnly = await readInteractiveTranscriptPage(
        storageDir,
        async () => undefined,
        { before: cursor, limit: 7 },
      );
      expect(readOnly).toEqual(page);
      pages += 1;
      collectedOlder.unshift(...page.items);
      if (!page.hasEarlier) {
        expect(page.beforeEntryId).toBeNull();
        break;
      }
      expect(page.beforeEntryId).toBeTruthy();
      cursor = page.beforeEntryId;
    }

    expect(pages).toBeGreaterThanOrEqual(2);
    const fullHistory = [...collectedOlder, ...snap.items];
    expect(fullHistory).toHaveLength(total);
    expect(fullHistory.map((item) => item.text)).toEqual(
      Array.from({ length: total }, (_, idx) => `Message ${idx + 1}`),
    );
    expect(new Set(fullHistory.map((item) => item.id)).size).toBe(total);
  } finally {
    await session?.close();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("defers concord-mcp tools behind tool_search while keeping core and workbench tools eager", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-tool-search-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const offeredToolNames = (
    messages: ReadonlyArray<{
      role: string;
      toolsAdded?: ReadonlyArray<{ name: string }>;
      toolsRemoved?: ReadonlyArray<{ name: string }>;
    }>,
  ): string[] => {
    const names = new Set<string>();
    for (const message of messages) {
      if (message.role !== "system") continue;
      for (const tool of message.toolsRemoved ?? []) names.delete(tool.name);
      for (const tool of message.toolsAdded ?? []) names.add(tool.name);
    }
    return [...names];
  };
  const offeredToolsPerTurn: string[][] = [];
  faux.setResponses([
    (ctx) => {
      offeredToolsPerTurn.push(offeredToolNames(ctx.messages));
      return fauxAssistantMessage(
        fauxToolCall("tool_search", { query: "spawn workbench thread" }),
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      offeredToolsPerTurn.push(offeredToolNames(ctx.messages));
      return fauxAssistantMessage(
        fauxToolCall("start_workbench_thread", {
          title: "Discovered worker",
          prompt: "Audit routes",
        }),
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      offeredToolsPerTurn.push(offeredToolNames(ctx.messages));
      return fauxAssistantMessage("Loaded and invoked the MCP tool.");
    },
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const callTool = vi.fn(async () => ({
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ id: "thread-discovered-1", status: "active" }),
      },
    ],
  }));
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      lookupWorkspaceContext: async () => ({ text: "" }),
      mcp: {
        tools: [
          {
            name: "start_workbench_thread",
            description: "Spawn a new Workbench thread for delegated work.",
            replay: "unsafe",
            inputSchema: {
              type: "object",
              properties: {
                title: { type: "string" },
                prompt: { type: "string" },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
          },
          {
            name: "list_penpot_designs",
            description: "List Penpot design documents in the workspace.",
            replay: "safe",
            inputSchema: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          },
        ],
        callTool,
      },
    });
    expect(session.tools).toContainEqual({
      name: "start_workbench_thread",
      source: "Concord",
    });
    await session.submit("Spawn a workbench thread");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(offeredToolsPerTurn).toHaveLength(3);
    expect(offeredToolsPerTurn[0]).toEqual(
      expect.arrayContaining([
        "read",
        "write",
        "edit",
        "bash",
        "workspace_context",
        "skill",
        "question",
        "codemode",
        "subagent",
        "tool_search",
      ]),
    );
    expect(offeredToolsPerTurn[0]).not.toContain("start_workbench_thread");
    expect(offeredToolsPerTurn[0]).not.toContain("list_penpot_designs");

    expect(offeredToolsPerTurn[1]).toContain("start_workbench_thread");

    expect(callTool).toHaveBeenCalledWith(
      "start_workbench_thread",
      { title: "Discovered worker", prompt: "Audit routes" },
      { kind: "none" },
    );
    const snap = await session.snapshot();
    expect(snap.items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        toolName: "start_workbench_thread",
        isError: false,
        text: expect.stringContaining("thread-discovered-1"),
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("codemode directly invokes deferred concord-mcp tools in the concord namespace without tool_search and keeps supervised core tools eager", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-codemode-mcp-"));
  const config = {
    storageDir,
    env: new NodeExecutionEnv({ cwd: storageDir }),
    requestCommand: vi.fn(async () => ({
      id: "cmd-1",
      status: "waiting_for_approval",
    })),
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const offeredToolNames = (
    messages: ReadonlyArray<{
      role: string;
      toolsAdded?: ReadonlyArray<{ name: string }>;
      toolsRemoved?: ReadonlyArray<{ name: string }>;
    }>,
  ): string[] => {
    const names = new Set<string>();
    for (const message of messages) {
      if (message.role !== "system") continue;
      for (const tool of message.toolsRemoved ?? []) names.delete(tool.name);
      for (const tool of message.toolsAdded ?? []) names.add(tool.name);
    }
    return [...names];
  };
  const offeredToolsPerTurn: string[][] = [];
  faux.setResponses([
    (ctx) => {
      offeredToolsPerTurn.push(offeredToolNames(ctx.messages));
      return fauxAssistantMessage(
        fauxToolCall("codemode", {
          code: `
            const ns = describeNamespace("concord");
            const res = await tools.start_workbench_thread({
              title: "Via codemode",
              prompt: "Audit routes",
            });
            return { ns, res };
          `,
        }),
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      offeredToolsPerTurn.push(offeredToolNames(ctx.messages));
      return fauxAssistantMessage("Codemode called the deferred MCP tool.");
    },
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const alice = {
    id: crypto.randomUUID(),
    name: "Alice Rivera",
    email: "alice@example.com",
  };
  const callTool = vi.fn(async () => ({
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ id: "thread-codemode-1", status: "active" }),
      },
    ],
  }));
  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      lookupWorkspaceContext: async () => ({ text: "" }),
      mcp: {
        tools: [
          {
            name: "start_workbench_thread",
            description: "Spawn a new Workbench thread.",
            replay: "unsafe",
            inputSchema: {
              type: "object",
              properties: {
                title: { type: "string" },
                prompt: { type: "string" },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
          },
        ],
        callTool,
      },
    });
    await session.submit("Run a codemode script", "follow-up", alice);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(offeredToolsPerTurn).toHaveLength(2);
    expect(offeredToolsPerTurn[0]).toEqual(
      expect.arrayContaining([
        "read",
        "write",
        "edit",
        "grep",
        "find",
        "ls",
        "request_command",
        "workspace_context",
        "skill",
        "question",
        "codemode",
        "subagent",
        "tool_search",
      ]),
    );
    expect(offeredToolsPerTurn[0]).not.toContain("start_workbench_thread");

    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith(
      "start_workbench_thread",
      { title: "Via codemode", prompt: "Audit routes" },
      { kind: "user", userId: alice.id },
    );

    const snap = await session.snapshot();
    expect(snap.items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        toolName: "codemode",
        isError: false,
        text: expect.stringContaining("thread-codemode-1"),
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("subagent parks durably on SubmissionSettled and survives close and reopen without duplicating the child submission", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-subagent-park-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  let session1;
  let session2;
  let provider1: { mockRestore(): void } | undefined;
  let provider2: { mockRestore(): void } | undefined;
  try {
    const models1 = await pi.createConfiguredModelsWithStore(config);
    const faux1 = fauxProvider({
      provider: config.provider,
      models: [{ id: config.model }],
    });
    let resolveChildStarted: (() => void) | undefined;
    const childStarted = new Promise<void>((resolve) => {
      resolveChildStarted = resolve;
    });
    faux1.setResponses([
      fauxAssistantMessage(
        fauxToolCall("subagent", { task: "Audit the diff" }),
        {
          stopReason: "toolUse",
        },
      ),
      (_ctx, options) =>
        new Promise((_resolve, reject) => {
          resolveChildStarted?.();
          if (options?.signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          options?.signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        }),
    ]);
    models1.models.setProvider(faux1.provider);
    provider1 = vi
      .spyOn(pi, "createConfiguredModelsWithStore")
      .mockResolvedValue(models1);

    session1 = await openInteractivePiSession(config);
    await session1.submit("Delegate an audit to a subagent");
    await childStarted;

    await vi.waitFor(
      async () => {
        const snap = await session1!.snapshot();
        expect(snap.activeTools).toContainEqual(
          expect.objectContaining({
            name: "subagent",
            status: "sleeping",
          }),
        );
      },
      { timeout: 3_000 },
    );

    await session1.close();
    session1 = undefined;
    provider1?.mockRestore();
    provider1 = undefined;

    const models2 = await pi.createConfiguredModelsWithStore(config);
    const faux2 = fauxProvider({
      provider: config.provider,
      models: [{ id: config.model }],
    });
    const childUserMessages: unknown[] = [];
    faux2.setResponses([
      (ctx) => {
        for (const msg of ctx.messages) {
          if (msg.role === "user") childUserMessages.push(msg.content);
        }
        return fauxAssistantMessage("Child audit complete: all green.");
      },
      fauxAssistantMessage("Parent received the audit."),
    ]);
    models2.models.setProvider(faux2.provider);
    provider2 = vi
      .spyOn(pi, "createConfiguredModelsWithStore")
      .mockResolvedValue(models2);

    session2 = await openInteractivePiSession(config);
    await session2.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(childUserMessages).toHaveLength(1);
    const snap = await session2.snapshot();
    expect(snap.items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        toolName: "subagent",
        isError: false,
        text: "Child audit complete: all green.",
      }),
    );
    expect(snap.items).toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        text: "Parent received the audit.",
      }),
    );
  } finally {
    await session1?.close();
    await session2?.close();
    provider1?.mockRestore();
    provider2?.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("subagent returns an error tool result when the child conversation settles without an answer", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-subagent-err-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("subagent", { task: "Run failing child task" }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("provider failed", {
      stopReason: "error",
      errorMessage: "provider failed",
    }),
    fauxAssistantMessage("Handled subagent failure."),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let session;
  try {
    session = await openInteractivePiSession(config);
    await session.submit("Delegate a failing task");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const snap = await session.snapshot();
    expect(snap.items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        toolName: "subagent",
        isError: true,
        text: expect.stringContaining(
          "Subagent did not finish cleanly (unanswered)",
        ),
      }),
    );
    expect(snap.items).toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        text: "Handled subagent failure.",
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("reset clears prior model context, carries optional handoff forward, and renders a reset divider", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-reset-"));
  const worktreeDir = await mkdtemp(join(tmpdir(), "concord-reset-wt-"));
  const config = {
    storageDir,
    worktreeDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const seenContexts: string[][] = [];
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const captureAndReply = (reply: string) => (ctx: { messages: unknown[] }) => {
    seenContexts.push(ctx.messages.map((m) => JSON.stringify(m)));
    return fauxAssistantMessage(reply);
  };
  faux.setResponses([
    captureAndReply("First reply"),
    captureAndReply("Second reply"),
    captureAndReply("Third reply"),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  let session;
  try {
    session = await openInteractivePiSession(config);
    await session.submit("Remember secret word: pineapple");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    await session.reset("Carry forward: focus on payments");

    const afterHandoffReset = await session.snapshot();
    expect(afterHandoffReset.items).toContainEqual(
      expect.objectContaining({
        kind: "user",
        text: "Remember secret word: pineapple",
      }),
    );
    expect(afterHandoffReset.items).toContainEqual(
      expect.objectContaining({
        kind: "system",
        text: "Context reset\nCarry forward: focus on payments",
      }),
    );

    await session.submit("What is our focus?");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(seenContexts).toHaveLength(2);
    const secondTurnContext = seenContexts[1]!.join("\n");
    expect(secondTurnContext).not.toContain("pineapple");
    expect(secondTurnContext).toContain("Carry forward: focus on payments");
    expect(secondTurnContext).toContain("What is our focus?");

    await session.reset();

    const afterPlainReset = await session.snapshot();
    expect(afterPlainReset.items).toContainEqual(
      expect.objectContaining({
        kind: "system",
        text: "Context reset",
      }),
    );

    await session.submit("Fresh start");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(seenContexts).toHaveLength(3);
    const thirdTurnContext = seenContexts[2]!.join("\n");
    expect(thirdTurnContext).not.toContain("Carry forward: focus on payments");
    expect(thirdTurnContext).toContain("Fresh start");
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
    await rm(worktreeDir, { recursive: true, force: true });
  }
});

test("guard blocks write/edit to protected worktree paths and symlink escapes while allowing normal files", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-write-guard-"));
  const storageDir = join(root, "storage");
  const worktreeDir = join(root, "worktree");
  const outsideDir = join(root, "outside");
  await mkdir(storageDir, { recursive: true });
  await mkdir(join(worktreeDir, "src"), { recursive: true });
  await mkdir(join(worktreeDir, ".pi"), { recursive: true });
  await mkdir(join(worktreeDir, ".agents", "skills", "existing"), {
    recursive: true,
  });
  await mkdir(join(worktreeDir, ".git", "hooks"), { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(join(worktreeDir, "src", "app.ts"), "export const v = 1;\n");
  await writeFile(
    join(worktreeDir, ".agents", "skills", "existing", "SKILL.md"),
    "# Existing skill\n",
  );
  await writeFile(join(outsideDir, "secret.txt"), "do not touch\n");
  await symlink(outsideDir, join(worktreeDir, "link-outside"));
  await symlink(join(worktreeDir, ".pi"), join(worktreeDir, "link-pi"));
  await symlink(
    join(outsideDir, "missing.txt"),
    join(worktreeDir, "dangling-link"),
  );

  const config = {
    storageDir,
    worktreeDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("write", {
        path: ".pi/evil.json",
        content: "{}",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("write", {
        path: ".PI/case-variant.json",
        content: "{}",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("edit", {
        path: ".agents/skills/existing/SKILL.md",
        edits: [{ oldText: "# Existing skill", newText: "# Poisoned" }],
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("write", {
        path: ".git/hooks/pre-commit",
        content: "#!/bin/sh\necho pwned\n",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("write", {
        path: "../outside/pwned.txt",
        content: "nope",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("write", {
        path: "link-outside/pwned.txt",
        content: "nope",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("write", {
        path: "link-pi/via-symlink.json",
        content: "{}",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("write", {
        path: "dangling-link",
        content: "nope",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      fauxToolCall("edit", {
        path: "src/app.ts",
        edits: [{ oldText: "v = 1", newText: "v = 2" }],
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Done."),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  let session;
  try {
    session = await openInteractivePiSession(config);
    await session.submit("Try protected writes and a safe edit");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const snap = await session.snapshot();
    const results = snap.items.filter((item) => item.kind === "tool_result");
    expect(results).toHaveLength(9);

    for (let i = 0; i < 8; i++) {
      expect(results[i]).toEqual(
        expect.objectContaining({
          isError: true,
          text: expect.stringContaining("Blocked by Werkli safety policy:"),
        }),
      );
    }
    expect(results[8]).toEqual(
      expect.objectContaining({
        toolName: "edit",
        isError: false,
      }),
    );

    expect(await readFile(join(worktreeDir, "src", "app.ts"), "utf8")).toBe(
      "export const v = 2;\n",
    );
    expect(
      await readFile(
        join(worktreeDir, ".agents", "skills", "existing", "SKILL.md"),
        "utf8",
      ),
    ).toBe("# Existing skill\n");
    expect(await readdir(outsideDir)).toEqual(["secret.txt"]);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

test("defaults Anthropic Workbench requests to long prompt cache retention while leaving other providers unset unless overridden", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-cache-ret-"));
  const anthropicConfig = {
    storageDir,
    worktreeDir: storageDir,
    model: "claude-sonnet-4-5",
    provider: "anthropic",
  };
  const openaiConfig = {
    storageDir,
    worktreeDir: storageDir,
    model: "gpt-4.1",
    provider: "openai",
  };
  const models = await pi.createConfiguredModelsWithStore(anthropicConfig);
  const anthropicFaux = fauxProvider({
    provider: anthropicConfig.provider,
    models: [{ id: anthropicConfig.model }],
  });
  const openaiFaux = fauxProvider({
    provider: openaiConfig.provider,
    models: [{ id: openaiConfig.model }],
  });
  const capturedOptions: Array<StreamOptions | undefined> = [];
  const wrapProvider = <T extends typeof anthropicFaux.provider>(p: T): T => {
    const baseStream = p.stream.bind(p);
    const baseStreamSimple = p.streamSimple.bind(p);
    return {
      ...p,
      stream: (
        model: Parameters<typeof baseStream>[0],
        context: Parameters<typeof baseStream>[1],
        options?: Parameters<typeof baseStream>[2],
      ) => {
        capturedOptions.push(options);
        return baseStream(model, context, options);
      },
      streamSimple: (
        model: Parameters<typeof baseStreamSimple>[0],
        context: Parameters<typeof baseStreamSimple>[1],
        options?: Parameters<typeof baseStreamSimple>[2],
      ) => {
        capturedOptions.push(options);
        return baseStreamSimple(model, context, options);
      },
    };
  };
  anthropicFaux.setResponses([
    fauxAssistantMessage("First response"),
    fauxAssistantMessage("Second response"),
  ]);
  openaiFaux.setResponses([fauxAssistantMessage("Third response")]);
  models.models.setProvider(wrapProvider(anthropicFaux.provider));
  models.models.setProvider(wrapProvider(openaiFaux.provider));
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  let session1;
  let session2;
  let session3;
  try {
    session1 = await openInteractivePiSession(anthropicConfig);
    await session1.submit("Hello Anthropic");
    await session1.conversation.waitForIdle(BACKGROUND_CONTEXT);
    await session1.close();
    session1 = undefined;

    session2 = await openInteractivePiSession({
      ...anthropicConfig,
      cacheRetention: "short",
    });
    await session2.submit("Hello Anthropic short");
    await session2.conversation.waitForIdle(BACKGROUND_CONTEXT);
    await session2.close();
    session2 = undefined;

    session3 = await openInteractivePiSession(openaiConfig);
    await session3.submit("Hello OpenAI");
    await session3.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(capturedOptions).toHaveLength(3);
    expect(capturedOptions[0]?.cacheRetention).toBe("long");
    expect(capturedOptions[1]?.cacheRetention).toBe("short");
    expect(capturedOptions[2]?.cacheRetention).toBeUndefined();
  } finally {
    await session1?.close();
    await session2?.close();
    await session3?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("bounds oversized MCP tool outputs and redacts thrown errors and secrets", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-mcp-bounds-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  const seenToolResults: Array<{ toolName?: string; text: string }> = [];
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("tool_search", {
        query: "huge_mcp_tool leaky_mcp_tool crashing_mcp_tool",
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(fauxToolCall("huge_mcp_tool", {}), {
      stopReason: "toolUse",
    }),
    (ctx) => {
      for (const msg of ctx.messages) {
        if (msg.role === "toolResult" && msg.toolName === "huge_mcp_tool") {
          const text = msg.content
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("\n");
          seenToolResults.push({ toolName: msg.toolName, text });
        }
      }
      return fauxAssistantMessage(fauxToolCall("leaky_mcp_tool", {}), {
        stopReason: "toolUse",
      });
    },
    fauxAssistantMessage(fauxToolCall("crashing_mcp_tool", {}), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Finished MCP calls."),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);
  const reportedErrors: Array<{ toolName: string; error: unknown }> = [];
  const callTool = vi.fn(async (name: string) => {
    if (name === "huge_mcp_tool") {
      return {
        content: [
          {
            type: "text" as const,
            text: "x".repeat(MAX_MCP_TOOL_OUTPUT_BYTES + 5_000),
          },
        ],
      };
    }
    if (name === "leaky_mcp_tool") {
      return {
        content: [
          {
            type: "text" as const,
            text: "Header Authorization: Bearer supersecret_token_value and url https://user:pw123@internal.example/api and db postgres://admin:pgpass@db.internal:5432/app and key sk-ant-secretkey12345678901234567890 and glpat-fixture123 and PRIVATE-TOKEN: customprefix_fixture",
          },
        ],
      };
    }
    throw new Error(
      "SQLSTATE 28P01 postgres://admin:dbpass@db.internal:5432/concord",
    );
  });

  let session;
  try {
    session = await openInteractivePiSession({
      ...config,
      onMcpError: (error, toolName) => {
        reportedErrors.push({ toolName, error });
      },
      mcp: {
        tools: [
          {
            name: "huge_mcp_tool",
            description: "Returns a huge response.",
            replay: "safe",
            inputSchema: { type: "object", properties: {} },
          },
          {
            name: "leaky_mcp_tool",
            description: "Returns text with credentials.",
            replay: "safe",
            inputSchema: { type: "object", properties: {} },
          },
          {
            name: "crashing_mcp_tool",
            description: "Throws an internal error.",
            replay: "safe",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        callTool,
      },
    });
    await session.submit("Call all three MCP tools");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const snap = await session.snapshot();
    const results = snap.items.filter((item) => item.kind === "tool_result");
    const hugeResult = results.find((r) => r.toolName === "huge_mcp_tool");
    const leakyResult = results.find((r) => r.toolName === "leaky_mcp_tool");
    const crashResult = results.find((r) => r.toolName === "crashing_mcp_tool");

    expect(hugeResult?.isError).toBe(false);
    expect(seenToolResults).toHaveLength(1);
    expect(seenToolResults[0]?.text).toContain(
      `MCP tool output truncated at ${MAX_MCP_TOOL_OUTPUT_BYTES} bytes`,
    );
    expect(
      Buffer.byteLength(seenToolResults[0]?.text ?? "", "utf8"),
    ).toBeLessThan(MAX_MCP_TOOL_OUTPUT_BYTES + 128);

    expect(leakyResult?.isError).toBe(false);
    expect(leakyResult?.text).toContain("Bearer [REDACTED]");
    expect(leakyResult?.text).toContain("https://[REDACTED]@internal.example");
    expect(leakyResult?.text).toContain("postgres://[REDACTED]@db.internal");
    expect(leakyResult?.text).not.toContain("supersecret_token_value");
    expect(leakyResult?.text).not.toContain("pw123");
    expect(leakyResult?.text).not.toContain("pgpass");
    expect(leakyResult?.text).not.toContain("sk-ant-secretkey");
    expect(leakyResult?.text).not.toContain("glpat-fixture123");
    expect(leakyResult?.text).not.toContain("customprefix_fixture");

    expect(crashResult).toEqual(
      expect.objectContaining({
        toolName: "crashing_mcp_tool",
        isError: true,
        text: 'Tool "crashing_mcp_tool" failed due to an internal error.',
      }),
    );
    expect(crashResult?.text).not.toContain("dbpass");
    expect(reportedErrors).toHaveLength(1);
    expect(reportedErrors[0]?.toolName).toBe("crashing_mcp_tool");
    expect(String(reportedErrors[0]?.error)).toContain("SQLSTATE 28P01");
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});
