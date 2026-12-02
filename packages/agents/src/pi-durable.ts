import { createHash, randomBytes } from "node:crypto";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { contentText, createModels, createProvider, envApiKeyAuth, InMemoryCredentialStore, type Models } from "@earendil-works/pi-ai";
import * as anthropicApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiCompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import { createRegistry, Harness, MemoryStorage, type RegistryReader, type Storage, type ToolRegistration } from "@earendil-works/pi-durable";
export { createModels };

export async function registerConfiguredModel(
  models: ReturnType<typeof createModels>,
  credentials: InMemoryCredentialStore,
  config: {
    provider: string;
    model: string;
    baseUrl?: string | null;
    apiKey?: string | null;
  },
): Promise<void> {
  const isAnthropic = config.provider.toLowerCase() === "anthropic";
  const defaultBaseUrl = isAnthropic
    ? "https://api.anthropic.com"
    : config.provider.toLowerCase() === "openrouter"
      ? "https://openrouter.ai/api/v1"
      : "https://api.openai.com/v1";
  const baseUrl = config.baseUrl ?? defaultBaseUrl;
  const api = isAnthropic ? "anthropic-messages" as const : "openai-completions" as const;
  const streams = isAnthropic ? anthropicApi : openaiCompletionsApi;

  if (config.apiKey) {
    await credentials.modify(config.provider, async () => ({ type: "api_key", key: config.apiKey! }));
  }
  const provider = createProvider({
    id: config.provider,
    baseUrl,
    auth: config.apiKey
      ? { apiKey: envApiKeyAuth(config.provider, []) }
      : { apiKey: { name: config.provider, async resolve() { return { auth: {} }; } } },
    api: { [api]: streams },
    models: [{
      id: config.model,
      name: config.model,
      api,
      provider: config.provider,
      baseUrl,
      reasoning: false,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 16_384,
    }],
  });
  models.setProvider(provider);
}

export async function createConfiguredModelsWithStore(config: {
  provider: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
}): Promise<{ models: ReturnType<typeof createModels>; credentials: InMemoryCredentialStore }> {
  const credentials = new InMemoryCredentialStore();
  const models = createModels({ credentials });
  await registerConfiguredModel(models, credentials, config);
  return { models, credentials };
}

export async function createConfiguredModels(config: {
  provider: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
}): Promise<Models> {
  const { models } = await createConfiguredModelsWithStore(config);
  return models;
}

export const piDurableVersion = "1.6.1";

export interface PiDurablePermissionRule {
  permission: string;
  pattern: string;
  action: "allow" | "deny" | "ask";
}

export interface PiDurableTurnRequest {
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
  permissions: PiDurablePermissionRule[];
}

export interface PiDurableTurn {
  version: number;
  requestHash: string;
  request: PiDurableTurnRequest;
  messageId: string;
  submissionId?: string;
  phase: "prepared" | "running" | "completed" | "failed" | "cancelling" | "cancelled";
  output?: { messageId: string; text: string; providerID: string; modelID: string };
  errorCode?: string;
  cancellationRequested?: boolean;
}

/** Durable, scoped to one workspace/session/operation. replace must compare the
 * version atomically, never read and then write unconditionally. */
export interface PiDurableJournal {
  initialize(value: PiDurableTurn): Promise<PiDurableTurn>;
  read(): Promise<PiDurableTurn | undefined>;
  replace(expectedVersion: number, value: PiDurableTurn): Promise<boolean>;
}

export class PiDurableDriverError extends Error {
  constructor(public readonly code: string) { super(code); }
}

const fail = (code: string): never => { throw new PiDurableDriverError(code); };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const terminal = (state: PiDurableTurn) => ["completed", "failed", "cancelled"].includes(state.phase);

function computeRequestHash(request: PiDurableTurnRequest): string {
  return createHash("sha256").update(JSON.stringify({ request })).digest("hex");
}

