import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  openInteractivePiSession,
  INTERACTIVE_SQLITE_FILENAME,
  readInteractiveSubmissionReceipt,
  readWorkbenchCommandsToResume,
  type WorkbenchCommandResult,
} from "./interactive.js";
import * as pi from "./pi-durable.js";

async function waitUntil(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for condition");
}

test("request_command parks durably across close/reopen and resumes when signaled with command output", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-req-cmd-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const command = {
    executable: "git",
    arguments: ["status", "--short"],
    workingDirectory: ".",
  };
  const commandId = crypto.randomUUID();
  let capturedTaskId = "";
  let capturedIdempotencyKey = "";

  const makeModels = async (
    responses: ReturnType<typeof fauxAssistantMessage>[],
  ) => {
    const models = await pi.createConfiguredModelsWithStore(config);
    const faux = fauxProvider({
      provider: config.provider,
      models: [{ id: config.model }],
    });
    faux.setResponses(responses);
    models.models.setProvider(faux.provider);
    return models;
  };

  const models1 = await makeModels([
    fauxAssistantMessage("Earlier answer"),
    fauxAssistantMessage(fauxToolCall("request_command", command), {
      stopReason: "toolUse",
    }),
  ]);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValueOnce(models1);

  const env = new NodeExecutionEnv({ cwd: storageDir });
  const requestCommand = vi
    .fn()
    .mockImplementation(
      async (
        _cmd,
        taskId: string,
        _actorId?: string,
        idempotencyKey?: string,
      ) => {
        capturedTaskId = taskId;
        capturedIdempotencyKey = idempotencyKey ?? "";
        return {
          id: commandId,
          status: "waiting_for_approval",
          reviewPath: "/ws/workbench/1",
        };
      },
    );

  let session: Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
    });
    const requester = crypto.randomUUID();
    await session.submit("Earlier prompt", "follow-up", requester);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    const submissionActor = { id: requester, requestId: crypto.randomUUID() };
    const submitted = await session.submit(
      "Check git status",
      "follow-up",
      submissionActor,
    );

    await waitUntil(async () => {
      const view = await session!.snapshot();
      return view.activeTools.some(
        (tool) => tool.name === "request_command" && tool.status === "sleeping",
      );
    });

    expect(requestCommand).toHaveBeenCalledTimes(1);
    expect(capturedTaskId).toMatch(/^[1-9]\d*$/);
    expect(capturedIdempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    await session.close();
    session = undefined;
    const readReceipt = () =>
      readInteractiveSubmissionReceipt(
        storageDir,
        requester,
        submissionActor.requestId,
      );
    expect(await readReceipt()).toEqual({ ...submitted, status: "placed" });
    expect(
      await readInteractiveSubmissionReceipt(
        storageDir,
        crypto.randomUUID(),
        submissionActor.requestId,
      ),
    ).toBeNull();

    const models2 = await makeModels([
      fauxAssistantMessage("The working tree has modified README.md."),
      fauxAssistantMessage("Later answer"),
    ]);
    provider.mockResolvedValueOnce(models2);

    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
    });

    expect(requestCommand).toHaveBeenCalledTimes(1);
    expect(
      await session.submit("Check git status", "follow-up", submissionActor),
    ).toEqual(submitted);
    const parkedView = await session.snapshot();
    expect(parkedView.busy).toBe(true);

    const terminalResult: WorkbenchCommandResult = {
      commandId,
      status: "completed",
      exitCode: 0,
      stdout: " M README.md\n",
      stderr: "",
    };
    const delivered = await session.signalCommandResult(
      capturedTaskId,
      terminalResult,
    );
    expect(delivered).toBe("delivered");

    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    const finalView = await session.snapshot();
    const turnItems = finalView.items.slice(
      finalView.items.findIndex(
        (item) => item.kind === "user" && item.text === "Check git status",
      ),
    );
    expect(turnItems.map((item) => item.kind)).toEqual([
      "user",
      "tool_call",
      "tool_result",
      "assistant",
    ]);
    await session.submit("Later prompt", "follow-up", requester);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(await readReceipt()).toEqual({
      ...submitted,
      status: "done",
      answerEntryId: turnItems.at(-1)!.id,
    });
    expect(finalView.busy).toBe(false);
    expect(finalView.items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        text: expect.stringContaining(" M README.md"),
      }),
    );
    expect(finalView.items).toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        text: "The working tree has modified README.md.",
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test.each([false, true])(
  "three parked commands resume from stored results without a notification (reopened: %s)",
  async (reopen) => {
    const storageDir = await mkdtemp(
      join(tmpdir(), "concord-queued-commands-"),
    );
    const config = { storageDir, model: "fixture", provider: "fixture" };
    const models = await pi.createConfiguredModelsWithStore(config);
    const faux = fauxProvider({
      provider: config.provider,
      models: [{ id: config.model }],
    });
    faux.setResponses([
      fauxAssistantMessage(
        ["node", "pnpm", "git"].map((executable) =>
          fauxToolCall("request_command", {
            executable,
            arguments: ["--version"],
            workingDirectory: ".",
          }),
        ),
        { stopReason: "toolUse" },
      ),
      async () => {
        expect(await readWorkbenchCommandsToResume(storageDir)).toHaveLength(1);
        return fauxAssistantMessage("The commands could not run.");
      },
    ]);
    models.models.setProvider(faux.provider);
    const provider = vi
      .spyOn(pi, "createConfiguredModelsWithStore")
      .mockResolvedValue(models);
    const requestCommand = vi.fn(async () => ({
      id: crypto.randomUUID(),
      status: "execution_queued" as const,
    }));
    let terminal = false;
    const options = {
      ...config,
      env: new NodeExecutionEnv({ cwd: storageDir }),
      requestCommand,
      lookupCommandResult: async (
        commandId: string,
      ): Promise<WorkbenchCommandResult | null> =>
        terminal
          ? {
              commandId,
              status: "failed",
              reason: "Workbench command execution is unavailable.",
            }
          : null,
    };
    let session = await openInteractivePiSession(
      reopen ? { ...config, env: options.env, requestCommand } : options,
    );
    try {
      await session.submit(
        "Check the versions",
        "follow-up",
        crypto.randomUUID(),
      );
      await waitUntil(
        async () =>
          (await session.snapshot()).activeTools.filter(
            (tool) =>
              tool.name === "request_command" && tool.status === "sleeping",
          ).length === 3,
      );
      if (reopen) {
        await session.close();
        expect(await readWorkbenchCommandsToResume(storageDir)).toHaveLength(3);
        const journal = await openNodeSqliteDatabase(
          join(storageDir, INTERACTIVE_SQLITE_FILENAME),
        );
        try {
          await journal.exec(`UPDATE tasks SET status = 'running',
            record = json_remove(json_set(record, '$.state.status', 'running'), '$.state.signals')
            WHERE status = 'sleeping'`);
        } finally {
          await journal.close();
        }
        expect(await readWorkbenchCommandsToResume(storageDir)).toHaveLength(3);
        session = await openInteractivePiSession(options);
      }
      terminal = true;
      await waitUntil(async () => !(await session.snapshot()).busy, 12_000);
      const view = await session.snapshot();
      expect(
        view.items.filter((item) => item.kind === "tool_result"),
      ).toHaveLength(3);
      expect(view.items.at(-1)).toMatchObject({
        kind: "assistant",
        text: "The commands could not run.",
      });
      expect(requestCommand).toHaveBeenCalledTimes(3);
      expect(await readWorkbenchCommandsToResume(storageDir)).toEqual([]);
    } finally {
      await session.close();
      provider.mockRestore();
      await rm(storageDir, { recursive: true, force: true });
    }
  },
  18_000,
);

