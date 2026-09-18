import { createHash, randomBytes } from "node:crypto";
import { createOpencodeClient, type PermissionRuleset, type Session } from "@opencode-ai/sdk/v2/client";

export const openCodeVersion = "1.18.30";

export interface OpenCodeTurnRequest {
  workspaceId: string;
  sessionId: string;
  operationId: string;
  runtimeId: string;
  directory: string;
  providerID: string;
  modelID: string;
  agent: string;
  instruction: string;
  inputHash: string;
  permissions: PermissionRuleset;
  remoteSessionId?: string;
}

export interface OpenCodeTurn {
  version: number;
  requestHash: string;
  endpoint: string;
  request: OpenCodeTurnRequest;
  messageId: string;
  remoteSessionId?: string;
  phase: "prepared" | "session_requested" | "session_ready" | "prompt_requested" | "running" | "completed" | "failed" | "cancelling" | "cancelled";
  output?: { messageId: string; text: string; providerID: string; modelID: string };
  errorCode?: string;
  cancellationRequested?: boolean;
}

/** Durable, scoped to one workspace/session/operation. replace must compare the
 * version atomically, never read and then write unconditionally. */
export interface OpenCodeJournal {
  initialize(value: OpenCodeTurn): Promise<OpenCodeTurn>;
  read(): Promise<OpenCodeTurn | undefined>;
  replace(expectedVersion: number, value: OpenCodeTurn): Promise<boolean>;
}

export class OpenCodeDriverError extends Error {
  constructor(public readonly code: string) { super(code); }
}
const fail = (code: string): never => { throw new OpenCodeDriverError(code); };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const terminal = (state: OpenCodeTurn) => ["completed", "failed", "cancelled"].includes(state.phase);

export function parseOpenCodeTurn(value: unknown): OpenCodeTurn {
  try {
    const state = value as OpenCodeTurn;
    const request = normalizedRequest(state.request);
    if (!Number.isSafeInteger(state.version) || state.version < 0 || typeof state.endpoint !== "string"
      || (state.cancellationRequested !== undefined && typeof state.cancellationRequested !== "boolean")
      || !/^msg_[a-zA-Z0-9]+$/.test(state.messageId)
      || !["prepared", "session_requested", "session_ready", "prompt_requested", "running", "completed", "failed", "cancelling", "cancelled"].includes(state.phase)
      || state.requestHash !== createHash("sha256").update(JSON.stringify({ endpoint: state.endpoint, request })).digest("hex")
      || (state.remoteSessionId !== undefined && !/^ses_[a-zA-Z0-9]+$/.test(state.remoteSessionId))
      || (["session_ready", "prompt_requested", "running", "completed", "failed", "cancelling"].includes(state.phase) && !state.remoteSessionId)
      || (state.phase === "completed" && (!state.output || typeof state.output.text !== "string" || state.output.text.length > 100_000
        || state.output.providerID !== request.providerID || state.output.modelID !== request.modelID))) fail("opencode_invalid_checkpoint");
    return structuredClone(state);
  } catch { return fail("opencode_invalid_checkpoint"); }
}

function normalizedRequest(input: OpenCodeTurnRequest): OpenCodeTurnRequest {
  if (![input.workspaceId, input.sessionId, input.operationId, input.runtimeId].every(value => uuid.test(value))
    || !/^[a-f0-9]{64}$/.test(input.inputHash) || !input.directory.startsWith("/") || input.directory.includes("\0")
    || [input.providerID, input.modelID, input.agent, input.instruction].some(value => typeof value !== "string" || !value.trim())
    || input.instruction.length > 200_000 || input.permissions.length > 100
    || (input.remoteSessionId !== undefined && !/^ses_[a-zA-Z0-9]+$/.test(input.remoteSessionId))) fail("opencode_invalid_request");
  return {
    workspaceId: input.workspaceId, sessionId: input.sessionId, operationId: input.operationId, runtimeId: input.runtimeId,
    directory: input.directory, providerID: input.providerID, modelID: input.modelID, agent: input.agent,
    instruction: input.instruction, inputHash: input.inputHash,
    permissions: input.permissions.map(rule => {
      if (!rule.permission || !rule.pattern || !["allow", "deny", "ask"].includes(rule.action)) fail("opencode_invalid_request");
      return { permission: rule.permission, pattern: rule.pattern, action: rule.action };
    }),
    ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
  };
}

/** The caller must allocate an isolated, authorized runtime and serialize turns
 * for its remote session. This transport does not qualify or launch a runtime. */
