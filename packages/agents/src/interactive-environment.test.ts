import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { expect, test, vi } from "vitest";
import {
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
