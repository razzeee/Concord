import { afterEach, describe, expect, test, vi } from "vitest";
import type {
  InteractiveSessionEnd,
  InteractiveSessionHandle,
  InteractiveSubscribeOptions,
  InteractiveThreadView,
} from "@concord/agents/interactive";

const openInteractivePiSessionMock = vi.fn();
const readInteractivePendingQuestionsMock = vi.fn().mockResolvedValue([]);

vi.mock("@concord/agents/interactive", () => ({
  openInteractivePiSession: (...args: unknown[]) =>
    openInteractivePiSessionMock(...args),
  readInteractivePendingQuestions: (...args: unknown[]) =>
    readInteractivePendingQuestionsMock(...args),
}));

import {
  abortAndCloseInteractiveSession,
  closeInteractiveSession,
  createInteractiveReportLogger,
  evictIdleInteractiveSessions,
  getActiveInteractiveSessionCount,
  getOrOpenInteractiveSession,
  getThreadViewers,
  readThreadLiveStatus,
  registerThreadViewer,
} from "./interactive-workbench.js";

const testLoader = async () =>
  ({
    storageDir: "/tmp/test-storage",
    worktreeDir: "/tmp/test-worktree",
    provider: "openai",
    model: "gpt-4o",
  }) as never;

function evictAfterIdle(idleMs = 120_000, maxIdleMs = 60_000) {
  return evictIdleInteractiveSessions({
    maxIdleMs,
    now: Date.now() + idleMs,
  });
}

function createFakeHandle(initialView?: Partial<InteractiveThreadView>) {
  let view: InteractiveThreadView = {
    busy: false,
    compacting: false,
    streamingText: "",
    activeTools: [],
    pendingQuestions: [],
    queuedInputs: 0,
    runFailure: null,
    compactionFailure: null,
    beforeEntryId: null,
    hasEarlier: false,
    items: [],
    ...initialView,
  };
  let endSubscriber: InteractiveSubscribeOptions["onEnd"];
  let resolveClosed!: (end: InteractiveSessionEnd) => void;
  const closed = new Promise<InteractiveSessionEnd>((resolve) => {
    resolveClosed = resolve;
  });
  const close = vi.fn(async () => {
    resolveClosed({ kind: "closed" });
  });
  const handle: InteractiveSessionHandle = {
    closed,
    conversation: {} as InteractiveSessionHandle["conversation"],
    respond: vi.fn(async () => "delivered" as const),
    signalCommandResult: vi.fn(async () => "delivered" as const),
    submit: vi.fn(async () => ({ submissionId: "1" })),
    getEntryImage: vi.fn(async () => null),
    findSubmission: vi.fn(async () => null),
    continue: vi.fn(async () => ({ submissionId: "2" })),
    compactAndContinue: vi.fn(async () => ({
      taskId: "3",
      done: Promise.resolve({ submissionId: "4" }),
    })),
    setModel: vi.fn(async () => {}),
    getModel: vi.fn(() => ({ provider: "openai", model: "gpt-4o" })),
    abort: vi.fn(async () => {}),
    compact: vi.fn(async () => ({ taskId: "5" })),
    entries: vi.fn(async () => ({
      items: [],
      beforeEntryId: null,
      hasEarlier: false,
    })),
    reset: vi.fn(async () => {}),
    snapshot: vi.fn(async () => view),
    subscribe: vi.fn(async (onUpdate, options) => {
      endSubscriber = options?.onEnd;
      onUpdate(view);
      return async () => {};
    }),
    close,
  };
  return {
    handle,
    close,
    setView(patch: Partial<InteractiveThreadView>) {
      view = { ...view, ...patch };
    },
    triggerEnd() {
      endSubscriber?.({ kind: "ended" });
    },
    triggerFailedClose(error: unknown) {
      resolveClosed({ kind: "failed", error });
    },
  };
}

