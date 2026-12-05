import { afterEach, expect, test, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { withProviderStreamTimeouts } from "./provider-stream-timeouts.js";

afterEach(() => vi.useRealTimers());

test.each(["first", "next", "cancel"] as const)(
  "ends the stream on %s even if the provider does not finish",
  async (stage) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let emitEvent!: () => void | Promise<void>;
    let providerSignal: AbortSignal | undefined;
    const open: ProviderStreams["stream"] = (model, _context, options) => {
      providerSignal = options?.signal;
      emitEvent = () => options?.onProviderStreamEvent?.({}, model);
      return createAssistantMessageEventStream();
    };
    const streams = withProviderStreamTimeouts(
      { stream: open, streamSimple: open },
      { firstEventMs: 100, idleMs: 200 },
    );
    const model = {
      api: "openai-completions",
      provider: "local",
      id: "test",
    } as Parameters<typeof open>[0];
    const result = streams
      .streamSimple(model, normalizeContext({ messages: [] }), {
        signal: controller.signal,
      })
      .result();

    if (stage === "next") {
      await emitEvent();
      await vi.advanceTimersByTimeAsync(100);
      expect(providerSignal?.aborted).toBe(false);
    }
    if (stage === "cancel") controller.abort();
    else await vi.advanceTimersByTimeAsync(100);

    const message = await result;
    expect(providerSignal?.aborted).toBe(true);
    expect(message.stopReason).toBe(stage === "cancel" ? "aborted" : "error");
    expect(isRetryableAssistantError(message)).toBe(stage !== "cancel");
    expect(vi.getTimerCount()).toBe(0);
  },
);
