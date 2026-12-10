import { setTimeout as delay } from "node:timers/promises";
import {
  patchWorkbenchThreadSchema,
  postWorkbenchMessageResponseSchema,
  workbenchSubmissionReceiptSchema,
  workbenchThreadCreatedSchema,
  workbenchThreadListSchema,
  workbenchThreadNextCursorHeader,
  workbenchThreadSchema,
  workbenchThreadSummarySchema,
  type WorkbenchThreadEntriesPage,
  type WorkbenchSnapshotCursor,
  type WorkbenchThread,
  type WorkbenchThreadCreated as CreateWorkbenchThreadResponse,
  type WorkbenchThreadSummary,
  type PatchWorkbenchThread as PatchWorkbenchThreadInput,
  type PostWorkbenchMessageInput,
  type PostWorkbenchMessageResponse,
} from "@concord/contracts";
import type { BridgeConfig } from "./config.js";

export type {
  CreateWorkbenchThreadResponse,
  PatchWorkbenchThreadInput,
  PostWorkbenchMessageInput,
  PostWorkbenchMessageResponse,
  WorkbenchThreadSummary,
};

export interface WorkbenchActor {
  id: string;
  name: string;
  email?: string;
}

export interface WorkbenchViewItem {
  id: string;
  kind:
    "user" | "assistant" | "thinking" | "tool_call" | "tool_result" | "system";
  text: string;
  author?: WorkbenchActor | undefined;
  images?: Array<{ index: number; mimeType: string }> | undefined;
  attachments?: Array<{ name: string }> | undefined;
  toolName?: string | undefined;
  toolCallId?: string | undefined;
  isError?: boolean | undefined;
  timestamp?: string | undefined;
}

export interface WorkbenchActiveTool {
  id: string;
  name: string;
  status: string;
  output?: string;
}

export interface WorkbenchPendingQuestionOption {
  label: string;
  description?: string;
  value?: string;
}

export interface WorkbenchPendingQuestionItem {
  id: string;
  header?: string;
  question: string;
  options?: WorkbenchPendingQuestionOption[];
  multiSelect?: boolean;
  allowCustomAnswer?: boolean;
}

export interface WorkbenchPendingQuestion {
  taskId: string;
  createdAt?: string;
  questions: WorkbenchPendingQuestionItem[];
}

export interface InteractiveThreadView extends WorkbenchSnapshotCursor {
  beforeEntryId?: string | null;
  pendingQuestions?: WorkbenchPendingQuestion[];
  busy: boolean;
  compacting?: boolean;
  streamingText: string;
  activeTools: WorkbenchActiveTool[];
  queuedInputs?: number;
  items: WorkbenchViewItem[];
  [key: string]: unknown;
}

export type WorkbenchQuestionResponse =
  | { kind: "dismissed" }
  | {
      kind: "answered";
      answers: Array<{
        id: string;
        values: string[];
        custom?: string;
      }>;
    };

export interface WorkbenchCommandReceipt {
  id: string;
  status: string;
  digest: string;
  requestedDestination?: string;
  requestedSecretName?: string;
  request: {
    analysisSessionId: string;
    command: {
      executable: string;
      arguments: string[];
      workingDirectory: string;
    };
  };
  decision?: {
    id: string;
    policy: {
      outcome: string;
      ruleId: string;
      reason: string;
    };
    expiresAt?: string | null;
  };
  review?: {
    id: string;
    reviewerUserId: string;
    outcome: "approved" | "denied";
    note: string | null;
    decidedAt: string;
  } | null;
}

export interface CommandReviewInput {
  expectedDigest?: string;
  expectedDestination?: string;
  expectedSecretName?: string;
  note?: string;
  alwaysAllow?: boolean;
}

export interface WorkbenchThreadDetailResponse {
  thread: WorkbenchThreadSummary;
  view: InteractiveThreadView;
  diff?: unknown;
  commands?: WorkbenchCommandReceipt[];
  canApproveCommands?: boolean;
}

export interface WorkbenchAgentProfile {
  id: string;
  workspaceId: string;
  scope: "workspace_bot" | "user_agent";
  ownerUserId: string | null;
  name: string;
  provider: string;
  model: string;
  baseUrl?: string | null;
  enabled: boolean;
}

