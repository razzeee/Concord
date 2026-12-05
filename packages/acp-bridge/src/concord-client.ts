import type { WorkbenchThreadEntriesPage } from "@concord/contracts";
import type { BridgeConfig } from "./config.js";

export interface WorkbenchActor {
  id: string;
  name: string;
  email?: string;
}

export interface WorkbenchThreadSummary {
  id: string;
  number: number;
  workspaceId: string;
  agentProfileId?: string;
  activeProvider?: string | null;
  activeModel?: string | null;
  modelOverride?: string | null;
  scheduleId?: string | null;
  scheduleName?: string | null;
  scheduleRunId?: string | null;
  parentThreadId?: string | null;
  title: string;
  branch?: string | null;
  baseBranch?: string | null;
  status: string;
  permissionMode?: string;
  busy?: boolean;
  pendingQuestionCount?: number;
  pendingApprovalCount?: number;
  createdBy?: WorkbenchActor;
  createdAt?: string;
  updatedAt: string;
}

export interface WorkbenchViewItem {
  id: string;
  kind:
    "user" | "assistant" | "thinking" | "tool_call" | "tool_result" | "system";
  text: string;
  author?: WorkbenchActor;
  images?: Array<{ index: number; mimeType: string }>;
  attachments?: Array<{ name: string }>;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  timestamp?: string;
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

export interface InteractiveThreadView {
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

export interface CreateWorkbenchThreadResponse {
  id: string;
  number: number;
  title: string;
  branch?: string | null;
  baseBranch?: string | null;
  status: string;
  permissionMode?: string;
  agentProfileId?: string;
}

export interface PatchWorkbenchThreadInput {
  title?: string;
  status?: "active" | "archived";
  permissionMode?: "supervised" | "full_access";
  agentProfileId?: string;
}

export interface PostWorkbenchMessageInput {
  content?: string;
  images?: Array<{ mimeType: string; data: string }>;
  mode?: "steer" | "follow-up";
  agentProfileId?: string;
  model?: string;
}

export interface PostWorkbenchMessageResponse {
  submissionId: string;
  mode: string;
  provider: string | null;
  model: string | null;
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
  onEvent: (event: SseEvent) => void,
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
    onEvent({ event, data });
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
          flushEvent();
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
      flushEvent();
    }
  } finally {
    try {
      await reader.cancel();
    } catch {}
  }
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

  async requestJson<T>(
    suffix: string,
    init: {
      method?: string;
      body?: unknown;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const headers = this.authHeaders({
      Accept: "application/json",
      ...(init.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    });
    const response = await fetch(this.workspacePath(suffix), {
      method: init.method ?? "GET",
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
    if (!response.ok) {
      throw await parseApiError(response);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  async listThreads(): Promise<WorkbenchThreadSummary[]> {
    return this.requestJson<WorkbenchThreadSummary[]>("/workbench/threads");
  }

  async listAgents(): Promise<WorkbenchAgentProfile[]> {
    return this.requestJson<WorkbenchAgentProfile[]>("/agents");
  }

  async createThread(
    input: CreateWorkbenchThreadInput = {},
  ): Promise<CreateWorkbenchThreadResponse> {
    return this.requestJson<CreateWorkbenchThreadResponse>(
      "/workbench/threads",
      {
        method: "POST",
        body: input,
      },
    );
  }

  async getThread(threadId: string): Promise<WorkbenchThreadDetailResponse> {
    return this.requestJson<WorkbenchThreadDetailResponse>(
      `/workbench/threads/${encodeURIComponent(threadId)}`,
    );
  }

  async getEarlierItems(threadId: string, before: string) {
    return this.requestJson<WorkbenchThreadEntriesPage>(
      `/workbench/threads/${encodeURIComponent(threadId)}/entries?before=${encodeURIComponent(before)}&limit=200`,
    );
  }

  async updateThread(
    threadId: string,
    input: PatchWorkbenchThreadInput,
  ): Promise<CreateWorkbenchThreadResponse> {
    return this.requestJson<CreateWorkbenchThreadResponse>(
      `/workbench/threads/${encodeURIComponent(threadId)}`,
      {
        method: "PATCH",
        body: input,
      },
    );
  }

  async postMessage(
    threadId: string,
    input: PostWorkbenchMessageInput,
  ): Promise<PostWorkbenchMessageResponse> {
    return this.requestJson<PostWorkbenchMessageResponse>(
      `/workbench/threads/${encodeURIComponent(threadId)}/messages`,
      {
        method: "POST",
        body: input,
      },
    );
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
      onUpdate: (view: InteractiveThreadView) => void;
      onThreadUpdated?: (payload: { threadId: string }) => void;
      onStreamError?: (payload: {
        message: string;
        recoverable: boolean;
      }) => void;
      onError?: (error: Error) => void;
    },
  ): Promise<ThreadStreamSubscription> {
    const controller = new AbortController();
    const response = await fetch(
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
    if (!response.body) {
      throw new ConcordApiError(
        502,
        "empty_stream",
        "Concord SSE stream returned an empty response body",
      );
    }

    const done = consumeSseStream(
      response.body,
      (sse) => {
        if (sse.event === "update") {
          try {
            const view = JSON.parse(sse.data) as InteractiveThreadView;
            handlers.onUpdate(view);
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
