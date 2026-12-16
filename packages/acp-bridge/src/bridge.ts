import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  type ClientCapabilities,
  type InitializeResponse,
  type SessionConfigOption,
  type SessionConfigSelectOption,
} from "@agentclientprotocol/sdk";
import {
  workbenchImageMimeTypeSchema,
  workbenchMessageRequestIdSchema,
  workbenchReportReadSchema,
  workbenchReportPageSchema,
  type WorkbenchImageInput,
} from "@concord/contracts";
import {
  ConcordApiError,
  ConcordClient,
  isTransientHttpError,
  type InteractiveThreadView,
  type ThreadStreamSubscription,
  type WorkbenchAgentProfile,
  type WorkbenchCommandReceipt,
  type WorkbenchPendingQuestion,
  type WorkbenchQuestionResponse,
  type WorkbenchThreadSummary,
} from "./concord-client.js";
import { BRIDGE_NAME, BRIDGE_VERSION, type BridgeConfig } from "./config.js";
import {
  buildCommandPermissionParams,
  buildCommandReviewBody,
  buildElicitationParams,
  buildSingleChoicePermissionParams,
  formatCommandFallbackNotice,
  formatQuestionFallbackNotice,
  isSingleChoiceQuestion,
  parseElicitationResult,
  parsePermissionOutcome,
  parseSingleChoicePermissionResult,
} from "./interactions.js";
import {
  JSON_RPC_ERRORS,
  JsonRpcError,
  JsonRpcTransport,
  type NotificationHandler,
  type RequestHandler,
} from "./jsonrpc.js";
import type { PathSanitizeContext } from "./paths.js";
import { SessionViewTranslator } from "./translator.js";

const ALREADY_RESOLVED_COMMAND_CODES = new Set([
  "command_already_reviewed",
  "command_cancelled",
  "command_stale",
  "command_state_changed",
  "command_review_expired",
]);

export interface AcpClientCapabilities extends Omit<
  ClientCapabilities,
  "elicitation"
> {
  elicitation?: {
    form?: boolean | Record<string, unknown>;
    url?: boolean | Record<string, unknown>;
  };
  [key: string]: unknown;
}

export interface AcpBridgeOptions {
  config: BridgeConfig;
  input: Readable;
  output: Writable;
  stderr?: Writable;
  client?: ConcordClient;
}

export function mapConcordErrorToJsonRpc(error: unknown): JsonRpcError {
  if (error instanceof JsonRpcError) return error;
  if (error instanceof ConcordApiError) {
    if (error.status === 401 || error.status === 403) {
      return new JsonRpcError(JSON_RPC_ERRORS.AUTH_REQUIRED, error.message, {
        status: error.status,
        code: error.code,
      });
    }
    if (error.status === 400) {
      return new JsonRpcError(JSON_RPC_ERRORS.INVALID_PARAMS, error.message, {
        status: error.status,
        code: error.code,
      });
    }
    if (error.status === 404) {
      return new JsonRpcError(
        JSON_RPC_ERRORS.RESOURCE_NOT_FOUND,
        error.message,
        {
          status: error.status,
          code: error.code,
        },
      );
    }
    return new JsonRpcError(JSON_RPC_ERRORS.INTERNAL_ERROR, error.message, {
      status: error.status,
      code: error.code,
    });
  }
  return new JsonRpcError(
    JSON_RPC_ERRORS.INTERNAL_ERROR,
    error instanceof Error ? error.message : String(error),
  );
}

export type AcpConfigOptionValue = SessionConfigSelectOption;

export type AcpConfigOption = Extract<
  SessionConfigOption,
  { type: "select" }
> & {
  options: AcpConfigOptionValue[];
};

export const MODEL_CONFIG_OPTION_ID = "model";

export function buildModelConfigOptions(
  profiles: WorkbenchAgentProfile[],
  currentProfileId?: string | null,
): AcpConfigOption[] {
  const enabled = profiles.filter((p) => p.enabled);
  if (enabled.length === 0) return [];
  const resolvedCurrent =
    (currentProfileId && enabled.some((p) => p.id === currentProfileId)
      ? currentProfileId
      : enabled[0]!.id) ?? "";
  return [
    {
      id: MODEL_CONFIG_OPTION_ID,
      name: "Model",
      description: "Authorized Concord agent profile and model",
      category: "model",
      type: "select",
      currentValue: resolvedCurrent,
      options: enabled.map((profile) => ({
        value: profile.id,
        name: `${profile.name} (${profile.model})`,
        description: `${profile.provider} · ${profile.scope === "user_agent" ? "Personal agent" : "Workspace bot"}`,
      })),
    },
  ];
}