function normalizedRequest(input: PiDurableTurnRequest): PiDurableTurnRequest {
  if (![input.workspaceId, input.sessionId, input.operationId, input.runtimeId].every(value => uuid.test(value))
    || !/^[a-f0-9]{64}$/.test(input.inputHash) || !input.directory.startsWith("/") || input.directory.includes("\0")
    || [input.providerID, input.modelID, input.agent, input.instruction].some(value => typeof value !== "string" || !value.trim())
    || input.instruction.length > 200_000 || input.permissions.length > 100) {
    fail("pi_durable_invalid_request");
  }
  return {
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    operationId: input.operationId,
    runtimeId: input.runtimeId,
    directory: input.directory,
    providerID: input.providerID,
    modelID: input.modelID,
    agent: input.agent,
    instruction: input.instruction,
    inputHash: input.inputHash,
    permissions: input.permissions.map(rule => {
      if (!rule.permission || !rule.pattern || !["allow", "deny", "ask"].includes(rule.action)) fail("pi_durable_invalid_request");
      return { permission: rule.permission, pattern: rule.pattern, action: rule.action };
    }),
  };
}

export function parsePiDurableTurn(value: unknown): PiDurableTurn {
  try {
    const state = value as PiDurableTurn;
    const request = normalizedRequest(state.request);
    if (!Number.isSafeInteger(state.version) || state.version < 0
      || (state.cancellationRequested !== undefined && typeof state.cancellationRequested !== "boolean")
      || !/^msg_[a-zA-Z0-9]+$/.test(state.messageId)
      || !["prepared", "running", "completed", "failed", "cancelling", "cancelled"].includes(state.phase)
      || state.requestHash !== computeRequestHash(request)
      || (state.submissionId !== undefined && typeof state.submissionId !== "string")
      || (state.phase === "completed" && (!state.output || typeof state.output.text !== "string" || state.output.text.length > 100_000
        || state.output.providerID !== request.providerID || state.output.modelID !== request.modelID))) {
      fail("pi_durable_invalid_checkpoint");
    }
    return structuredClone(state);
  } catch {
    return fail("pi_durable_invalid_checkpoint");
  }
}

export interface PiDurableDriver {
  prepare(request: PiDurableTurnRequest): Promise<PiDurableTurn>;
  advance(signal?: AbortSignal): Promise<PiDurableTurn>;
  cancel(): Promise<PiDurableTurn>;
}

/** Runs durable turns through @earendil-works/pi-durable while synchronizing
 * scoped checkpoints with Concord's optimistic-locking journal. */