export interface CreateWorkbenchThreadInput {
  title?: string;
  prompt?: string;
  agentProfileId?: string;
  model?: string;
}

export interface SseEvent {
  event: string;
  data: string;
}

export interface ThreadStreamSubscription {
  close: () => void;
  done: Promise<void>;
}

export class ConcordApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ConcordApiError";
    this.status = status;
    this.code = code;
  }
}

export function isTransientHttpError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === "TimeoutError") ||
    (error instanceof ConcordApiError &&
      (error.status === 408 || error.status === 429 || error.status >= 500))
  );
}

function withAdmissionAttemptTimeout(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function parseApiError(response: Response): Promise<ConcordApiError> {
  let code = "http_error";
  let message = `Concord API request failed with status ${response.status}`;
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; message?: unknown };
      message?: unknown;
    };
    if (body?.error && typeof body.error === "object") {
      if (typeof body.error.code === "string" && body.error.code.length > 0) {
        code = body.error.code;
      }
      if (
        typeof body.error.message === "string" &&
        body.error.message.length > 0
      ) {
        message = body.error.message;
      }
    } else if (typeof body?.message === "string" && body.message.length > 0) {
      message = body.message;
    }
  } catch {}
  return new ConcordApiError(response.status, code, message);
}

export async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: SseEvent) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let dataLines: string[] = [];

  const flushEvent = () => {
    if (dataLines.length === 0) {
      currentEvent = "message";
      return;
    }
    const data = dataLines.join("\n");
    const event = currentEvent;
    currentEvent = "message";
    dataLines = [];
    return onEvent({ event, data });
  };

  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);

        if (line === "") {
          await flushEvent();
        } else if (line.startsWith("event:")) {
          currentEvent = line.slice("event:".length).trim() || "message";
        } else if (line.startsWith("data:")) {
          const raw = line.slice("data:".length);
          dataLines.push(raw.startsWith(" ") ? raw.slice(1) : raw);
        }

        newlineIndex = buffer.indexOf("\n");
      }
    }
    if (dataLines.length > 0) {
      await flushEvent();
    }
  } finally {
    try {
      await reader.cancel();
    } catch {}
  }
}

interface ConcordRequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal | undefined;
}

export class ConcordClient {
  readonly config: BridgeConfig;

  constructor(config: BridgeConfig) {
    this.config = config;
  }

