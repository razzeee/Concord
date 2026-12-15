import { createHash, randomBytes } from "node:crypto";
import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  createProvider,
  envApiKeyAuth,
  InMemoryCredentialStore,
  type Api,
  type Model,
  type Models,
  type ProviderStreams,
  type StreamOptions,
} from "@earendil-works/pi-ai";
import * as anthropicApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiCompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import {
  getBuiltinModels,
  getBuiltinProviders,
  type BuiltinProvider,
} from "@earendil-works/pi-ai/providers/all";
import {
  createRegistry,
  Harness,
  MemoryStorage,
  type RegistryReader,
  type Storage,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ProviderUsageReport } from "@concord/contracts";
import { withUsageAccounting } from "./provider-usage.js";
import { withProviderStreamTimeouts } from "./provider-stream-timeouts.js";
import { runnerStreams, type RunnerCompletion } from "./runner-streams.js";
export { createModels };

export const OPENROUTER_MAX_TOKENS_CAP = 32_768;
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const DEFAULT_MODEL_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export interface ConfiguredModel {
  runnerCompletion?: RunnerCompletion;
  provider: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  reasoning?: boolean;
  input?: Model<Api>["input"];
  cost?: Model<Api>["cost"];
  contextWindow?: number;
  maxTokens?: number;
  recordUsage?: (
    report: ProviderUsageReport,
    actorId?: string,
  ) => Promise<void>;
}

export interface ResolvedConfiguredModelMetadata {
  name: string;
  reasoning: boolean;
  input: Model<Api>["input"];
  cost: Model<Api>["cost"];
  contextWindow: number;
  maxTokens: number;
  matchedApi?: Api | undefined;
  compat?: Model<Api>["compat"];
}

export function isOpenRouterProvider(
  provider: string,
  baseUrl?: string | null,
): boolean {
  return (
    provider.toLowerCase() === "openrouter" ||
    (typeof baseUrl === "string" &&
      /\/\/(?:[\w.-]+\.)?openrouter\.ai(?:[:/]|$)/i.test(baseUrl))
  );
}

let builtinCatalogByProvider: Map<string, readonly Model<Api>[]> | undefined;

function getBuiltinCatalog(): Map<string, readonly Model<Api>[]> {
  if (!builtinCatalogByProvider) {
    builtinCatalogByProvider = new Map();
    for (const provider of getBuiltinProviders()) {
      builtinCatalogByProvider.set(
        provider.toLowerCase(),
        getBuiltinModels(provider as BuiltinProvider),
      );
    }
  }
  return builtinCatalogByProvider;
}

function findModelInList(
  models: readonly Model<Api>[] | undefined,
  modelId: string,
): Model<Api> | undefined {
  if (!models) return undefined;
  const exact = models.find((m) => m.id === modelId);
  if (exact) return exact;
  const lower = modelId.toLowerCase();
  return models.find((m) => m.id.toLowerCase() === lower);
}

const PREFERRED_BUILTIN_PROVIDERS = [
  "anthropic",
  "openai",
  "openrouter",
  "google",
] as const;
const PREFERRED_BUILTIN_PROVIDER_SET = new Set<string>(
  PREFERRED_BUILTIN_PROVIDERS,
);

function stripModelVariantSuffix(modelId: string): {
  baseId: string;
  suffix?: string;
} {
  const colonIdx = modelId.lastIndexOf(":");
  if (colonIdx <= 0 || colonIdx === modelId.length - 1) {
    return { baseId: modelId };
  }
  return {
    baseId: modelId.slice(0, colonIdx),
    suffix: modelId.slice(colonIdx + 1).toLowerCase(),
  };
}