describe("interactive session handle lifecycle and idle eviction", () => {
  const openedIds: string[] = [];

  afterEach(async () => {
    for (const id of openedIds.splice(0)) {
      await closeInteractiveSession(id);
    }
    openInteractivePiSessionMock.mockReset();
    readInteractivePendingQuestionsMock.mockResolvedValue([]);
  });

  test("workspace deletion retries a failed abort and closes even if the retry fails", async () => {
    const threadId = crypto.randomUUID();
    openedIds.push(threadId);
    const fake = createFakeHandle();
    vi.mocked(fake.handle.abort).mockRejectedValue(new Error("abort failed"));
    openInteractivePiSessionMock.mockResolvedValue(fake.handle);
    await getOrOpenInteractiveSession(threadId, testLoader);
    await expect(
      abortAndCloseInteractiveSession(threadId, crypto.randomUUID()),
    ).rejects.toThrow("abort failed");
    expect(fake.handle.abort).toHaveBeenCalledTimes(2);
    expect(fake.close).toHaveBeenCalledOnce();
    expect(getActiveInteractiveSessionCount()).toBe(0);
  });

  test("evicts idle handles only when inactive, unsubscribed, and free of parked questions or queued work", async () => {
    const threadId = crypto.randomUUID();
    openedIds.push(threadId);
    const fake = createFakeHandle();
    openInteractivePiSessionMock.mockResolvedValue(fake.handle);

    const managed = await getOrOpenInteractiveSession(threadId, testLoader);
    expect(getActiveInteractiveSessionCount()).toBe(1);

    expect(await evictAfterIdle(1_000, 60_000)).toEqual([]);
    expect(fake.close).not.toHaveBeenCalled();

    const unsubscribe = await managed.subscribe(() => {});
    expect(await evictAfterIdle()).toEqual([]);
    expect(fake.close).not.toHaveBeenCalled();
    await unsubscribe();

    fake.setView({ busy: true });
    expect(await evictAfterIdle()).toEqual([]);
    fake.setView({ busy: false });

    fake.setView({ compacting: true });
    expect(await evictAfterIdle()).toEqual([]);
    fake.setView({ compacting: false });

    fake.setView({
      pendingQuestions: [
        {
          taskId: "42",
          createdAt: new Date().toISOString(),
          questions: [
            {
              id: "q1",
              header: "Pick",
              question: "Which option?",
              options: [{ label: "A" }],
            },
          ],
        },
      ],
    });
    expect(await evictAfterIdle()).toEqual([]);
    fake.setView({ pendingQuestions: [] });

    fake.setView({ queuedInputs: 1 });
    expect(await evictAfterIdle()).toEqual([]);
    fake.setView({ queuedInputs: 0 });

    const status = await readThreadLiveStatus(threadId, "/tmp/test-storage");
    expect(status).toEqual({ busy: false, pendingQuestionCount: 0 });

    expect(await evictAfterIdle(120_000)).toEqual([]);
    expect(await evictAfterIdle(240_000)).toEqual([threadId]);
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(getActiveInteractiveSessionCount()).toBe(0);
  });

  test("releases subscriber count when a watch ends unexpectedly so the handle can still be evicted", async () => {
    const threadId = crypto.randomUUID();
    openedIds.push(threadId);
    const fake = createFakeHandle();
    openInteractivePiSessionMock.mockResolvedValue(fake.handle);

    const managed = await getOrOpenInteractiveSession(threadId, testLoader);
    const onEnd = vi.fn();
    await managed.subscribe(() => {}, { onEnd });

    fake.triggerEnd();
    expect(onEnd).toHaveBeenCalledWith({ kind: "ended" });

    expect(await evictAfterIdle(10_000, 1_000)).toEqual([threadId]);
    expect(fake.close).toHaveBeenCalledTimes(1);
  });

  test("waits for an in-flight close before reopening the same thread session", async () => {
    const threadId = crypto.randomUUID();
    openedIds.push(threadId);
    let resolveClose!: () => void;
    const first = createFakeHandle();
    first.close.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveClose = resolve;
        }),
    );
    const second = createFakeHandle();
    openInteractivePiSessionMock
      .mockResolvedValueOnce(first.handle)
      .mockResolvedValueOnce(second.handle);

    await getOrOpenInteractiveSession(threadId, testLoader);
    const closing = closeInteractiveSession(threadId);
    const reopening = getOrOpenInteractiveSession(threadId, testLoader);

    await Promise.resolve();
    expect(openInteractivePiSessionMock).toHaveBeenCalledTimes(1);

    resolveClose();
    await closing;
    await reopening;
    expect(openInteractivePiSessionMock).toHaveBeenCalledTimes(2);
  });

  test("immediately evicts a handle from activeHandles when harness.closed fails with zero subscribers so the next action reopens cleanly", async () => {
    const threadId = crypto.randomUUID();
    openedIds.push(threadId);
    const first = createFakeHandle();
    const second = createFakeHandle();
    openInteractivePiSessionMock
      .mockResolvedValueOnce(first.handle)
      .mockResolvedValueOnce(second.handle);

    await getOrOpenInteractiveSession(threadId, testLoader);
    expect(getActiveInteractiveSessionCount()).toBe(1);

    first.triggerFailedClose(new Error("storage write failed"));
    await first.handle.closed;
    await Promise.resolve();

    expect(getActiveInteractiveSessionCount()).toBe(0);

    const reopened = await getOrOpenInteractiveSession(threadId, testLoader);
    expect(openInteractivePiSessionMock).toHaveBeenCalledTimes(2);
    expect(getActiveInteractiveSessionCount()).toBe(1);
    expect(reopened.closed).toBe(second.handle.closed);
  });

  test("createInteractiveReportLogger logs storage failures, extension errors, and task faults with thread context", () => {
    const errorLog = vi.fn();
    const onReport = createInteractiveReportLogger(
      { error: errorLog },
      { workspaceId: "ws-1", threadId: "thread-1" },
    );

    const storageErr = new Error("ENOSPC");
    onReport({ kind: "storage_failed", error: storageErr });
    expect(errorLog).toHaveBeenLastCalledWith(
      {
        workspaceId: "ws-1",
        threadId: "thread-1",
        reportKind: "storage_failed",
        err: storageErr,
      },
      "Workbench Pi Durable runtime report",
    );

    const extErr = new Error("hook failed");
    onReport({
      kind: "extension_error",
      extension: "concord-context",
      error: extErr,
    });
    expect(errorLog).toHaveBeenLastCalledWith(
      {
        workspaceId: "ws-1",
        threadId: "thread-1",
        reportKind: "extension_error",
        extension: "concord-context",
        err: extErr,
      },
      "Workbench Pi Durable runtime report",
    );

    const taskErr = new Error("restart limit reached");
    onReport({
      kind: "task_faulted",
      reason: "restart_limit",
      task: {
        id: 7 as never,
        kind: "pi.tool",
        conversationId: 1 as never,
      },
      extension: "coding-tools",
      error: taskErr,
    });
    expect(errorLog).toHaveBeenLastCalledWith(
      {
        workspaceId: "ws-1",
        threadId: "thread-1",
        reportKind: "task_faulted",
        reason: "restart_limit",
        taskId: "7",
        taskKind: "pi.tool",
        conversationId: "1",
        extension: "coding-tools",
        err: taskErr,
      },
      "Workbench Pi Durable runtime report",
    );
  });

  test("forwards abort actorUserId through the managed session handle", async () => {
    const fake = createFakeHandle();
    openInteractivePiSessionMock.mockResolvedValueOnce(fake.handle);

    const managed = await getOrOpenInteractiveSession(
      "thread-abort-actor",
      testLoader,
    );
    await managed.abort("user-b");

    expect(fake.handle.abort).toHaveBeenCalledWith("user-b");
  });
});

