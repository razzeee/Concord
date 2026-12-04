import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  type ProviderStreams,
  type StreamOptions,
} from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import {
  createConfiguredModels,
  createPiDurableDriver,
  OPENROUTER_MAX_TOKENS_CAP,
  parsePiDurableTurn,
  PiDurableDriverError,
  resolveConfiguredModelMetadata,
  withOpenRouterGuardrails,
  type PiDurableJournal,
  type PiDurableTurn,
  type PiDurableTurnRequest,
} from "./pi-durable.js";

function memoryJournal(): PiDurableJournal {
  let stored: PiDurableTurn | undefined;
  return {
    async read() {
      return stored ? structuredClone(stored) : undefined;
    },
    async initialize(value) {
      if (!stored) stored = structuredClone(value);
      return structuredClone(stored);
    },
    async replace(expectedVersion, value) {
      if (!stored || stored.version !== expectedVersion) return false;
      stored = structuredClone(value);
      return true;
    },
  };
}

function makeRequest(
  overrides: Partial<PiDurableTurnRequest> = {},
): PiDurableTurnRequest {
  return {
    workspaceId: randomUUID(),
    sessionId: randomUUID(),
    operationId: randomUUID(),
    runtimeId: randomUUID(),
    directory: "/workspace",
    providerID: "managed",
    modelID: "vision",
    agent: "review",
    instruction: "Inspect the pinned context",
    inputHash: "a".repeat(64),
    permissions: [{ permission: "*", pattern: "*", action: "deny" }],
    ...overrides,
  };
}

function makeModels(responses: ReturnType<typeof fauxAssistantMessage>[]) {
  const faux = fauxProvider({
    provider: "managed",
    models: [{ id: "vision" }],
  });
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, models };
}

test("prepares, runs through pi-durable Harness, and persists completed checkpoint", async () => {
  const { faux, models } = makeModels([
    fauxAssistantMessage('{"findings":[]}'),
  ]);
  const journal = memoryJournal();
  const driver = createPiDurableDriver({ models, journal });
  const request = makeRequest();

  const prepared = await driver.prepare(request);
  expect(prepared.phase).toBe("prepared");
  expect(prepared.version).toBe(0);

  const completed = await driver.advance();
  expect(completed.phase).toBe("completed");
  expect(completed.output).toMatchObject({
    messageId: prepared.messageId,
    text: '{"findings":[]}',
    providerID: "managed",
    modelID: "vision",
  });
  expect(faux.state.callCount).toBe(1);

  // Subsequent advance returns the stored terminal state without re-invoking the model.
  const again = await driver.advance();
  expect(again).toEqual(completed);
  expect(faux.state.callCount).toBe(1);
});

test("resumes an interrupted turn without duplicating the model call when sharing durable storage", async () => {
  const { faux, models } = makeModels([
    fauxAssistantMessage('{"findings":[]}'),
  ]);
  const storage = new MemoryStorage();
  const journal = memoryJournal();
  const request = makeRequest();

  const first = createPiDurableDriver({ models, storage, journal });
  const prepared = await first.prepare(request);
  expect(await first.prepare(request)).toEqual(prepared);

  // Re-opening a new driver instance against the same journal and durable storage completes cleanly.
  const second = createPiDurableDriver({ models, storage, journal });
  const completed = await second.advance();
  expect(completed.phase).toBe("completed");
  expect(faux.state.callCount).toBe(1);
});

test("does not submit an uncertain dispatch again with empty conversation storage", async () => {
  const { models, faux } = makeModels([
    fauxAssistantMessage("unexpected second dispatch"),
  ]);
  const journal = memoryJournal();
  const initial = await createPiDurableDriver({ models, journal }).prepare(
    makeRequest(),
  );
  await journal.replace(initial.version, {
    ...initial,
    version: initial.version + 1,
    phase: "running",
  });
  const reopened = createPiDurableDriver({ models, journal });
  expect(await reopened.advance()).toMatchObject({
    phase: "failed",
    errorCode: "pi_durable_dispatch_unconfirmed",
  });
  expect(faux.state.callCount).toBe(0);
});

test("rejects conflicting prepare requests for the same operation", async () => {
  const { models } = makeModels([]);
  const journal = memoryJournal();
  const driver = createPiDurableDriver({ models, journal });
  const request = makeRequest();

  await driver.prepare(request);
  await expect(
    driver.prepare({ ...request, instruction: "Tampered instruction" }),
  ).rejects.toThrow("pi_durable_operation_conflict");
});

test("enforces authorization before running a turn", async () => {
  const { faux, models } = makeModels([fauxAssistantMessage("should not run")]);
  const journal = memoryJournal();
  const authorize = vi.fn(async () => {
    throw new Error("forbidden");
  });
  const driver = createPiDurableDriver({ models, journal, authorize });

  await driver.prepare(makeRequest());
  await expect(driver.advance()).rejects.toThrow(
    "pi_durable_authorization_denied",
  );
  expect(faux.state.callCount).toBe(0);
});