function findBuiltinModelById(
  provider: string,
  modelId: string,
  baseUrl?: string | null,
): Model<Api> | undefined {
  const catalog = getBuiltinCatalog();
  const normalizedProvider = provider.toLowerCase();

  const direct = findModelInList(catalog.get(normalizedProvider), modelId);
  if (direct) return direct;

  if (isOpenRouterProvider(provider, baseUrl) || modelId.includes("/")) {
    const fromOpenRouter = findModelInList(catalog.get("openrouter"), modelId);
    if (fromOpenRouter) return fromOpenRouter;

    const slashIdx = modelId.indexOf("/");
    if (slashIdx > 0) {
      const vendor = modelId.slice(0, slashIdx).toLowerCase();
      const bareId = modelId.slice(slashIdx + 1);
      const fromVendor = findBuiltinModelById(vendor, bareId);
      if (fromVendor) return fromVendor;
    }
  }

  for (const preferred of PREFERRED_BUILTIN_PROVIDERS) {
    const match = findModelInList(catalog.get(preferred), modelId);
    if (match) return match;
  }

  for (const [key, list] of catalog) {
    if (key === normalizedProvider || PREFERRED_BUILTIN_PROVIDER_SET.has(key)) {
      continue;
    }
    const match = findModelInList(list, modelId);
    if (match) return match;
  }
  return undefined;
}

function findBuiltinModel(
  provider: string,
  modelId: string,
  baseUrl?: string | null,
): Model<Api> | undefined {
  const exact = findBuiltinModelById(provider, modelId, baseUrl);
  if (exact) return exact;

  const { baseId } = stripModelVariantSuffix(modelId);
  if (baseId !== modelId) {
    return findBuiltinModelById(provider, baseId, baseUrl);
  }
  return undefined;
}

export function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

export function resolveConfiguredModelMetadata(
  config: ConfiguredModel,
): ResolvedConfiguredModelMetadata {
  const matched = findBuiltinModel(
    config.provider,
    config.model,
    config.baseUrl,
  );
  const { suffix } = stripModelVariantSuffix(config.model);
  const contextWindow =
    positiveInt(config.contextWindow) ??
    positiveInt(matched?.contextWindow) ??
    DEFAULT_CONTEXT_WINDOW;
  const rawMaxTokens =
    positiveInt(config.maxTokens) ??
    positiveInt(matched?.maxTokens) ??
    DEFAULT_MAX_TOKENS;
  const cappedMaxTokens = isOpenRouterProvider(config.provider, config.baseUrl)
    ? Math.min(rawMaxTokens, OPENROUTER_MAX_TOKENS_CAP)
    : rawMaxTokens;
  const maxTokens = Math.min(cappedMaxTokens, contextWindow);

  return {
    name: matched?.name ?? config.model,
    reasoning:
      config.reasoning ??
      (suffix === "thinking" ? true : (matched?.reasoning ?? false)),
    input: config.input
      ? [...config.input]
      : matched?.input
        ? [...matched.input]
        : ["text", "image"],
    cost: config.cost
      ? { ...config.cost }
      : matched?.cost
        ? { ...matched.cost }
        : { ...DEFAULT_MODEL_COST },
    contextWindow,
    maxTokens,
    matchedApi: matched?.api,
    compat: matched?.compat,
  };
}

function capOpenRouterPayload(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    return payload;
  const record = payload as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  for (const field of ["max_tokens", "max_completion_tokens"] as const) {
    const value = record[field];
    if (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value > OPENROUTER_MAX_TOKENS_CAP
    ) {
      next ??= { ...record };
      next[field] = OPENROUTER_MAX_TOKENS_CAP;
    }
  }
  return next ?? payload;
}

export function withOpenRouterGuardrails(
  streams: ProviderStreams,
): ProviderStreams {
  function guardOptions<T extends StreamOptions | undefined>(options: T): T {
    const maxTokens =
      typeof options?.maxTokens === "number" &&
      Number.isFinite(options.maxTokens)
        ? Math.min(options.maxTokens, OPENROUTER_MAX_TOKENS_CAP)
        : options?.maxTokens;
    const upstreamOnPayload = options?.onPayload;
    return {
      ...options,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      async onPayload(payload, model) {
        const afterUpstream = upstreamOnPayload
          ? await upstreamOnPayload(payload, model)
          : undefined;
        const effective = afterUpstream !== undefined ? afterUpstream : payload;
        const capped = capOpenRouterPayload(effective);
        if (capped !== payload) return capped;
        return afterUpstream;
      },
    } as T;
  }

  return {
    ...streams,
    stream: (model, context, options) =>
      streams.stream(model, context, guardOptions(options)),
    streamSimple: (model, context, options) =>
      streams.streamSimple(model, context, guardOptions(options)),
  };
}

