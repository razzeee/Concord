import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationView } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { expect, test, vi } from "vitest";
import {
  classifyRunFailure,
  normalizeConversationView,
  openInteractivePiSession,
  readInteractivePendingQuestions,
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
          expect.objectContaining({
            kind: "tool_result",
            text: JSON.stringify(response),
          }),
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
  const requestCommand = vi.fn().mockResolvedValue({
    id: crypto.randomUUID(),
    status: "waiting_for_approval",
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
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(exec).not.toHaveBeenCalled();
    expect(requestCommand).toHaveBeenCalledExactlyOnceWith(
      command,
      expect.any(String),
      requester,
    );
    expect((await session.snapshot()).items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        text: expect.stringContaining("waiting_for_approval"),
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
        author: alice,
      }),
      expect.objectContaining({ text: "Now update the test too", author: bob }),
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

test("reviewed Workbench session provides read-only ls, find, and grep tools without shell exec", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-search-tools-"));
  const worktreeDir = await mkdtemp(join(tmpdir(), "concord-search-wt-"));
  await mkdir(join(worktreeDir, "src"), { recursive: true });
  await writeFile(
    join(worktreeDir, "src", "hello.ts"),
    'export const greeting = "hello concord";\n',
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
        fauxToolCall("grep", { pattern: "hello concord", literal: true }),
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
          'src/hello.ts:1:export const greeting = "hello concord";',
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

test("exposes Concord MCP tools to interactive sessions with submitting actor attribution", async () => {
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

test("exposes Concord MCP tools to interactive sessions with submitting actor attribution", async () => {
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

    const { taskId, done } = await session.compactAndContinue();
    expect(taskId).toBeTruthy();
    const { submissionId } = await done;
    expect(submissionId).toBeTruthy();
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const recovered = await session.snapshot();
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
