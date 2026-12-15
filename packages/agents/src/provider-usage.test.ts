import { expect, test } from "vitest";
import type { ProviderUsageReport } from "@concord/contracts";
import { createConfiguredModels } from "./pi-durable.js";

async function configured(provider: string) {
  const calls = new Map<string, ProviderUsageReport>();
  const dispatched: (ProviderUsageReport | undefined)[] = [];
  const models = await createConfiguredModels({
    provider,
    model: "test",
    apiKey: "unused",
    recordUsage: async (report) => {
      calls.set(report.callId, report);
    },
  });
  const model = models.getModel(provider, "test")!;
  return {
    calls,
    dispatched,
    async respond(events: Record<string, unknown>[], retryOnce = false) {
      const body = events
        .map(
          (event) =>
            `${event.type ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`,
        )
        .join("");
      await models.completeSimple(
        model,
        { messages: [{ role: "user", content: "test", timestamp: 0 }] },
        {
          maxRetries: 1,
          fetch: async () => {
            dispatched.push([...calls.values()].at(-1));
            if (retryOnce) {
              retryOnce = false;
              return Response.json(
                { error: { message: "Too many requests" } },
                { status: 429, headers: { "retry-after-ms": "1" } },
              );
            }
            return new Response(body, {
              headers: { "content-type": "text/event-stream" },
            });
          },
        },
      );
    },
  };
}

test("keeps unreported OpenRouter usage distinct from zero and counts actual repeat calls", async () => {
  const { calls, respond } = await configured("openrouter");
  const chunk = {
    id: "local-repeatable-id",
    choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }],
  };
  await respond([chunk]);
  await respond(
    [
      chunk,
      {
        ...chunk,
        choices: [],
        usage: {
          prompt_tokens: 8,
          completion_tokens: 0,
          cost: 0,
          is_byok: false,
        },
      },
    ],
    true,
  );
  await respond([
    {
      ...chunk,
      usage: { prompt_tokens: 8, completion_tokens: 2, cost: 0, is_byok: true },
    },
  ]);
  expect([...calls.values()]).toMatchObject([
    { inputTokens: null, outputTokens: null, costUsd: null },
    { inputTokens: null, outputTokens: null, costUsd: null },
    { inputTokens: 8, outputTokens: 0, costUsd: 0 },
    { inputTokens: 8, outputTokens: 2, costUsd: null },
  ]);
});

test("updates one Anthropic call across cumulative deltas and includes cached input once", async () => {
  const { calls, respond, dispatched } = await configured("anthropic");
  await respond([
    {
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        content: [],
        model: "test",
        usage: {
          input_tokens: 10,
          output_tokens: 1,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 4,
        },
      },
    },
    {
      type: "message_delta",
      delta: { stop_reason: null },
      usage: { output_tokens: 3 },
    },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 7 },
    },
    { type: "message_stop" },
  ]);
  expect(dispatched).toMatchObject([
    {
      revision: 0,
      inputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    },
  ]);
  expect([...calls.values()]).toMatchObject([
    {
      callId: dispatched[0]!.callId,
      revision: 3,
      inputTokens: 17,
      outputTokens: 7,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
      costUsd: null,
    },
  ]);
});