test("aborting a Workbench thread while request_command is parked invokes cancelCommand", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-req-cmd-abort-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const command = {
    executable: "pnpm",
    arguments: ["test"],
    workingDirectory: ".",
  };
  const commandId = crypto.randomUUID();

  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("request_command", command), {
      stopReason: "toolUse",
    }),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  const env = new NodeExecutionEnv({ cwd: storageDir });
  const requestCommand = vi.fn().mockResolvedValue({
    id: commandId,
    status: "waiting_for_approval",
  });
  const cancelCommand = vi.fn().mockResolvedValue(undefined);

  let session: Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
      cancelCommand,
    });
    const actor = { id: crypto.randomUUID(), requestId: crypto.randomUUID() };
    const submitted = await session.submit("Run tests", "follow-up", actor);

    await waitUntil(async () => {
      const view = await session!.snapshot();
      return view.activeTools.some(
        (tool) => tool.name === "request_command" && tool.status === "sleeping",
      );
    });

    const queuedActor = { ...actor, requestId: crypto.randomUUID() };
    const queued = await session.submit("Follow up", "follow-up", queuedActor);
    expect(
      await readInteractiveSubmissionReceipt(
        storageDir,
        actor.id,
        queuedActor.requestId,
      ),
    ).toEqual({
      ...queued,
      status: "queued",
    });
    await session.abort();
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
    for (const [requestId, submission] of [
      [actor.requestId, submitted],
      [queuedActor.requestId, queued],
    ] as const) {
      expect(
        await readInteractiveSubmissionReceipt(storageDir, actor.id, requestId),
      ).toEqual({
        ...submission,
        status: "unanswered",
        reason: "aborted",
      });
    }

    expect(cancelCommand).toHaveBeenCalledWith(commandId);
    expect((await session.snapshot()).busy).toBe(false);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("aborting a multiplayer Workbench thread attributes cancelCommand to the aborting user", async () => {
  const storageDir = await mkdtemp(
    join(tmpdir(), "concord-req-cmd-abort-actor-"),
  );
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const command = {
    executable: "pnpm",
    arguments: ["test"],
    workingDirectory: ".",
  };
  const commandId = crypto.randomUUID();
  const userA = crypto.randomUUID();
  const userB = crypto.randomUUID();

  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("request_command", command), {
      stopReason: "toolUse",
    }),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  const env = new NodeExecutionEnv({ cwd: storageDir });
  const requestCommand = vi.fn().mockResolvedValue({
    id: commandId,
    status: "waiting_for_approval",
  });
  const cancelCommand = vi.fn().mockResolvedValue(undefined);

  let session: Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
      cancelCommand,
    });
    await session.submit("Run tests", undefined, {
      id: userA,
      name: "User A",
      email: "a@example.com",
    });

    await waitUntil(async () => {
      const view = await session!.snapshot();
      return view.activeTools.some(
        (tool) => tool.name === "request_command" && tool.status === "sleeping",
      );
    });

    await session.abort(userB);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(cancelCommand).toHaveBeenCalledWith(commandId, userB);
    expect((await session.snapshot()).busy).toBe(false);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("concurrent reset or submit after abort(userB) does not wipe userB's cancelCommand attribution", async () => {
  const storageDir = await mkdtemp(
    join(tmpdir(), "concord-req-cmd-abort-race-"),
  );
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const command = {
    executable: "pnpm",
    arguments: ["test"],
    workingDirectory: ".",
  };
  const commandId = crypto.randomUUID();
  const userA = crypto.randomUUID();
  const userB = crypto.randomUUID();
  const userC = crypto.randomUUID();

  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("request_command", command), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Handled follow-up."),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  const env = new NodeExecutionEnv({ cwd: storageDir });
  const requestCommand = vi.fn().mockResolvedValue({
    id: commandId,
    status: "waiting_for_approval",
  });
  const cancelCommand = vi.fn().mockResolvedValue(undefined);

  let session: Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
      cancelCommand,
    });
    await session.submit("Run tests", undefined, {
      id: userA,
      name: "User A",
      email: "a@example.com",
    });

    await waitUntil(async () => {
      const view = await session!.snapshot();
      return view.activeTools.some(
        (tool) => tool.name === "request_command" && tool.status === "sleeping",
      );
    });

    const abortPromise = session.abort(userB);
    const resetPromise = session.reset().catch(() => {});
    const submitPromise = session
      .submit("Follow-up from C", "follow-up", {
        id: userC,
        name: "User C",
        email: "c@example.com",
      })
      .catch(() => {});
    await Promise.all([abortPromise, resetPromise, submitPromise]);
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(cancelCommand).toHaveBeenCalledWith(commandId, userB);
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test.each([false, true])(
  "reopening a parked request_command with openForAbort=%s",
  async (openForAbort) => {
    const storageDir = await mkdtemp(
      join(tmpdir(), "concord-req-cmd-reconcile-"),
    );
    const config = { storageDir, model: "fixture", provider: "fixture" };
    const command = {
      executable: "git",
      arguments: ["diff"],
      workingDirectory: ".",
    };
    const commandId = crypto.randomUUID();

    const makeModels = async (
      responses: ReturnType<typeof fauxAssistantMessage>[],
    ) => {
      const models = await pi.createConfiguredModelsWithStore(config);
      const faux = fauxProvider({
        provider: config.provider,
        models: [{ id: config.model }],
      });
      faux.setResponses(responses);
      models.models.setProvider(faux.provider);
      return models;
    };

    const models1 = await makeModels([
      fauxAssistantMessage(fauxToolCall("request_command", command), {
        stopReason: "toolUse",
      }),
    ]);
    const provider = vi
      .spyOn(pi, "createConfiguredModelsWithStore")
      .mockResolvedValueOnce(models1);

    const env = new NodeExecutionEnv({ cwd: storageDir });
    const requestCommand = vi.fn().mockResolvedValue({
      id: commandId,
      status: "waiting_for_approval",
    });

    let session:
      Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
    try {
      session = await openInteractivePiSession({
        ...config,
        env,
        requestCommand,
        lookupCommandResult: async () => null,
      });
      await session.submit("Show diff");

      await waitUntil(async () => {
        const view = await session!.snapshot();
        return view.activeTools.some(
          (tool) =>
            tool.name === "request_command" && tool.status === "sleeping",
        );
      });

      await session.close();
      session = undefined;

      const models2 = await makeModels([
        fauxAssistantMessage("The reviewer denied the command."),
      ]);
      provider.mockResolvedValueOnce(models2);

      const lookupCommandResult = vi.fn().mockResolvedValue({
        commandId,
        status: "review_denied",
        note: "Not needed right now",
      } satisfies WorkbenchCommandResult);

      session = await openInteractivePiSession({
        ...config,
        env,
        requestCommand,
        lookupCommandResult,
        openForAbort,
      });

      if (openForAbort) {
        await session.abort(crypto.randomUUID());
        expect(lookupCommandResult).not.toHaveBeenCalled();
        expect((await session.snapshot()).busy).toBe(false);
        return;
      }
      await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

      expect(lookupCommandResult).toHaveBeenCalledWith(commandId);
      expect(requestCommand).toHaveBeenCalledTimes(1);
      const view = await session.snapshot();
      expect(view.items).toContainEqual(
        expect.objectContaining({
          kind: "tool_result",
          text: expect.stringContaining("review_denied"),
        }),
      );
      expect(view.items).toContainEqual(
        expect.objectContaining({
          kind: "assistant",
          text: "The reviewer denied the command.",
        }),
      );
    } finally {
      await session?.close();
      provider.mockRestore();
      await rm(storageDir, { recursive: true, force: true });
    }
  },
);

