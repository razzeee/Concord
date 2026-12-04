import { afterEach, describe, expect, test, vi } from "vitest";
import type {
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
  closeInteractiveSession,
  evictIdleInteractiveSessions,
  getActiveInteractiveSessionCount,
  getOrOpenInteractiveSession,
  readThreadLiveStatus,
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
    items: [],
    ...initialView,
  };
  let endSubscriber: InteractiveSubscribeOptions["onEnd"];
  const close = vi.fn(async () => {});
  const handle: InteractiveSessionHandle = {
    conversation: {} as InteractiveSessionHandle["conversation"],
    respond: vi.fn(async () => "delivered" as const),
    submit: vi.fn(async () => ({ submissionId: "1" })),
    getEntryImage: vi.fn(async () => null),
    continue: vi.fn(async () => ({ submissionId: "2" })),
    compactAndContinue: vi.fn(async () => ({
      taskId: "3",
      done: Promise.resolve({ submissionId: "4" }),
    })),
    setModel: vi.fn(async () => {}),
    getModel: vi.fn(() => ({ provider: "openai", model: "gpt-4o" })),
    abort: vi.fn(async () => {}),
    compact: vi.fn(async () => ({ taskId: "5" })),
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
});
