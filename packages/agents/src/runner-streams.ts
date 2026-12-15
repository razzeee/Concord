import {
  contentText,
  createAssistantMessageEventStream,
  type AssistantMessage,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import type { runnerTurnSchema } from "@concord/contracts";

export type RunnerCompletion = (
  messages: ReturnType<typeof runnerTurnSchema.parse>["messages"],
  signal: AbortSignal,
) => Promise<string>;

export function runnerStreams(complete: RunnerCompletion): ProviderStreams {
  const stream: ProviderStreams["stream"] = (model, context, options) => {
    const output = createAssistantMessageEventStream();
    const empty = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const partial: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: [],
      timestamp: Date.now(),
      stopReason: "pending",
      usage: { ...empty, totalTokens: 0, cost: { ...empty, total: 0 } },
    };
    const messages = context.messages.flatMap(({ role, content }) =>
      role === "user" || role === "assistant"
        ? [{ role, content: contentText(content) }]
        : [],
    );
    void complete(messages, options?.signal ?? AbortSignal.timeout(90000)).then(
      (text) => {
        output.push({ type: "start", partial });
        const block = { type: "text" as const, text: "" };
        partial.content.push(block);
        output.push({ type: "text_start", partial, contentIndex: 0 });
        block.text = text;
        output.push({
          type: "text_delta",
          partial,
          contentIndex: 0,
          delta: text,
        });
        output.push({
          type: "text_end",
          partial,
          contentIndex: 0,
          content: text,
        });
        output.push({
          type: "done",
          reason: "stop",
          message: { ...partial, stopReason: "stop" },
        });
      },
      () =>
        output.push({
          type: "error",
          reason: "error",
          error: {
            ...partial,
            stopReason: "error",
            errorMessage:
              "Personal runner unavailable. Check access and the model on the original device.",
          },
        }),
    );
    return output;
  };
  return { stream, streamSimple: stream };
}