export type PendingPrompt = AbortController;

export interface InFlightClientRequest {
  requestId: string;
}

export interface ActiveSession {
  threadId: string;
  webUrl: string;
  threadRef: PathSanitizeContext;
  translator: SessionViewTranslator;
  subscription: ThreadStreamSubscription | null;
  lifetime: AbortController;
  lastView: InteractiveThreadView | null;
  pendingPrompts: PendingPrompt[];
  inFlightQuestions: Map<string, InFlightClientRequest>;
  notifiedQuestionTaskIds: Set<string>;
  inFlightCommands: Map<string, InFlightClientRequest>;
  notifiedCommandIds: Set<string>;
  canApproveCommands: boolean | null;
  refreshCommandsInFlight: Promise<void> | null;
  refreshCommandsQueued: boolean;
}

function requireSessionId(
  params: unknown,
  method: string,
): { record: Record<string, unknown>; sessionId: string } {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new JsonRpcError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `${method} requires an object with sessionId`,
    );
  }
  const record = params as Record<string, unknown>;
  const sessionId =
    typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  if (!sessionId) {
    throw new JsonRpcError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `${method} requires a non-empty sessionId`,
    );
  }
  return { record, sessionId };
}

function parsePromptBlocks(rawPrompt: unknown): {
  content: string;
  images: WorkbenchImageInput[];
} {
  if (!Array.isArray(rawPrompt)) {
    throw new JsonRpcError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      "session/prompt requires a prompt content block array",
    );
  }
  const textParts: string[] = [];
  const images: WorkbenchImageInput[] = [];

  for (const block of rawPrompt) {
    if (typeof block !== "object" || block === null || Array.isArray(block)) {
      continue;
    }
    const rec = block as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string") {
      textParts.push(rec.text);
    } else if (
      rec.type === "resource" &&
      typeof rec.resource === "object" &&
      rec.resource !== null
    ) {
      const resource = rec.resource as Record<string, unknown>;
      if (typeof resource.text === "string" && resource.text.trim()) {
        textParts.push(resource.text);
      } else if (typeof resource.uri === "string" && resource.uri.trim()) {
        textParts.push(resource.uri);
      }
    } else if (rec.type === "resource_link") {
      if (typeof rec.uri === "string" && rec.uri.trim()) {
        textParts.push(rec.uri);
      } else if (typeof rec.name === "string" && rec.name.trim()) {
        textParts.push(rec.name);
      }
    } else if (
      rec.type === "image" &&
      typeof rec.data === "string" &&
      rec.data.length > 0 &&
      typeof rec.mimeType === "string" &&
      rec.mimeType.length > 0
    ) {
      const mimeType = workbenchImageMimeTypeSchema.safeParse(rec.mimeType);
      if (!mimeType.success)
        throw new JsonRpcError(
          JSON_RPC_ERRORS.INVALID_PARAMS,
          "Unsupported prompt image MIME type",
        );
      images.push({ mimeType: mimeType.data, data: rec.data });
    }
  }

  const content = textParts.join("\n").trim();
  if (!content && images.length === 0) {
    throw new JsonRpcError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      "session/prompt requires non-empty prompt content",
    );
  }
  return { content, images };
}

export class AcpBridge {
  readonly config: BridgeConfig;
  readonly client: ConcordClient;
  readonly transport: JsonRpcTransport;
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly notificationHandlers = new Map<
    string,
    NotificationHandler
  >();
  private readonly sessions = new Map<string, ActiveSession>();
  private readonly admissions = new Map<
    string,
    { tail: Promise<unknown>; retries: AbortController }
  >();
  private clientCapabilities: AcpClientCapabilities = {};
  private closed = false;

