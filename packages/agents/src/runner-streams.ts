import {
  contentText,
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import {
  questionResponseSchema,
  type RunnerQuestion,
  type runnerTurnSchema,
  type QuestionResponse,
} from "@concord/contracts";
export type RunnerReply =
  string | { id: string; questions: RunnerQuestion["questions"] };

export type RunnerCompletion = (
  messages: ReturnType<typeof runnerTurnSchema.parse>["messages"],
  signal: AbortSignal,
  answered?: {
    id: string;
    response: QuestionResponse;
    messages: Context["messages"];
  },
) => Promise<RunnerReply>;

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
    const last = context.messages.at(-1);
    const answered =
      last?.role === "toolResult" && last.toolName === "question"
        ? {
            id: last.toolCallId,
            messages: context.messages.filter(
              (message) => message.role !== "system",
            ),
            response: questionResponseSchema.parse(
              JSON.parse(contentText(last.content)),
            ),
          }
        : undefined;
    void complete(
      messages,
      options?.signal ?? AbortSignal.timeout(90000),
      answered,
    ).then(
      (text) => {
        output.push({ type: "start", partial });
        if (typeof text !== "string") {
          const toolCall = {
            type: "toolCall" as const,
            id: text.id,
            name: "question",
            arguments: JSON.parse(
              JSON.stringify({ questions: text.questions }),
            ),
          };
          partial.content.push(toolCall);
          output.push({ type: "toolcall_start", partial, contentIndex: 0 });
          output.push({
            type: "toolcall_end",
            partial,
            contentIndex: 0,
            toolCall,
          });
          output.push({
            type: "done",
            reason: "toolUse",
            message: { ...partial, stopReason: "toolUse" },
          });
          return;
        }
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