  private workspacePath(suffix: string): string {
    return `${this.config.url}/api/workspaces/${encodeURIComponent(this.config.workspaceId)}${suffix}`;
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.config.token}`,
      ...extra,
    };
  }

  private async request(
    suffix: string,
    init: ConcordRequestOptions = {},
  ): Promise<Response> {
    const headers = this.authHeaders({
      Accept: "application/json",
      ...(init.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    });
    const response = await fetch(this.workspacePath(suffix), {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: init.signal ?? null,
    });
    if (!response.ok) {
      throw await parseApiError(response);
    }
    return response;
  }

  async requestJson<T>(
    suffix: string,
    init: ConcordRequestOptions = {},
  ): Promise<T> {
    const response = await this.request(suffix, init);
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  async listThreads(): Promise<WorkbenchThreadSummary[]> {
    return (await this.listThreadPage()).threads;
  }

  async listThreadPage(cursor?: string) {
    const query =
      cursor === undefined ? "" : `?${new URLSearchParams({ cursor })}`;
    const response = await this.request(`/workbench/threads${query}`);
    return {
      threads: workbenchThreadListSchema.parse(await response.json()),
      nextCursor: response.headers.get(workbenchThreadNextCursorHeader),
    };
  }

  async listAgents(): Promise<WorkbenchAgentProfile[]> {
    return this.requestJson<WorkbenchAgentProfile[]>("/agents");
  }

  async createThread(
    input: CreateWorkbenchThreadInput = {},
  ): Promise<CreateWorkbenchThreadResponse> {
    return workbenchThreadCreatedSchema.parse(
      await this.requestJson<unknown>("/workbench/threads", {
        method: "POST",
        body: input,
      }),
    );
  }

  async getThread(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<WorkbenchThreadDetailResponse> {
    const detail = await this.requestJson<
      Omit<WorkbenchThreadDetailResponse, "thread"> & { thread: unknown }
    >(`/workbench/threads/${encodeURIComponent(threadId)}`, { signal });
    return {
      ...detail,
      thread: workbenchThreadSummarySchema.parse(detail.thread),
    };
  }

  async getEarlierItems(
    threadId: string,
    before: string,
    signal?: AbortSignal,
  ) {
    const path = `/workbench/threads/${encodeURIComponent(threadId)}/entries?before=${encodeURIComponent(before)}&limit=200`;
    return signal
      ? this.readWithRetry<WorkbenchThreadEntriesPage>(path, signal)
      : this.requestJson<WorkbenchThreadEntriesPage>(path);
  }

  async updateThread(
    threadId: string,
    input: PatchWorkbenchThreadInput,
  ): Promise<WorkbenchThread> {
    return workbenchThreadSchema.parse(
      await this.requestJson<unknown>(
        `/workbench/threads/${encodeURIComponent(threadId)}`,
        {
          method: "PATCH",
          body: patchWorkbenchThreadSchema.parse(input),
        },
      ),
    );
  }

  async postMessage(
    threadId: string,
    input: PostWorkbenchMessageInput,
    signal?: AbortSignal,
    stopRetrying?: AbortSignal,
  ): Promise<PostWorkbenchMessageResponse> {
    const body = {
      ...input,
      requestId: input.requestId ?? crypto.randomUUID(),
    };
    const post = async () =>
      postWorkbenchMessageResponseSchema.parse(
        await this.requestJson<unknown>(
          `/workbench/threads/${encodeURIComponent(threadId)}/messages`,
          {
            method: "POST",
            body,
            signal: stopRetrying ? withAdmissionAttemptTimeout(signal) : signal,
          },
        ),
      );
    try {
      return await post();
    } catch (error) {
      if (
        !signal?.aborted &&
        !stopRetrying?.aborted &&
        isTransientHttpError(error)
      ) {
        return post();
      }
      throw error;
    }
  }

  async admitMessage(
    threadId: string,
    input: PostWorkbenchMessageInput,
    signal: AbortSignal,
    stopRetrying: AbortSignal,
  ): Promise<{ submissionId: string; requestId: string } | null> {
    const requestId = input.requestId ?? crypto.randomUUID();
    const generatedRequestIdForThisPayload = input.requestId === undefined;
    const body = { ...input, requestId };
    let retryDelayMs = 1000;
    const retrySignal = AbortSignal.any([signal, stopRetrying]);
    while (!stopRetrying.aborted) {
      try {
        const { submissionId } = await this.postMessage(
          threadId,
          body,
          signal,
          stopRetrying,
        );
        return { submissionId, requestId };
      } catch (error) {
        if (signal.aborted || !isTransientHttpError(error)) throw error;
      }

      if (generatedRequestIdForThisPayload) {
        try {
          const { submissionId } = await this.getMessageReceipt(
            threadId,
            requestId,
            signal,
            stopRetrying,
          );
          return { submissionId, requestId };
        } catch (error) {
          signal.throwIfAborted();
          if (
            stopRetrying.aborted &&
            (isTransientHttpError(error) ||
              (error instanceof Error && error.name === "AbortError"))
          )
            return null;
          if (
            !(error instanceof ConcordApiError) ||
            error.status !== 404 ||
            error.code !== "message_not_found"
          )
            throw error;
        }
      }
      await delay(retryDelayMs, undefined, { signal: retrySignal }).catch(
        (error) => {
          if (!stopRetrying.aborted || signal.aborted) throw error;
        },
      );
      retryDelayMs = Math.min(30_000, retryDelayMs * 2);
    }
    return null;
  }

  async getMessageReceipt(
    threadId: string,
    requestId: string,
    signal: AbortSignal,
    stopRetrying?: AbortSignal,
  ) {
    const path = `/workbench/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(requestId)}`;
    return workbenchSubmissionReceiptSchema.parse(
      await this.readWithRetry(path, signal, stopRetrying),
    );
  }

  private async readWithRetry<T>(
    path: string,
    signal: AbortSignal,
    stopRetrying?: AbortSignal,
  ): Promise<T> {
    let retryDelayMs = 1000;
    const retrySignal = stopRetrying
      ? AbortSignal.any([signal, stopRetrying])
      : signal;
    for (;;) {
      try {
        return await this.requestJson<T>(path, {
          signal: stopRetrying ? withAdmissionAttemptTimeout(signal) : signal,
        });
      } catch (error) {
        if (retrySignal.aborted || !isTransientHttpError(error)) throw error;
        await delay(retryDelayMs, undefined, { signal: retrySignal });
        retryDelayMs = Math.min(30_000, retryDelayMs * 2);
      }
    }
  }

  async abortThread(threadId: string): Promise<{ aborted: boolean }> {
    return this.requestJson<{ aborted: boolean }>(
      `/workbench/threads/${encodeURIComponent(threadId)}/abort`,
      {
        method: "POST",
      },
    );
  }

  async respondToQuestion(
    threadId: string,
    taskId: string,
    response: WorkbenchQuestionResponse,
  ): Promise<{ responded: boolean }> {
    return this.requestJson<{ responded: boolean }>(
      `/workbench/threads/${encodeURIComponent(threadId)}/questions/${encodeURIComponent(taskId)}/respond`,
      {
        method: "POST",
        body: response,
      },
    );
  }

  async approveCommand(
    analysisSessionId: string,
    commandId: string,
    input: CommandReviewInput = {},
  ): Promise<{ review: unknown }> {
    return this.requestJson<{ review: unknown }>(
      `/analysis-sessions/${encodeURIComponent(analysisSessionId)}/commands/${encodeURIComponent(commandId)}/approve`,
      {
        method: "POST",
        body: input,
      },
    );
  }

  async denyCommand(
    analysisSessionId: string,
    commandId: string,
    input: CommandReviewInput = {},
  ): Promise<{ review: unknown }> {
    return this.requestJson<{ review: unknown }>(
      `/analysis-sessions/${encodeURIComponent(analysisSessionId)}/commands/${encodeURIComponent(commandId)}/deny`,
      {
        method: "POST",
        body: input,
      },
    );
  }

  async subscribeThreadStream(
    threadId: string,
    handlers: {
      onUpdate: (
        view: InteractiveThreadView,
        signal: AbortSignal,
      ) => void | Promise<void>;
      onThreadUpdated?: (payload: { threadId: string }) => void;
      onStreamError?: (payload: {
        message: string;
        recoverable: boolean;
      }) => void;
      onError?: (error: Error) => void;
    },
    setupSignal?: AbortSignal,
  ): Promise<ThreadStreamSubscription> {
    const controller = new AbortController();
    setupSignal?.throwIfAborted();
    const abortSetup = () => controller.abort(setupSignal?.reason);
    setupSignal?.addEventListener("abort", abortSetup, { once: true });
    let response: Response;
    try {
      response = await fetch(
        this.workspacePath(
          `/workbench/threads/${encodeURIComponent(threadId)}/stream`,
        ),
        {
          method: "GET",
          headers: this.authHeaders({ Accept: "text/event-stream" }),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        throw await parseApiError(response);
      }
    } finally {
      setupSignal?.removeEventListener("abort", abortSetup);
    }
    if (!response.body) {
      throw new ConcordApiError(
        502,
        "empty_stream",
        "Concord SSE stream returned an empty response body",
      );
    }

    const done = consumeSseStream(
      response.body,
      async (sse) => {
        if (sse.event === "update") {
          try {
            const view = JSON.parse(sse.data) as InteractiveThreadView;
            await handlers.onUpdate(view, controller.signal);
          } catch (error) {
            handlers.onError?.(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        } else if (sse.event === "thread_updated") {
          try {
            const payload = JSON.parse(sse.data) as { threadId: string };
            handlers.onThreadUpdated?.(payload);
          } catch {
            handlers.onThreadUpdated?.({ threadId });
          }
        } else if (sse.event === "stream_error") {
          try {
            const payload = JSON.parse(sse.data) as {
              message: string;
              recoverable: boolean;
            };
            handlers.onStreamError?.(payload);
          } catch {
            handlers.onStreamError?.({
              message: sse.data || "Live update stream error",
              recoverable: false,
            });
          }
        }
      },
      controller.signal,
    ).catch((error) => {
      if (controller.signal.aborted) return;
      handlers.onError?.(
        error instanceof Error ? error : new Error(String(error)),
      );
    });

    return {
      close: () => {
        controller.abort();
      },
      done,
    };
  }
}