export function createOpenCodeDriver(options: {
  baseUrl: string;
  password: string;
  journal: OpenCodeJournal;
  fetch?: typeof globalThis.fetch;
  authorize: (request: OpenCodeTurnRequest) => Promise<void>;
}) {
  const url = new URL(options.baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !options.password) fail("opencode_invalid_connection");
  const endpoint = url.href.replace(/\/$/, "");
  const client = createOpencodeClient({
    baseUrl: endpoint,
    headers: { Authorization: `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}` },
    fetch: async (input, init) => {
      try {
        const response = await (options.fetch ?? globalThis.fetch)(input, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
        if (!response.body) return response;
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > 4_000_000) fail("opencode_response_too_large");
            chunks.push(chunk.value);
          }
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        const headers = new Headers(response.headers);
        headers.delete("content-encoding"); headers.delete("content-length");
        return new Response(Buffer.concat(chunks), { status: response.status, statusText: response.statusText, headers });
      } catch { return fail("opencode_transport_unavailable"); }
    },
  });
  const store = options.journal;
  const read = async () => {
    const state = await store.read();
    if (!state) return fail("opencode_operation_missing");
    if (state.endpoint !== endpoint) return fail("opencode_runtime_changed");
    return state;
  };
  async function save(state: OpenCodeTurn, patch: Partial<OpenCodeTurn>) {
    const next = { ...state, ...patch, version: state.version + 1 };
    return await store.replace(state.version, next) ? next : read();
  }
  async function health() {
    const result = await client.global.health();
    if (result.error || !result.data?.healthy) return fail("opencode_unavailable");
    if (result.data.version !== openCodeVersion) fail("opencode_version_mismatch");
  }
  function verifySession(session: Session, state: OpenCodeTurn) {
    const metadata = session?.metadata;
    if (!session || !/^ses_[a-zA-Z0-9]+$/.test(session.id) || session.directory !== state.request.directory
      || (state.remoteSessionId && session.id !== state.remoteSessionId)
      || metadata?.concordWorkspace !== state.request.workspaceId || metadata?.concordSession !== state.request.sessionId
      || metadata?.concordRuntime !== state.request.runtimeId) fail("opencode_session_mismatch");
    return session;
  }
  async function getSession(state: OpenCodeTurn) {
    const result = await client.session.get({ sessionID: state.remoteSessionId!, directory: state.request.directory });
    if (result.error || !result.data) return fail("opencode_session_unavailable");
    return verifySession(result.data, state);
  }
  async function recoverCreation(state: OpenCodeTurn) {
    const result = await client.session.list({ directory: state.request.directory, search: `Concord ${state.request.operationId}`, limit: 100 });
    if (result.error || !Array.isArray(result.data)) return fail("opencode_reconciliation_unavailable");
    const matches = result.data.filter(session => session.metadata?.concordOperation === state.request.operationId);
    if (matches.length > 1) return fail("opencode_duplicate_remote_session");
    return matches[0] ? verifySession(matches[0], state) : undefined;
  }
  async function authorize(state: OpenCodeTurn) { await options.authorize(state.request); }

  return {
    async prepare(input: OpenCodeTurnRequest) {
      const request = normalizedRequest(input);
      const requestHash = createHash("sha256").update(JSON.stringify({ endpoint, request })).digest("hex");
      const initial: OpenCodeTurn = {
        version: 0, endpoint, requestHash, request,
        messageId: `msg_${Date.now().toString(16).padStart(12, "0")}${randomBytes(12).toString("hex")}`,
        phase: request.remoteSessionId ? "session_ready" : "prepared",
        ...(request.remoteSessionId ? { remoteSessionId: request.remoteSessionId } : {}),
      };
      await authorize(initial);
      const state = await store.initialize(initial);
      if (state.requestHash !== requestHash) fail("opencode_operation_conflict");
      return state;
    },
    async advance(): Promise<OpenCodeTurn> {
      let state = await read();
      await authorize(state);
      if (terminal(state) || state.phase === "cancelling" || state.cancellationRequested) return state;
      await health();
      if (state.phase === "prepared") {
        const claimed = { ...state, phase: "session_requested" as const, version: state.version + 1 };
        if (!await store.replace(state.version, claimed)) return read();
        state = claimed;
        await authorize(state);
        if ((await read()).cancellationRequested) return read();
        const result = await client.session.create({ directory: state.request.directory, title: `Concord ${state.request.operationId}`,
          permission: state.request.permissions, agent: state.request.agent,
          model: { providerID: state.request.providerID, id: state.request.modelID },
          metadata: { concordWorkspace: state.request.workspaceId, concordSession: state.request.sessionId, concordRuntime: state.request.runtimeId, concordOperation: state.request.operationId },
        });
        if (result.error || !result.data) return fail("opencode_session_creation_uncertain");
        const remote = verifySession(result.data, state);
        state = await save(state, { phase: "session_ready", remoteSessionId: remote.id });
      } else if (state.phase === "session_requested") {
        const remote = await recoverCreation(state);
        if (!remote) return state;
        state = await save(state, { phase: "session_ready", remoteSessionId: remote.id });
      }
      if (state.cancellationRequested) return state;
      if (state.phase === "session_ready") {
        await getSession(state);
        const claimed = { ...state, phase: "prompt_requested" as const, version: state.version + 1 };
        if (!await store.replace(state.version, claimed)) return read();
        state = claimed;
        await authorize(state);
        if ((await read()).cancellationRequested) return read();
        const result = await client.session.promptAsync({ sessionID: state.remoteSessionId!, directory: state.request.directory,
          messageID: state.messageId, model: { providerID: state.request.providerID, modelID: state.request.modelID },
          agent: state.request.agent, parts: [{ type: "text", text: state.request.instruction }],
        });
        if (result.error || !result.response.ok) return fail("opencode_prompt_dispatch_uncertain");
        return save(state, { phase: "running" });
      }
      if (state.phase === "prompt_requested") {
        await getSession(state);
        const result = await client.session.message({ sessionID: state.remoteSessionId!, messageID: state.messageId, directory: state.request.directory });
        if (result.response?.status === 404) return state; // Absence does not prove a tool-bearing prompt was never accepted.
        if (result.error || !result.data) return fail("opencode_reconciliation_unavailable");
        const { info, parts } = result.data;
        if (info.role !== "user" || info.id !== state.messageId || info.sessionID !== state.remoteSessionId
          || info.model.providerID !== state.request.providerID || info.model.modelID !== state.request.modelID
          || !parts.some(part => part.type === "text" && part.text === state.request.instruction)) fail("opencode_message_mismatch");
        return save(state, { phase: "running" });
      }
      if (state.phase !== "running") return state;
      await getSession(state);
      let before: string | undefined;
      for (let page = 0; page < 20; page++) {
        const result = await client.session.messages({ sessionID: state.remoteSessionId!, directory: state.request.directory, limit: 100, ...(before ? { before } : {}) });
        if (result.error || !Array.isArray(result.data)) return fail("opencode_reconciliation_unavailable");
        for (const message of [...result.data].reverse()) {
          const info = message?.info;
          if (!info || typeof info !== "object" || !["user", "assistant"].includes(info.role)
            || !Array.isArray(message.parts) || message.parts.some(part => !part || typeof part !== "object"
              || (part.type === "text" && typeof part.text !== "string"))) fail("opencode_invalid_message");
          if (info.role !== "assistant" || info.parentID !== state.messageId) continue;
          if (info.sessionID !== state.remoteSessionId || info.providerID !== state.request.providerID || info.modelID !== state.request.modelID) fail("opencode_message_mismatch");
          if (info.error) return save(state, { phase: "failed", errorCode: "opencode_model_failed" });
          if (!info.time || typeof info.time !== "object") fail("opencode_invalid_message");
          if (info.time.completed === undefined) continue;
          if (!Number.isFinite(info.time.completed) || info.time.completed <= 0) fail("opencode_invalid_message");
          if (info.finish === "tool-calls") continue;
          if (info.finish !== "stop") return save(state, { phase: "failed", errorCode: "opencode_turn_incomplete" });
          const text = message.parts.flatMap(part => part.type === "text" && !part.ignored && !part.synthetic ? [part.text] : []).join("\n");
          if (text.length > 100_000) return save(state, { phase: "failed", errorCode: "opencode_output_too_large" });
          return save(state, { phase: "completed", output: { messageId: info.id, text, providerID: info.providerID, modelID: info.modelID } });
        }
        if (result.data.length < 100) return state;
        const cursor = result.data[0]?.info.id;
        if (!cursor || cursor === before) return fail("opencode_invalid_pagination");
        before = cursor;
      }
      return fail("opencode_message_limit_exceeded");
    },
    async cancel() {
      let state = await read();
      await authorize(state);
      if (terminal(state)) return state;
      for (let attempt = 0; attempt < 3 && !state.cancellationRequested; attempt++) {
        state = await save(state, { cancellationRequested: true });
        if (terminal(state)) return state;
      }
      if (!state.cancellationRequested) fail("opencode_operation_busy");
      if (state.phase === "prepared") return save(state, { phase: "cancelled" });
      await health();
      if (!state.remoteSessionId) {
        const remote = await recoverCreation(state);
        if (!remote) return state;
        state = await save(state, { remoteSessionId: remote.id });
        if (terminal(state)) return state;
      }
      await getSession(state);
      const cancelling = { ...state, phase: "cancelling" as const, version: state.version + 1 };
      if (!await store.replace(state.version, cancelling)) return read();
      state = cancelling;
      if (state.phase !== "cancelling") return state;
      const result = await client.session.abort({ sessionID: state.remoteSessionId!, directory: state.request.directory });
      if (result.error || result.data !== true) return fail("opencode_cancellation_unconfirmed");
      // An abort acknowledgement does not fence a previously in-flight prompt.
      // The runtime owner must quiesce dispatch before confirming cancellation.
      return state;
    },
  };
}
