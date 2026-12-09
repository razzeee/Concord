import { randomUUID } from "node:crypto";
import type { ProviderUsageReport } from "@concord/contracts";
import type { ProviderStreams, StreamOptions } from "@earendil-works/pi-ai";

type UsageSink = (report: ProviderUsageReport) => Promise<void>;
function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null)
    return value as Record<string, unknown>;
  return undefined;
}
function tokens(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}
function money(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function reportedCost(usage: Record<string, unknown>, openRouter: boolean) {
  const usd = money(usage.cost_usd);
  if (usd !== null || !openRouter) return usd;
  const cost = money(usage.cost);
  if (cost === null || usage.is_byok === false) return cost;
  if (usage.is_byok !== true) return null;
  const details = record(usage.cost_details);
  const upstream = money(details?.upstream_inference_cost);
  if (upstream !== null) return cost + upstream;
  const input = money(details?.upstream_inference_prompt_cost);
  const output = money(details?.upstream_inference_completions_cost);
  return input !== null && output !== null ? cost + input + output : null;
}

// Keep cumulative reports on one HTTP response. Reading a terminal checkpoint
// doesn't open a stream; a real provider retry gets its own accounting row.
export function withUsageAccounting(
  streams: ProviderStreams,
  save: UsageSink,
): ProviderStreams {
  function observe(options: StreamOptions | undefined): StreamOptions {
    let callId: string;
    let input: number | null = null;
    let output: number | null = null;
    let cacheRead = 0;
    let cacheWrite = 0;
    let cost: number | null = null;
    return {
      ...options,
      async onResponse(response, model) {
        await options?.onResponse?.(response, model);
        callId = randomUUID();
        input = null;
        output = null;
        cost = null;
        cacheRead = 0;
        cacheWrite = 0;
        await save({
          callId,
          provider: model.provider,
          model: model.id,
          inputTokens: null,
          outputTokens: null,
          costUsd: null,
        });
      },
      async onProviderStreamEvent(data, model) {
        await options?.onProviderStreamEvent?.(data, model);
        const event = record(data);
        if (!event) return;
        const anthropic = model.api === "anthropic-messages";
        const choice = Array.isArray(event.choices)
          ? record(event.choices[0])
          : undefined;
        const usage = record(
          event.usage ??
            (anthropic ? record(event.message)?.usage : choice?.usage),
        );
        if (!usage) return;
        input =
          tokens(anthropic ? usage.input_tokens : usage.prompt_tokens) ?? input;
        output =
          tokens(anthropic ? usage.output_tokens : usage.completion_tokens) ??
          output;
        if (anthropic) {
          cacheRead = tokens(usage.cache_read_input_tokens) ?? cacheRead;
          cacheWrite = tokens(usage.cache_creation_input_tokens) ?? cacheWrite;
        }
        cost =
          reportedCost(
            usage,
            model.provider.toLowerCase() === "openrouter" ||
              /\/\/(?:[\w.-]+\.)?openrouter\.ai[:/]/i.test(model.baseUrl),
          ) ?? cost;
        await save({
          callId,
          provider: model.provider,
          model: model.id,
          inputTokens: input === null ? null : input + cacheRead + cacheWrite,
          outputTokens: output,
          costUsd: cost,
        });
      },
    };
  }
  return {
    stream: (model, context, options) =>
      streams.stream(model, context, observe(options)),
    streamSimple: (model, context, options) =>
      streams.streamSimple(model, context, observe(options)),
  };
}