describe("workbench thread viewer presence registry", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const stop of cleanups.splice(0)) {
      stop();
    }
  });

  test("broadcasts joins, deduplicates multiple tabs per user, and broadcasts on final leave", () => {
    const threadId = `presence-${crypto.randomUUID()}`;
    const otherThreadId = `presence-other-${crypto.randomUUID()}`;
    const aliceTab1 = vi.fn();
    const aliceTab2 = vi.fn();
    const bobTab1 = vi.fn();
    const charlieOtherThread = vi.fn();

    const stopAlice1 = registerThreadViewer({
      threadId,
      user: { id: "u-alice", name: "Alice Chen", email: "alice@example.test" },
      onPresence: aliceTab1,
    });
    cleanups.push(stopAlice1);

    expect(aliceTab1).toHaveBeenCalledTimes(1);
    expect(getThreadViewers(threadId).map((v) => v.id)).toEqual(["u-alice"]);

    const stopBob = registerThreadViewer({
      threadId,
      user: { id: "u-bob", name: "Bob Smith", email: "bob@example.test" },
      onPresence: bobTab1,
    });
    cleanups.push(stopBob);

    expect(aliceTab1).toHaveBeenCalledTimes(2);
    expect(bobTab1).toHaveBeenCalledTimes(1);
    expect(getThreadViewers(threadId).map((v) => v.id)).toEqual([
      "u-alice",
      "u-bob",
    ]);

    const stopCharlie = registerThreadViewer({
      threadId: otherThreadId,
      user: {
        id: "u-charlie",
        name: "Charlie Wu",
        email: "charlie@example.test",
      },
      onPresence: charlieOtherThread,
    });
    cleanups.push(stopCharlie);
    expect(aliceTab1).toHaveBeenCalledTimes(2);
    expect(getThreadViewers(otherThreadId).map((v) => v.id)).toEqual([
      "u-charlie",
    ]);

    const stopAlice2 = registerThreadViewer({
      threadId,
      user: { id: "u-alice", name: "Alice Chen", email: "alice@example.test" },
      onPresence: aliceTab2,
    });
    cleanups.push(stopAlice2);
    expect(aliceTab2).toHaveBeenCalledTimes(1);
    expect(bobTab1).toHaveBeenCalledTimes(1);
    expect(getThreadViewers(threadId).map((v) => v.id)).toEqual([
      "u-alice",
      "u-bob",
    ]);

    stopAlice1();
    stopAlice1();
    expect(bobTab1).toHaveBeenCalledTimes(1);
    expect(getThreadViewers(threadId).map((v) => v.id)).toEqual([
      "u-alice",
      "u-bob",
    ]);

    stopAlice2();
    expect(bobTab1).toHaveBeenCalledTimes(2);
    expect(bobTab1.mock.calls[1]![0].map((v: { id: string }) => v.id)).toEqual([
      "u-bob",
    ]);
    expect(getThreadViewers(threadId).map((v) => v.id)).toEqual(["u-bob"]);

    stopBob();
    expect(getThreadViewers(threadId)).toEqual([]);
  });

  test("isolates failing presence listeners so other viewers still receive updates", () => {
    const threadId = `presence-err-${crypto.randomUUID()}`;
    const healthy = vi.fn();
    const broken = vi.fn(() => {
      throw new Error("socket closed");
    });

    cleanups.push(
      registerThreadViewer({
        threadId,
        user: { id: "u-1", name: "Broken", email: "broken@example.test" },
        onPresence: broken,
      }),
    );
    cleanups.push(
      registerThreadViewer({
        threadId,
        user: { id: "u-2", name: "Healthy", email: "healthy@example.test" },
        onPresence: healthy,
      }),
    );

    expect(healthy).toHaveBeenCalledTimes(1);
    expect(healthy.mock.calls[0]![0].map((v: { id: string }) => v.id)).toEqual([
      "u-1",
      "u-2",
    ]);
  });
});