export async function registerConfiguredModel(
  models: ReturnType<typeof createModels>,
  credentials: InMemoryCredentialStore,
  config: ConfiguredModel,
): Promise<void> {
  const providerId = config.provider.trim();
  const modelId = config.model.trim();
  if (!providerId || !modelId) {
    throw new Error("Both provider and model must be non-empty");
  }
  const isAnthropic = providerId.toLowerCase() === "anthropic";
  const defaultBaseUrl = isAnthropic
    ? "https://api.anthropic.com"
    : providerId.toLowerCase() === "openrouter"
      ? "https://openrouter.ai/api/v1"
      : "https://api.openai.com/v1";
  const baseUrl = config.baseUrl ?? defaultBaseUrl;
  const api = isAnthropic
    ? ("anthropic-messages" as const)
    : ("openai-completions" as const);
  const baseStreams: ProviderStreams = isAnthropic
    ? anthropicApi
    : openaiCompletionsApi;
  const guardedStreams = isOpenRouterProvider(providerId, baseUrl)
    ? withOpenRouterGuardrails(baseStreams)
    : baseStreams;
  const accountedStreams = config.recordUsage
    ? withUsageAccounting(guardedStreams, config.recordUsage)
    : guardedStreams;
  const effectiveStreams = withProviderStreamTimeouts(
    config.runnerCompletion
      ? runnerStreams(config.runnerCompletion)
      : accountedStreams,
  );
  const metadata = resolveConfiguredModelMetadata({
    ...config,
    provider: providerId,
    model: modelId,
    baseUrl,
  });

  if (config.apiKey) {
    await credentials.modify(providerId, async () => ({
      type: "api_key",
      key: config.apiKey!,
    }));
  }
  // Keep previously registered models for this provider so switching models
  // mid-thread does not invalidate an in-flight turn's model lookup.
  const existingModels = models
    .getModels(providerId)
    .filter((existing) => existing.id !== modelId);
  const provider = createProvider({
    id: providerId,
    baseUrl,
    auth: config.apiKey
      ? { apiKey: envApiKeyAuth(providerId, []) }
      : {
          apiKey: {
            name: providerId,
            async resolve() {
              return { auth: {} };
            },
          },
        },
    api: { [api]: effectiveStreams },
    models: [
      ...existingModels,
      {
        id: modelId,
        name: metadata.name,
        api,
        provider: providerId,
        baseUrl,
        reasoning: metadata.reasoning,
        input: metadata.input,
        cost: metadata.cost,
        contextWindow: metadata.contextWindow,
        maxTokens: metadata.maxTokens,
        ...(metadata.matchedApi === api && metadata.compat
          ? { compat: metadata.compat as never }
          : {}),
      },
    ],
  });
  models.setProvider(provider);
}

export async function createConfiguredModelsWithStore(
  config: ConfiguredModel,
): Promise<{
  models: ReturnType<typeof createModels>;
  credentials: InMemoryCredentialStore;
}> {
  const credentials = new InMemoryCredentialStore();
  const models = createModels({ credentials });
  await registerConfiguredModel(models, credentials, config);
  return { models, credentials };
}

export async function createConfiguredModels(
  config: ConfiguredModel,
): Promise<Models> {
  const { models } = await createConfiguredModelsWithStore(config);
  return models;
}

export const piDurableVersion = "1.8.0";
export const piDurableAdapterName = `pi-durable-${piDurableVersion}`;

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
  phase:
    | "prepared"
    | "running"
    | "completed"
    | "failed"
    | "cancelling"
    | "cancelled";
  output?: {
    messageId: string;
    text: string;
    providerID: string;
    modelID: string;
  };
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
  constructor(public readonly code: string) {
    super(code);
  }
}