  constructor(options: AcpBridgeOptions) {
    this.config = options.config;
    this.client = options.client ?? new ConcordClient(options.config);
    this.transport = new JsonRpcTransport({
      input: options.input,
      output: options.output,
      stderr: options.stderr,
      onRequest: (method, params, id) =>
        this.dispatchRequest(method, params, id),
      onNotification: (method, params) =>
        this.dispatchNotification(method, params),
      onClose: () => {
        void this.close();
      },
    });

    this.registerRequestHandler(AGENT_METHODS.initialize, (params) =>
      this.handleInitialize(params),
    );
    this.registerRequestHandler(AGENT_METHODS.session_list, (params) =>
      this.handleSessionList(params),
    );
    this.registerRequestHandler(AGENT_METHODS.session_new, () =>
      this.handleSessionNew(),
    );
    this.registerRequestHandler(AGENT_METHODS.session_load, (params) =>
      this.handleSessionLoad(params),
    );
    this.registerRequestHandler("_concord/read_report", async (params) => {
      const request = workbenchReportReadSchema.safeParse(params);
      if (!request.success)
        throw new JsonRpcError(
          JSON_RPC_ERRORS.INVALID_PARAMS,
          "Invalid report request",
        );
      const { sessionId, attachmentId, textOffset } = request.data;
      return workbenchReportPageSchema.parse(
        await this.client.requestJson(
          `/workbench/threads/${sessionId}/reports/${attachmentId}/text?textOffset=${textOffset}`,
        ),
      );
    });
    this.registerRequestHandler(AGENT_METHODS.session_prompt, (params) =>
      this.handleSessionPrompt(params),
    );
    this.registerRequestHandler(AGENT_METHODS.session_cancel, (params) =>
      this.handleSessionCancel(params),
    );
    this.registerNotificationHandler(
      AGENT_METHODS.session_cancel,
      async (params) => {
        await this.handleSessionCancel(params);
      },
    );
    this.registerRequestHandler(
      AGENT_METHODS.session_set_config_option,
      (params) => this.handleSessionSetConfigOption(params),
    );
  }

  getClientCapabilities(): AcpClientCapabilities {
    return this.clientCapabilities;
  }

  getSession(sessionId: string): ActiveSession | undefined {
    return this.sessions.get(sessionId);
  }

  registerRequestHandler(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  registerNotificationHandler(
    method: string,
    handler: NotificationHandler,
  ): void {
    this.notificationHandlers.set(method, handler);
  }

  emitSessionUpdate(sessionId: string, update: Record<string, unknown>): void {
    this.transport.sendNotification(CLIENT_METHODS.session_update, {
      sessionId,
      update,
    });
  }

  async attachSessionStream(
    thread: Pick<WorkbenchThreadSummary, "id" | "url">,
    initialView?: InteractiveThreadView,
    initialCommands?: WorkbenchCommandReceipt[],
    canApproveCommands?: boolean,
    previousTranslator?: SessionViewTranslator,
    setupSignal?: AbortSignal,
  ): Promise<ActiveSession> {
    const threadId = thread.id;
    const existing = this.sessions.get(threadId);
    const resumingSession =
      existing !== undefined && previousTranslator === existing.translator;
    if (existing) {
      existing.lifetime.abort();
      this.cancelSessionInFlightRequests(existing);
      if (existing.subscription) {
        existing.subscription.close();
      }
    }

    const threadRef: PathSanitizeContext = {
      workspaceId: this.config.workspaceId,
      threadId,
    };
    const translator =
      previousTranslator ?? new SessionViewTranslator(threadRef);

    const session: ActiveSession = {
      threadId,
      webUrl: this.threadWebUrl(thread.url),
      threadRef,
      translator,
      subscription: null,
      lifetime: new AbortController(),
      lastView: initialView ?? null,
      pendingPrompts: existing?.pendingPrompts ?? [],
      inFlightQuestions: new Map(),
      notifiedQuestionTaskIds: new Set(),
      inFlightCommands: new Map(),
      notifiedCommandIds: new Set(),
      canApproveCommands:
        canApproveCommands !== undefined
          ? canApproveCommands
          : (existing?.canApproveCommands ?? null),
      refreshCommandsInFlight: null,
      refreshCommandsQueued: false,
    };
    this.sessions.set(threadId, session);

    const isCurrent = () =>
      !this.closed && this.sessions.get(threadId) === session;
    let recoverable = true;
    const initialRetryDelayMs = 1000;
    let retryDelayMs = initialRetryDelayMs;
    const subscribe = (connectSignal: AbortSignal) =>
      this.client.subscribeThreadStream(
        threadId,
        {
          onUpdate: async (view, signal) => {
            if (!isCurrent()) return;
            const history = await this.loadHistory(
              threadId,
              view,
              translator.lastDeliveredEntryId,
              signal,
            );
            if (signal.aborted || !isCurrent()) return;
            session.lastView = view;
            retryDelayMs = initialRetryDelayMs;
            const updates = translator.translateSnapshot(history);
            for (const update of updates) {
              this.emitSessionUpdate(threadId, update);
            }
            this.reconcilePendingQuestions(session, view);
          },
          onThreadUpdated: () => {
            if (!isCurrent()) return;
            this.scheduleCommandRefresh(session);
          },
          onStreamError: (payload) => {
            recoverable = payload.recoverable;
            this.transport.log(
              `SSE stream error for thread ${threadId}: ${payload.message} (recoverable=${payload.recoverable})`,
            );
          },
          onError: (error) => {
            if (!isCurrent()) return;
            this.transport.log(
              `SSE connection error for thread ${threadId}: ${error.message}`,
            );
          },
        },
        connectSignal,
      );

    const { signal } = session.lifetime;
    const connect = async (connectSignal: AbortSignal) => {
      const subscription = await subscribe(connectSignal);
      if (!isCurrent()) {
        subscription.close();
        return;
      }
      session.subscription = subscription;
      void subscription.done.then(() => {
        if (!isCurrent()) return;
        session.subscription = null;
        return reconnect();
      });
    };
    const reconnect = async () => {
      while (recoverable && isCurrent()) {
        await delay(retryDelayMs, undefined, { signal }).catch(() => {});
        if (!isCurrent()) return;
        retryDelayMs = Math.min(30_000, retryDelayMs * 2);
        try {
          await connect(signal);
          if (isCurrent()) this.scheduleCommandRefresh(session);
          return;
        } catch (error) {
          if (!isCurrent()) return;
          this.transport.log(
            `Failed to reconnect thread ${threadId}: ${error}`,
          );
          if (!isTransientHttpError(error)) return;
        }
      }
    };
    const attachSignal = setupSignal
      ? AbortSignal.any([signal, setupSignal])
      : signal;
    try {
      if (initialView) {
        const history = await this.loadHistory(
          threadId,
          initialView,
          translator.lastDeliveredEntryId,
          attachSignal,
        );
        if (!isCurrent()) return session;
        for (const update of translator.translateSnapshot(history))
          this.emitSessionUpdate(threadId, update);
        if (initialView.pendingQuestions?.length) {
          queueMicrotask(() => {
            if (isCurrent())
              this.reconcilePendingQuestions(session, initialView);
          });
        }
      }
      if (initialCommands?.length) {
        queueMicrotask(() => {
          if (isCurrent())
            this.reconcilePendingCommands(session, initialCommands);
        });
      }
      await connect(attachSignal);
    } catch (error) {
      if (
        resumingSession &&
        isCurrent() &&
        (setupSignal?.aborted || isTransientHttpError(error))
      ) {
        void reconnect();
      }
      throw error;
    }
    return session;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const { retries } of this.admissions.values()) retries.abort();
    for (const session of this.sessions.values()) {
      session.lifetime.abort();
      for (const prompt of session.pendingPrompts.splice(0)) {
        prompt.abort(
          new JsonRpcError(
            JSON_RPC_ERRORS.INTERNAL_ERROR,
            "ACP bridge closed before prompt completed",
          ),
        );
      }
      session.inFlightQuestions.clear();
      session.inFlightCommands.clear();
      session.subscription?.close();
      session.subscription = null;
    }
    this.sessions.clear();
    this.transport.close();
  }

