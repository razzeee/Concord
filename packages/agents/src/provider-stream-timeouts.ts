import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Model,
  type Api,
  type ProviderStreams,
  type StreamOptions,
} from "@earendil-works/pi-ai";

export function withProviderStreamTimeouts(
  streams: ProviderStreams,
  { firstEventMs = 120_000, idleMs = 90_000 } = {},
): ProviderStreams {
  function openTimedStream<T extends StreamOptions>(
    model: Model<Api>,
    open: (options: T) => ReturnType<ProviderStreams["stream"]>,
    options?: T,
  ) {
    const timeout = new AbortController();
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeout.signal])
      : timeout.signal;
    const output = createAssistantMessageEventStream();
    const emptyCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let partial: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: [],
      usage: { ...emptyCost, totalTokens: 0, cost: { ...emptyCost, total: 0 } },
      stopReason: "pending",
      timestamp: Date.now(),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    function arm(ms: number, message: string) {
      clearTimeout(timer);
      if (!finished && !signal.aborted) {
        timer = setTimeout(() => timeout.abort(new Error(message)), ms);
        timer.unref();
      }
    }

    function finish() {
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      output.end();
    }

    function abort() {
      // Pi retries errors with a timeout message and treats aborted streams as cancellations.
      const reason = options?.signal?.aborted ? "aborted" : "error";
      output.push({
        type: "error",
        reason,
        error: {
          ...partial,
          content: structuredClone(partial.content),
          stopReason: reason,
          errorMessage:
            reason === "error"
              ? timeout.signal.reason.message
              : "Request was aborted",
        },
      });
      finish();
    }

    if (signal.aborted) {
      abort();
      return output;
    }

    const provider = open({
      ...options,
      signal,
      async onProviderStreamEvent(data, model) {
        arm(idleMs, "Provider stream timeout waiting for its next event");
        await options?.onProviderStreamEvent?.(data, model);
      },
    } as T);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    if (timer === undefined) {
      arm(firstEventMs, "Provider stream timeout waiting for its first event");
    }
    void (async () => {
      try {
        for await (const event of provider) {
          if (finished) return;
          output.push(event);
          if (event.type === "done" || event.type === "error") {
            return;
          }
          partial = event.partial;
        }
        output.end(await provider.result());
      } finally {
        finish();
      }
    })();
    return output;
  }

  return {
    ...streams,
    stream: (model, context, options) =>
      openTimedStream(
        model,
        (timed) => streams.stream(model, context, timed),
        options,
      ),
    streamSimple: (model, context, options) =>
      openTimedStream(
        model,
        (timed) => streams.streamSimple(model, context, timed),
        options,
      ),
  };
}