test("request_command returns immediately without parking when policy_denied", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-req-cmd-policy-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const command = {
    executable: "rm",
    arguments: ["-rf", "/"],
    workingDirectory: ".",
  };
  const commandId = crypto.randomUUID();

  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model }],
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("request_command", command), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Command was denied by policy."),
  ]);
  models.models.setProvider(faux.provider);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  const env = new NodeExecutionEnv({ cwd: storageDir });
  const requestCommand = vi.fn().mockResolvedValue({
    id: commandId,
    status: "policy_denied",
    terminalResult: {
      commandId,
      status: "policy_denied",
      reason: "Executable is not permitted",
    },
  });

  let session: Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand,
    });
    await session.submit("Delete everything");
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    const view = await session.snapshot();
    expect(view.busy).toBe(false);
    expect(view.items).toContainEqual(
      expect.objectContaining({
        kind: "tool_result",
        text: expect.stringContaining("policy_denied"),
      }),
    );
    expect(view.items).toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        text: "Command was denied by policy.",
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("request_command reuses memoized idempotencyKey when interrupted before parking", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-req-cmd-memo-"));
  const config = { storageDir, model: "fixture", provider: "fixture" };
  const command = {
    executable: "git",
    arguments: ["status"],
    workingDirectory: ".",
  };
  const seenKeys: string[] = [];
  const commandId = crypto.randomUUID();

  const makeModels = async (
    responses: ReturnType<typeof fauxAssistantMessage>[],
  ) => {
    const models = await pi.createConfiguredModelsWithStore(config);
    const faux = fauxProvider({
      provider: config.provider,
      models: [{ id: config.model }],
    });
    faux.setResponses(responses);
    models.models.setProvider(faux.provider);
    return models;
  };

  const models1 = await makeModels([
    fauxAssistantMessage(fauxToolCall("request_command", command), {
      stopReason: "toolUse",
    }),
  ]);
  const provider = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValueOnce(models1);

  const env = new NodeExecutionEnv({ cwd: storageDir });
  let releaseFirstCall!: () => void;
  const firstCallStarted = new Promise<void>((resolve) => {
    releaseFirstCall = resolve;
  });
  let rejectFirstCall!: (error: Error) => void;
  const firstCallBlocker = new Promise<never>((_resolve, reject) => {
    rejectFirstCall = reject;
  });

  const requestCommand1 = vi
    .fn()
    .mockImplementation(
      async (
        _cmd,
        _taskId: string,
        _actorId?: string,
        idempotencyKey?: string,
      ) => {
        if (idempotencyKey) seenKeys.push(idempotencyKey);
        releaseFirstCall();
        return firstCallBlocker;
      },
    );

  let session: Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
  try {
    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand: requestCommand1,
    });
    await session.submit("Run status");
    await firstCallStarted;
    expect(await readWorkbenchCommandsToResume(storageDir)).toEqual([
      { taskId: expect.any(String), commandId: seenKeys[0] },
    ]);

    const closing = session.close();
    rejectFirstCall(new Error("simulated crash"));
    await closing;
    session = undefined;

    const models2 = await makeModels([
      fauxAssistantMessage("Recovered cleanly."),
    ]);
    provider.mockResolvedValueOnce(models2);

    let replayTaskId = "";
    const requestCommand2 = vi
      .fn()
      .mockImplementation(
        async (
          _cmd,
          taskId: string,
          _actorId?: string,
          idempotencyKey?: string,
        ) => {
          replayTaskId = taskId;
          if (idempotencyKey) seenKeys.push(idempotencyKey);
          return {
            id: commandId,
            status: "waiting_for_approval",
          };
        },
      );

    session = await openInteractivePiSession({
      ...config,
      env,
      requestCommand: requestCommand2,
    });

    await waitUntil(async () => {
      const view = await session!.snapshot();
      return view.activeTools.some(
        (tool) => tool.name === "request_command" && tool.status === "sleeping",
      );
    });

    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).toBe(seenKeys[1]);

    await session.signalCommandResult(replayTaskId, {
      commandId,
      status: "completed",
      exitCode: 0,
      stdout: "clean\n",
    });
    await session.conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect((await session.snapshot()).items).toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        text: "Recovered cleanly.",
      }),
    );
  } finally {
    await session?.close();
    provider.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});