  private async dispatchRequest(
    method: string,
    params: unknown,
    id: string | number,
  ): Promise<unknown> {
    const handler = this.requestHandlers.get(method);
    if (!handler) {
      throw new JsonRpcError(
        JSON_RPC_ERRORS.METHOD_NOT_FOUND,
        `Method not found: ${method}`,
      );
    }
    try {
      return await handler(params, id);
    } catch (error) {
      throw mapConcordErrorToJsonRpc(error);
    }
  }

  private async dispatchNotification(
    method: string,
    params: unknown,
  ): Promise<void> {
    const handler = this.notificationHandlers.get(method);
    if (handler) {
      await handler(params);
    }
  }

  private handleInitialize(params: unknown): InitializeResponse {
    if (
      typeof params === "object" &&
      params !== null &&
      !Array.isArray(params)
    ) {
      const record = params as Record<string, unknown>;
      if (
        typeof record.clientCapabilities === "object" &&
        record.clientCapabilities !== null &&
        !Array.isArray(record.clientCapabilities)
      ) {
        this.clientCapabilities =
          record.clientCapabilities as AcpClientCapabilities;
      }
    }

    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        _meta: { concord: { readReport: "_concord/read_report" } },
        sessionCapabilities: {
          list: {},
        },
      },
      agentInfo: {
        name: BRIDGE_NAME,
        title: "Concord Workbench",
        version: BRIDGE_VERSION,
      },
      authMethods: [],
    };
  }

  private threadWebUrl(path: string): string {
    return `${this.config.url}${path}`;
  }

  private emitNotice(sessionId: string, text: string): void {
    this.emitSessionUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
      _meta: {
        concord: {
          notice: true,
        },
      },
    });
  }

  private supportsElicitationForm(): boolean {
    return Boolean(this.clientCapabilities.elicitation?.form);
  }

  private cancelSessionInFlightRequests(session: ActiveSession): void {
    for (const [taskId, entry] of session.inFlightQuestions) {
      session.inFlightQuestions.delete(taskId);
      this.transport.cancelOutgoingRequest(entry.requestId);
    }
    for (const [commandId, entry] of session.inFlightCommands) {
      session.inFlightCommands.delete(commandId);
      this.transport.cancelOutgoingRequest(entry.requestId);
    }
  }

  private reconcilePendingQuestions(
    session: ActiveSession,
    view: InteractiveThreadView,
  ): void {
    const pendingList = Array.isArray(view.pendingQuestions)
      ? view.pendingQuestions
      : [];
    const activeTaskIds = new Set(pendingList.map((q) => q.taskId));

    for (const [taskId, entry] of session.inFlightQuestions) {
      if (!activeTaskIds.has(taskId)) {
        session.inFlightQuestions.delete(taskId);
        this.transport.cancelOutgoingRequest(entry.requestId);
      }
    }
    for (const taskId of session.notifiedQuestionTaskIds) {
      if (!activeTaskIds.has(taskId)) {
        session.notifiedQuestionTaskIds.delete(taskId);
      }
    }

    for (const pending of pendingList) {
      if (
        session.inFlightQuestions.has(pending.taskId) ||
        session.notifiedQuestionTaskIds.has(pending.taskId)
      ) {
        continue;
      }
      if (this.supportsElicitationForm()) {
        this.promptQuestion(
          session,
          pending,
          CLIENT_METHODS.elicitation_create,
          buildElicitationParams(session.threadId, pending),
          (result) => parseElicitationResult(pending, result),
        );
      } else if (isSingleChoiceQuestion(pending)) {
        this.promptQuestion(
          session,
          pending,
          CLIENT_METHODS.session_request_permission,
          buildSingleChoicePermissionParams(session.threadId, pending),
          (result) => parseSingleChoicePermissionResult(pending, result),
        );
      } else {
        session.notifiedQuestionTaskIds.add(pending.taskId);
        this.emitNotice(
          session.threadId,
          formatQuestionFallbackNotice(pending, session.webUrl),
        );
      }
    }
  }

  private promptQuestion(
    session: ActiveSession,
    pending: WorkbenchPendingQuestion,
    method: string,
    params: Record<string, unknown>,
    parseResult: (result: unknown) => WorkbenchQuestionResponse,
  ): void {
    const { id: requestId, promise } = this.transport.sendRequest(
      method,
      params,
    );
    session.inFlightQuestions.set(pending.taskId, { requestId });

    void promise.then(
      async (result) => {
        const current = session.inFlightQuestions.get(pending.taskId);
        if (!current || current.requestId !== requestId) return;
        session.inFlightQuestions.delete(pending.taskId);
        const response = parseResult(result);
        await this.submitQuestionResponse(session, pending.taskId, response);
      },
      (error) => {
        const current = session.inFlightQuestions.get(pending.taskId);
        if (!current || current.requestId !== requestId) return;
        session.inFlightQuestions.delete(pending.taskId);
        this.transport.log(
          `${method} failed for question ${pending.taskId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  }

  private async submitQuestionResponse(
    session: ActiveSession,
    taskId: string,
    response: WorkbenchQuestionResponse,
  ): Promise<void> {
    try {
      await this.client.respondToQuestion(session.threadId, taskId, response);
    } catch (error) {
      if (error instanceof ConcordApiError) {
        if (error.status === 404 || error.status === 409) {
          this.transport.log(
            `Question ${taskId} already resolved (${error.code})`,
          );
          return;
        }
        if (error.status === 403) {
          session.notifiedQuestionTaskIds.add(taskId);
          this.emitNotice(
            session.threadId,
            `Unable to submit question response (${error.message}). Answer in Concord: ${session.webUrl}`,
          );
          return;
        }
      }
      this.transport.log(
        `Failed to submit question response for ${taskId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private scheduleCommandRefresh(session: ActiveSession): void {
    if (session.refreshCommandsInFlight) {
      session.refreshCommandsQueued = true;
      return;
    }
    const run = async () => {
      try {
        const detail = await this.client.getThread(session.threadId);
        if (this.closed || this.sessions.get(session.threadId) !== session) {
          return;
        }
        if (typeof detail.canApproveCommands === "boolean") {
          session.canApproveCommands = detail.canApproveCommands;
        }
        this.reconcilePendingCommands(session, detail.commands ?? []);
      } catch (error) {
        this.transport.log(
          `Failed to refresh commands for thread ${session.threadId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        session.refreshCommandsInFlight = null;
        if (
          session.refreshCommandsQueued &&
          !this.closed &&
          this.sessions.get(session.threadId) === session
        ) {
          session.refreshCommandsQueued = false;
          this.scheduleCommandRefresh(session);
        }
      }
    };
    session.refreshCommandsInFlight = run();
  }

  private reconcilePendingCommands(
    session: ActiveSession,
    commands: WorkbenchCommandReceipt[],
  ): void {
    const byId = new Map(commands.map((c) => [c.id, c]));
    const pendingIds = new Set(
      commands
        .filter((c) => c.status === "waiting_for_approval")
        .map((c) => c.id),
    );

    for (const [commandId, entry] of session.inFlightCommands) {
      if (!pendingIds.has(commandId)) {
        session.inFlightCommands.delete(commandId);
        this.transport.cancelOutgoingRequest(entry.requestId);
        const updated = byId.get(commandId);
        const status =
          updated?.status === "queued" || updated?.status === "running"
            ? "in_progress"
            : updated?.status === "completed" ||
                updated?.review?.outcome === "approved"
              ? "completed"
              : "failed";
        this.emitSessionUpdate(session.threadId, {
          sessionUpdate: "tool_call_update",
          toolCallId: `command:${commandId}`,
          status,
        });
      }
    }
    for (const commandId of session.notifiedCommandIds) {
      if (!pendingIds.has(commandId)) {
        session.notifiedCommandIds.delete(commandId);
      }
    }

    for (const command of commands) {
      if (command.status !== "waiting_for_approval") continue;
      if (
        session.inFlightCommands.has(command.id) ||
        session.notifiedCommandIds.has(command.id)
      ) {
        continue;
      }
      if (session.canApproveCommands === false) {
        session.notifiedCommandIds.add(command.id);
        this.emitNotice(
          session.threadId,
          formatCommandFallbackNotice(
            command,
            session.threadRef,
            session.webUrl,
            "token lacks workbench:approve or workspace approval permissions",
          ),
        );
        continue;
      }
      this.promptCommandApproval(session, command);
    }
  }

  private promptCommandApproval(
    session: ActiveSession,
    command: WorkbenchCommandReceipt,
  ): void {
    const { id: requestId, promise } = this.transport.sendRequest(
      CLIENT_METHODS.session_request_permission,
      buildCommandPermissionParams(
        session.threadId,
        command,
        session.threadRef,
      ),
    );
    session.inFlightCommands.set(command.id, { requestId });

    void promise.then(
      async (result) => {
        const current = session.inFlightCommands.get(command.id);
        if (!current || current.requestId !== requestId) return;
        session.inFlightCommands.delete(command.id);

        const outcome = parsePermissionOutcome(result);
        if (outcome.outcome !== "selected") return;

        const analysisSessionId = command.request.analysisSessionId;
        try {
          if (outcome.optionId === "allow_once") {
            await this.client.approveCommand(
              analysisSessionId,
              command.id,
              buildCommandReviewBody(command, false),
            );
          } else if (outcome.optionId === "allow_always") {
            await this.client.approveCommand(
              analysisSessionId,
              command.id,
              buildCommandReviewBody(command, true),
            );
          } else if (outcome.optionId === "reject_once") {
            await this.client.denyCommand(
              analysisSessionId,
              command.id,
              buildCommandReviewBody(command, false),
            );
          }
        } catch (error) {
          if (error instanceof ConcordApiError) {
            if (
              error.status === 404 ||
              (error.status === 409 &&
                ALREADY_RESOLVED_COMMAND_CODES.has(error.code))
            ) {
              this.transport.log(
                `Command ${command.id} already resolved (${error.code})`,
              );
              return;
            }
            if (error.status === 409) {
              session.notifiedCommandIds.add(command.id);
              this.transport.log(
                `Command ${command.id} review rejected (${error.code}): ${error.message}`,
              );
              this.emitNotice(
                session.threadId,
                formatCommandFallbackNotice(
                  command,
                  session.threadRef,
                  session.webUrl,
                  `${error.code}: ${error.message}`,
                ),
              );
              return;
            }
            if (error.status === 403) {
              session.canApproveCommands = false;
              session.notifiedCommandIds.add(command.id);
              this.emitNotice(
                session.threadId,
                formatCommandFallbackNotice(
                  command,
                  session.threadRef,
                  session.webUrl,
                  error.message,
                ),
              );
              return;
            }
          }
          this.transport.log(
            `Failed to submit command review for ${command.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      (error) => {
        const current = session.inFlightCommands.get(command.id);
        if (!current || current.requestId !== requestId) return;
        session.inFlightCommands.delete(command.id);
        this.transport.log(
          `session/request_permission failed for command ${command.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  }

  private toSessionInfo(
    thread: WorkbenchThreadSummary,
  ): Record<string, unknown> {
    return {
      sessionId: thread.id,
      cwd: "/",
      title: thread.title,
      updatedAt: thread.updatedAt,
      _meta: {
        concord: {
          workspaceId: thread.workspaceId,
          threadNumber: thread.number,
          status: thread.status,
          branch: thread.branch ?? null,
          baseBranch: thread.baseBranch ?? null,
          busy: thread.busy ?? false,
          scheduleId: thread.scheduleId ?? null,
          scheduleName: thread.scheduleName ?? null,
          scheduleRunId: thread.scheduleRunId ?? null,
          createdBy: thread.createdBy ?? null,
          url: this.threadWebUrl(thread.url),
        },
      },
    };
  }

  private async handleSessionList(params: unknown) {
    const cursor =
      params && typeof params === "object" && "cursor" in params
        ? params.cursor
        : undefined;
    if (cursor != null && typeof cursor !== "string") {
      throw new JsonRpcError(
        JSON_RPC_ERRORS.INVALID_PARAMS,
        "session/list cursor must be a string",
      );
    }
    const { threads, nextCursor } = await this.client.listThreadPage(
      cursor ?? undefined,
    );
    return {
      sessions: threads.map((thread) => this.toSessionInfo(thread)),
      ...(nextCursor && { nextCursor }),
    };
  }

  private async handleSessionNew(): Promise<Record<string, unknown>> {
    const created = await this.client.createThread({});
    const [agents, detail] = await Promise.all([
      this.client.listAgents(),
      this.client.getThread(created.id).catch((error) => {
        if (error instanceof ConcordApiError && error.status === 404) {
          return null;
        }
        throw error;
      }),
    ]);
    const assignedProfileId = detail?.thread.agentProfileId ?? null;
    const configOptions = buildModelConfigOptions(agents, assignedProfileId);
    await this.attachSessionStream(
      created,
      detail?.view ?? undefined,
      detail?.commands,
      detail?.canApproveCommands,
    );

    return {
      sessionId: created.id,
      configOptions,
    };
  }

  private async handleSessionLoad(
    params: unknown,
  ): Promise<Record<string, unknown>> {
    const { sessionId } = requireSessionId(params, "session/load");

    const [detail, agents] = await Promise.all([
      this.client.getThread(sessionId),
      this.client.listAgents(),
    ]);
    const configOptions = buildModelConfigOptions(
      agents,
      detail.thread.agentProfileId ?? null,
    );
    await this.attachSessionStream(
      detail.thread,
      detail.view,
      detail.commands,
      detail.canApproveCommands,
    );
    return configOptions.length > 0 ? { configOptions } : {};
  }

  private async loadHistory(
    sessionId: string,
    view: InteractiveThreadView,
    afterEntryId: number,
    signal?: AbortSignal,
  ) {
    if (!view.beforeEntryId || Number(view.beforeEntryId) <= afterEntryId)
      return view;
    const earlier = await this.readHistoryThrough(
      sessionId,
      view.beforeEntryId,
      afterEntryId,
      signal,
    );
    return { ...view, items: earlier.concat(view.items) };
  }

  private async readHistoryThrough(
    sessionId: string,
    throughEntryId: string,
    afterEntryId: number,
    signal?: AbortSignal,
  ) {
    const pages: InteractiveThreadView["items"][] = [];
    let before: string | null = throughEntryId;
    const visited = new Set<string>();
    while (before && Number(before) > afterEntryId) {
      if (visited.has(before))
        throw new Error("Repeated Workbench history cursor");
      visited.add(before);
      const page = await this.client.getEarlierItems(sessionId, before, signal);
      pages.push(page.items);
      before = page.hasEarlier ? page.beforeEntryId : null;
    }
    return pages.reverse().flat();
  }

  private async handleSessionPrompt(
    params: unknown,
  ): Promise<{ stopReason: "end_turn" | "cancelled" }> {
    const { record, sessionId } = requireSessionId(params, "session/prompt");

    const { content, images } = parsePromptBlocks(record.prompt);
    const meta = record._meta;
    const concord =
      typeof meta === "object" && meta !== null && "concord" in meta
        ? meta.concord
        : null;
    const requestId = workbenchMessageRequestIdSchema
      .optional()
      .safeParse(
        typeof concord === "object" &&
          concord !== null &&
          "requestId" in concord
          ? concord.requestId
          : undefined,
      );
    if (!requestId.success)
      throw new JsonRpcError(
        JSON_RPC_ERRORS.INVALID_PARAMS,
        "_meta.concord.requestId must be a UUID",
      );

    const pending = new AbortController();
    const { signal } = pending;
    try {
      const admission = await this.orderAdmission(
        sessionId,
        async (stopRetrying) => {
          if (stopRetrying.aborted) return null;
          let session = this.sessions.get(sessionId);
          if (!session || !session.subscription) {
            try {
              const detail = await this.client.getThread(
                sessionId,
                stopRetrying,
              );
              stopRetrying.throwIfAborted();
              session = await this.attachSessionStream(
                detail.thread,
                detail.view,
                detail.commands,
                detail.canApproveCommands,
                session?.translator,
                stopRetrying,
              );
            } catch (error) {
              if (!this.closed && stopRetrying.aborted) return null;
              throw error;
            }
          }

          if (this.closed || !session.subscription)
            throw new JsonRpcError(
              JSON_RPC_ERRORS.INTERNAL_ERROR,
              "Live update stream closed",
            );
          session.pendingPrompts.push(pending);
          return this.client.admitMessage(
            session.threadId,
            {
              requestId: requestId.data,
              ...(content ? { content } : {}),
              ...(images.length > 0 ? { images } : {}),
              mode: "follow-up",
            },
            signal,
            stopRetrying,
          );
        },
      );
      if (!admission) return { stopReason: "cancelled" };
      for (;;) {
        const translator = this.sessions.get(sessionId)?.translator;
        if (!translator) throw new Error("Workbench session closed");
        const receipt = await this.client.getMessageReceipt(
          sessionId,
          admission.requestId,
          signal,
        );
        if (receipt.submissionId !== admission.submissionId)
          throw new Error(
            "Workbench returned a different submission for this prompt",
          );
        if (receipt.status === "done") {
          const items = await this.readHistoryThrough(
            sessionId,
            receipt.answerEntryId,
            translator.lastDeliveredEntryId,
            signal,
          );
          if (translator !== this.sessions.get(sessionId)?.translator) continue;
          for (const update of translator.translateReceipt(
            receipt.answerEntryId,
            items,
          ))
            this.emitSessionUpdate(sessionId, update);
          return { stopReason: "end_turn" };
        }
        if (receipt.status === "unanswered") {
          if (receipt.reason === "aborted") return { stopReason: "cancelled" };
          throw new Error(
            `Workbench prompt ended without an answer: ${receipt.reason}`,
          );
        }
        await delay(1000, undefined, { signal });
      }
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      const prompts = this.sessions.get(sessionId)?.pendingPrompts;
      if (prompts?.includes(pending))
        prompts.splice(prompts.indexOf(pending), 1);
    }
  }

  private async orderAdmission<T>(
    sessionId: string,
    operation: (stopRetrying: AbortSignal) => Promise<T>,
  ) {
    const previous = this.admissions.get(sessionId);
    const retries =
      previous && !previous.retries.signal.aborted
        ? previous.retries
        : new AbortController();
    const run = () => operation(retries.signal);
    const tail = (previous?.tail ?? Promise.resolve()).then(run, run);
    this.admissions.set(sessionId, { tail, retries });
    try {
      return await tail;
    } finally {
      if (this.admissions.get(sessionId)?.tail === tail)
        this.admissions.delete(sessionId);
    }
  }

  private async handleSessionCancel(
    params: unknown,
  ): Promise<Record<string, unknown>> {
    const { sessionId } = requireSessionId(params, "session/cancel");

    this.admissions.get(sessionId)?.retries.abort();
    await this.orderAdmission(sessionId, () =>
      this.client.abortThread(sessionId),
    );

    return {};
  }

  private async handleSessionSetConfigOption(
    params: unknown,
  ): Promise<Record<string, unknown>> {
    const { record, sessionId } = requireSessionId(
      params,
      "session/set_config_option",
    );
    const configId =
      typeof record.configId === "string" ? record.configId.trim() : "";
    const value = typeof record.value === "string" ? record.value.trim() : "";

    if (!configId || !value) {
      throw new JsonRpcError(
        JSON_RPC_ERRORS.INVALID_PARAMS,
        "session/set_config_option requires non-empty configId and value",
      );
    }

    if (configId !== MODEL_CONFIG_OPTION_ID) {
      throw new JsonRpcError(
        JSON_RPC_ERRORS.INVALID_PARAMS,
        `Unsupported config option: ${configId}`,
      );
    }

    await this.client.updateThread(sessionId, { agentProfileId: value });
    const agents = await this.client.listAgents();
    const configOptions = buildModelConfigOptions(agents, value);

    return { configOptions };
  }
}

export function createAcpBridge(options: AcpBridgeOptions): AcpBridge {
  return new AcpBridge(options);
}