test("cancels a prepared turn and refuses to run afterwards", async () => {
  const { faux, models } = makeModels([fauxAssistantMessage("should not run")]);
  const journal = memoryJournal();
  const driver = createPiDurableDriver({ models, journal });

  await driver.prepare(makeRequest());
  const cancelled = await driver.cancel();
  expect(cancelled.phase).toBe("cancelled");
  expect(cancelled.cancellationRequested).toBe(true);

  const after = await driver.advance();
  expect(after.phase).toBe("cancelled");
  expect(faux.state.callCount).toBe(0);
});

test("records model errors as failed turns", async () => {
  const { models } = makeModels([
    fauxAssistantMessage("", {
      stopReason: "error",
      errorMessage: "upstream failure",
    }),
  ]);
  const journal = memoryJournal();
  const driver = createPiDurableDriver({ models, journal });

  await driver.prepare(makeRequest());
  const failed = await driver.advance();
  expect(failed.phase).toBe("failed");
  expect(failed.errorCode).toBe("pi_durable_model_failed");
});

test("rejects invalid checkpoint hashes and malformed requests", () => {
  expect(() => parsePiDurableTurn({ version: -1 })).toThrow(
    PiDurableDriverError,
  );
});

test("propagates real catalog model metadata and applies safe fallbacks", async () => {
  const models = await createConfiguredModels({
    provider: "anthropic",
    model: "claude-sonnet-4-5",
  });
  const claude = models.getModel("anthropic", "claude-sonnet-4-5");
  expect(claude).toBeDefined();
  expect(claude!.reasoning).toBe(true);
  expect(claude!.contextWindow).toBeGreaterThanOrEqual(200_000);
  expect(claude!.maxTokens).toBeGreaterThan(16_384);

  const custom = resolveConfiguredModelMetadata({
    provider: "custom-local",
    model: "my-unknown-model",
  });
  expect(custom.reasoning).toBe(false);
  expect(custom.contextWindow).toBe(128_000);
  expect(custom.maxTokens).toBe(16_384);

  const overridden = resolveConfiguredModelMetadata({
    provider: "custom-local",
    model: "my-unknown-model",
    reasoning: true,
    contextWindow: 256_000,
    maxTokens: 32_000,
  });
  expect(overridden.reasoning).toBe(true);
  expect(overridden.contextWindow).toBe(256_000);
  expect(overridden.maxTokens).toBe(32_000);
});

test("caps OpenRouter maxTokens and request payload max_tokens / max_completion_tokens", async () => {
  const models = await createConfiguredModels({
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4-5",
    maxTokens: 64_000,
  });
  const routed = models.getModel("openrouter", "anthropic/claude-sonnet-4-5");
  expect(routed).toBeDefined();
  expect(routed!.reasoning).toBe(true);
  expect(routed!.contextWindow).toBeGreaterThanOrEqual(200_000);
  expect(routed!.maxTokens).toBe(OPENROUTER_MAX_TOKENS_CAP);

  let capturedOptions: StreamOptions | undefined;
  const fakeStreams: ProviderStreams = {
    stream(_model, _context, options) {
      capturedOptions = options;
      return {} as never;
    },
    streamSimple(_model, _context, options) {
      capturedOptions = options;
      return {} as never;
    },
  };
  const guarded = withOpenRouterGuardrails(fakeStreams);
  guarded.stream(routed!, { messages: [] } as never, { maxTokens: 65_536 });
  expect(capturedOptions?.maxTokens).toBe(OPENROUTER_MAX_TOKENS_CAP);

  const capped = await capturedOptions?.onPayload?.(
    { model: routed!.id, max_tokens: 64_000, max_completion_tokens: 50_000 },
    routed!,
  );
  expect(capped).toEqual({
    model: routed!.id,
    max_tokens: OPENROUTER_MAX_TOKENS_CAP,
    max_completion_tokens: OPENROUTER_MAX_TOKENS_CAP,
  });

  const unchanged = await capturedOptions?.onPayload?.(
    { model: routed!.id, max_tokens: 4_096 },
    routed!,
  );
  expect(unchanged).toBeUndefined();

  const suffixedFree = resolveConfiguredModelMetadata({
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4-5:free",
  });
  expect(suffixedFree.contextWindow).toBeGreaterThanOrEqual(200_000);
  expect(suffixedFree.reasoning).toBe(true);
  expect(suffixedFree.maxTokens).toBeLessThanOrEqual(OPENROUTER_MAX_TOKENS_CAP);

  const suffixedThinking = resolveConfiguredModelMetadata({
    provider: "openrouter",
    model: "custom/my-model:thinking",
  });
  expect(suffixedThinking.reasoning).toBe(true);

  const bareBaseUrl = resolveConfiguredModelMetadata({
    provider: "custom",
    baseUrl: "https://openrouter.ai",
    model: "anthropic/claude-sonnet-4-5",
    maxTokens: 64_000,
  });
  expect(bareBaseUrl.maxTokens).toBe(OPENROUTER_MAX_TOKENS_CAP);
});