export function createPiDurableDriver<Tool extends ToolRegistration = ToolRegistration>(options: {
  models: Models | (() => Models);
  storage?: Storage;
  registry?: RegistryReader<Tool>;
  journal: PiDurableJournal;
  authorize?: (request: PiDurableTurnRequest) => Promise<void>;
}): PiDurableDriver {
  const storage = options.storage ?? new MemoryStorage();
  const registry = (options.registry ?? createRegistry()) as RegistryReader<Tool>;
  let activeAbort: (() => Promise<void>) | undefined;

  async function transition(current: PiDurableTurn, patch: Partial<PiDurableTurn>): Promise<PiDurableTurn> {
    const next = parsePiDurableTurn({ ...current, ...patch, version: current.version + 1 });
    const replaced = await options.journal.replace(current.version, next);
    if (!replaced) fail("pi_durable_checkpoint_conflict");
    return next;
  }

  return {
    async prepare(rawRequest: PiDurableTurnRequest): Promise<PiDurableTurn> {
      const request = normalizedRequest(rawRequest);
      const requestHash = computeRequestHash(request);
      const existing = await options.journal.read();
      if (existing) {
        const parsed = parsePiDurableTurn(existing);
        if (parsed.requestHash !== requestHash) fail("pi_durable_operation_conflict");
        return parsed;
      }
      const initial = parsePiDurableTurn({
        version: 0,
        requestHash,
        request,
        messageId: `msg_${randomBytes(12).toString("hex")}`,
        phase: "prepared",
      });
      const stored = await options.journal.initialize(initial);
      const parsed = parsePiDurableTurn(stored);
      if (parsed.requestHash !== requestHash) fail("pi_durable_operation_conflict");
      return parsed;
    },

    async advance(signal?: AbortSignal): Promise<PiDurableTurn> {
      const stored = await options.journal.read();
      if (!stored) fail("pi_durable_not_prepared");
      let state = parsePiDurableTurn(stored);
      if (terminal(state)) return state;
      if (state.cancellationRequested || state.phase === "cancelling") {
        return transition(state, { phase: "cancelled", cancellationRequested: true });
      }
      if (options.authorize) {
        try { await options.authorize(state.request); }
        catch { fail("pi_durable_authorization_denied"); }
      }
      // The journal identifies a dispatch but cannot tell whether the provider
      // received it. Without the original conversation, do not submit it again.
      if (state.phase === "running" && !options.storage) {
        return transition(state, { phase: "failed", errorCode: "pi_durable_dispatch_unconfirmed" });
      }
      if (state.phase === "prepared") {
        state = await transition(state, { phase: "running" });
      }
      const ctx = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
      const harness = await Harness.open(storage, { models: options.models, registry }, ctx);
      try {
        const conversation = await harness.root(ctx, {
          agent: { model: { provider: state.request.providerID, modelId: state.request.modelID } },
        });
        activeAbort = async () => { await conversation.abort(BACKGROUND_CONTEXT).catch(() => {}); };
        const submission = await conversation.submit(
          { type: "input", content: state.request.instruction, requestId: state.messageId },
          ctx,
        );
        const submissionId = String(submission.id);
        const settled = await submission.wait(ctx);
        const latest = await options.journal.read();
        if (latest) state = parsePiDurableTurn(latest);
        if (state.cancellationRequested || state.phase === "cancelling" || signal?.aborted) {
          return terminal(state) ? state : transition(state, { phase: "cancelled", cancellationRequested: true, submissionId });
        }
        if (settled.status !== "done") {
          return transition(state, { phase: "failed", errorCode: "pi_durable_model_failed", submissionId });
        }
        const view = await conversation.context(ctx);
        const assistant = [...view.messages].reverse().find(message => message.role === "assistant");
        if (!assistant || assistant.role !== "assistant") {
          return transition(state, { phase: "failed", errorCode: "pi_durable_empty_response", submissionId });
        }
        if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
          return transition(state, { phase: "failed", errorCode: "pi_durable_model_failed", submissionId });
        }
        if (assistant.provider !== state.request.providerID || assistant.model !== state.request.modelID) {
          return transition(state, { phase: "failed", errorCode: "pi_durable_provider_mismatch", submissionId });
        }
        const text = contentText(assistant.content);
        if (text.length > 100_000) {
          return transition(state, { phase: "failed", errorCode: "pi_durable_response_too_large", submissionId });
        }
        return transition(state, {
          phase: "completed",
          submissionId,
          output: { messageId: state.messageId, text, providerID: assistant.provider, modelID: assistant.model },
        });
      } finally {
        activeAbort = undefined;
        await harness.close(BACKGROUND_CONTEXT).catch(() => {});
      }
    },

    async cancel(): Promise<PiDurableTurn> {
      const stored = await options.journal.read();
      if (!stored) fail("pi_durable_not_prepared");
      const state = parsePiDurableTurn(stored);
      if (terminal(state)) return state;
      if (activeAbort) await activeAbort();
      return transition(state, { phase: "cancelled", cancellationRequested: true });
    },
  };
}

/** Runs a single-turn text completion through a configured Concord agent profile. */
export async function generateModelText(input: {
  provider: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  prompt: string;
  signal?: AbortSignal;
}): Promise<string> {
  const models = await createConfiguredModels({
    provider: input.provider,
    model: input.model,
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
  });
  const ctx = input.signal ? withAbortSignal(input.signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
  try {
    const conversation = await harness.root(ctx, {
      agent: { model: { provider: input.provider, modelId: input.model } },
    });
    const submission = await conversation.submit(
      { type: "input", content: input.prompt, requestId: `msg_${randomBytes(12).toString("hex")}` },
      ctx,
    );
    const settled = await submission.wait(ctx);
    if (settled.status !== "done") throw new Error("model_generation_failed");
    const view = await conversation.context(ctx);
    const assistant = [...view.messages].reverse().find(message => message.role === "assistant");
    if (!assistant || assistant.role !== "assistant" || assistant.stopReason === "error" || assistant.stopReason === "aborted") {
      throw new Error("model_generation_failed");
    }
    const text = contentText(assistant.content).trim();
    if (!text) throw new Error("model_generation_empty");
    return text;
  } finally {
    await harness.close(BACKGROUND_CONTEXT).catch(() => {});
  }
}