const fail = (code: string): never => {
  throw new PiDurableDriverError(code);
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const terminal = (state: PiDurableTurn) =>
  ["completed", "failed", "cancelled"].includes(state.phase);

function computeRequestHash(request: PiDurableTurnRequest): string {
  return createHash("sha256").update(JSON.stringify({ request })).digest("hex");
}

function normalizedRequest(input: PiDurableTurnRequest): PiDurableTurnRequest {
  if (
    ![
      input.workspaceId,
      input.sessionId,
      input.operationId,
      input.runtimeId,
    ].every((value) => uuid.test(value)) ||
    !/^[a-f0-9]{64}$/.test(input.inputHash) ||
    !input.directory.startsWith("/") ||
    input.directory.includes("\0") ||
    [input.providerID, input.modelID, input.agent, input.instruction].some(
      (value) => typeof value !== "string" || !value.trim(),
    ) ||
    input.instruction.length > 200_000 ||
    input.permissions.length > 100
  ) {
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
    permissions: input.permissions.map((rule) => {
      if (
        !rule.permission ||
        !rule.pattern ||
        !["allow", "deny", "ask"].includes(rule.action)
      )
        fail("pi_durable_invalid_request");
      return {
        permission: rule.permission,
        pattern: rule.pattern,
        action: rule.action,
      };
    }),
  };
}

export function parsePiDurableTurn(value: unknown): PiDurableTurn {
  try {
    const state = value as PiDurableTurn;
    const request = normalizedRequest(state.request);
    if (
      !Number.isSafeInteger(state.version) ||
      state.version < 0 ||
      (state.cancellationRequested !== undefined &&
        typeof state.cancellationRequested !== "boolean") ||
      !/^msg_[a-zA-Z0-9]+$/.test(state.messageId) ||
      ![
        "prepared",
        "running",
        "completed",
        "failed",
        "cancelling",
        "cancelled",
      ].includes(state.phase) ||
      state.requestHash !== computeRequestHash(request) ||
      (state.submissionId !== undefined &&
        typeof state.submissionId !== "string") ||
      (state.phase === "completed" &&
        (!state.output ||
          typeof state.output.text !== "string" ||
          state.output.text.length > 100_000 ||
          state.output.providerID !== request.providerID ||
          state.output.modelID !== request.modelID))
    ) {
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
export function createPiDurableDriver<
  Tool extends ToolRegistration = ToolRegistration,
>(options: {
  models: Models | (() => Models);
  storage?: Storage;
  registry?: RegistryReader<Tool>;
  journal: PiDurableJournal;
  authorize?: (request: PiDurableTurnRequest) => Promise<void>;
}): PiDurableDriver {
  const storage = options.storage ?? new MemoryStorage();
  const registry = (options.registry ??
    createRegistry()) as RegistryReader<Tool>;
  let activeAbort: (() => Promise<void>) | undefined;

  async function transition(
    current: PiDurableTurn,
    patch: Partial<PiDurableTurn>,
  ): Promise<PiDurableTurn> {
    const next = parsePiDurableTurn({
      ...current,
      ...patch,
      version: current.version + 1,
    });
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
        if (parsed.requestHash !== requestHash)
          fail("pi_durable_operation_conflict");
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
      if (parsed.requestHash !== requestHash)
        fail("pi_durable_operation_conflict");
      return parsed;
    },

    async advance(signal?: AbortSignal): Promise<PiDurableTurn> {
      const stored = await options.journal.read();
      if (!stored) fail("pi_durable_not_prepared");
      let state = parsePiDurableTurn(stored);
      if (terminal(state)) return state;
      if (state.cancellationRequested || state.phase === "cancelling") {
        return transition(state, {
          phase: "cancelled",
          cancellationRequested: true,
        });
      }
      if (options.authorize) {
        try {
          await options.authorize(state.request);
        } catch {
          fail("pi_durable_authorization_denied");
        }
      }
      // The journal identifies a dispatch but cannot tell whether the provider
      // received it. Without the original conversation, do not submit it again.
      if (state.phase === "running" && !options.storage) {
        return transition(state, {
          phase: "failed",
          errorCode: "pi_durable_dispatch_unconfirmed",
        });
      }
      if (state.phase === "prepared") {
        state = await transition(state, { phase: "running" });
      }
      const ctx = signal
        ? withAbortSignal(signal, BACKGROUND_CONTEXT)
        : BACKGROUND_CONTEXT;
      const harness = await Harness.open(
        storage,
        { models: options.models, registry },
        ctx,
      );
      try {
        const conversation = await harness.root(ctx, {
          agent: {
            model: {
              provider: state.request.providerID,
              modelId: state.request.modelID,
            },
          },
        });
        activeAbort = async () => {
          await conversation.abort(BACKGROUND_CONTEXT).catch(() => {});
        };
        const submission = await conversation.submit(
          {
            type: "input",
            content: state.request.instruction,
            requestId: state.messageId,
          },
          ctx,
        );
        const submissionId = String(submission.id);
        const settled = await submission.wait(ctx);
        const latest = await options.journal.read();
        if (latest) state = parsePiDurableTurn(latest);
        if (
          state.cancellationRequested ||
          state.phase === "cancelling" ||
          signal?.aborted
        ) {
          return terminal(state)
            ? state
            : transition(state, {
                phase: "cancelled",
                cancellationRequested: true,
                submissionId,
              });
        }
        if (settled.status !== "done") {
          return transition(state, {
            phase: "failed",
            errorCode: "pi_durable_model_failed",
            submissionId,
          });
        }
        const view = await conversation.context(ctx);
        const assistant = [...view.messages]
          .reverse()
          .find((message) => message.role === "assistant");
        if (!assistant || assistant.role !== "assistant") {
          return transition(state, {
            phase: "failed",
            errorCode: "pi_durable_empty_response",
            submissionId,
          });
        }
        if (
          assistant.stopReason === "error" ||
          assistant.stopReason === "aborted"
        ) {
          return transition(state, {
            phase: "failed",
            errorCode: "pi_durable_model_failed",
            submissionId,
          });
        }
        if (
          assistant.provider !== state.request.providerID ||
          assistant.model !== state.request.modelID
        ) {
          return transition(state, {
            phase: "failed",
            errorCode: "pi_durable_provider_mismatch",
            submissionId,
          });
        }
        const text = contentText(assistant.content);
        if (text.length > 100_000) {
          return transition(state, {
            phase: "failed",
            errorCode: "pi_durable_response_too_large",
            submissionId,
          });
        }
        return transition(state, {
          phase: "completed",
          submissionId,
          output: {
            messageId: state.messageId,
            text,
            providerID: assistant.provider,
            modelID: assistant.model,
          },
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
      return transition(state, {
        phase: "cancelled",
        cancellationRequested: true,
      });
    },
  };
}

/** Runs a single-turn text completion through a configured Concord agent profile. */
export async function generateModelText(
  input: ConfiguredModel & {
    prompt: string;
    signal?: AbortSignal;
  },
): Promise<string> {
  const models = await createConfiguredModels(input);
  const ctx = input.signal
    ? withAbortSignal(input.signal, BACKGROUND_CONTEXT)
    : BACKGROUND_CONTEXT;
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry: createRegistry() },
    ctx,
  );
  try {
    const conversation = await harness.root(ctx, {
      agent: { model: { provider: input.provider, modelId: input.model } },
    });
    const submission = await conversation.submit(
      {
        type: "input",
        content: input.prompt,
        requestId: `msg_${randomBytes(12).toString("hex")}`,
      },
      ctx,
    );
    const settled = await submission.wait(ctx);
    if (settled.status !== "done") throw new Error("model_generation_failed");
    const view = await conversation.context(ctx);
    const assistant = [...view.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    if (
      !assistant ||
      assistant.role !== "assistant" ||
      assistant.stopReason === "error" ||
      assistant.stopReason === "aborted"
    ) {
      throw new Error("model_generation_failed");
    }
    const text = contentText(assistant.content).trim();
    if (!text) throw new Error("model_generation_empty");
    return text;
  } finally {
    await harness.close(BACKGROUND_CONTEXT).catch(() => {});
  }
}
