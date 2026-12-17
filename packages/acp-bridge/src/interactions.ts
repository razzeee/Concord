import type {
  CreateElicitationRequest,
  ElicitationPropertySchema,
  RequestPermissionOutcome,
  RequestPermissionRequest,
} from "@agentclientprotocol/sdk";
import { questionOptionValue } from "@concord/contracts";
import { z } from "zod";
import type {
  CommandReviewInput,
  WorkbenchCommandReceipt,
  WorkbenchPendingQuestion,
  WorkbenchPendingQuestionItem,
  WorkbenchQuestionResponse,
} from "./concord-client.js";
import { stripWorktreePaths, type PathSanitizeContext } from "./paths.js";

export function buildElicitationParams(
  sessionId: string,
  pending: WorkbenchPendingQuestion,
): CreateElicitationRequest {
  const properties: Record<string, ElicitationPropertySchema> = {};
  const required: string[] = [];
  const messageLines: string[] = [];

  for (const q of pending.questions) {
    const title = q.header?.trim() || q.id;
    messageLines.push(`${title}: ${q.question}`);
    const options = q.options ?? [];

    if (options.length === 0 && q.allowCustomAnswer) {
      properties[q.id] = {
        type: "string",
        title,
        description: q.question,
      };
      required.push(q.id);
      continue;
    }

    const choice = {
      type: "string" as const,
      enum: options.map(questionOptionValue),
      oneOf: options.map((opt) => ({
        const: questionOptionValue(opt),
        title: opt.label,
        ...(opt.description ? { description: opt.description } : {}),
      })),
    };
    properties[q.id] = q.multiSelect
      ? {
          type: "array",
          title,
          description: q.question,
          minItems: q.allowCustomAnswer ? 0 : 1,
          uniqueItems: true,
          items: choice,
        }
      : { ...choice, title, description: q.question };

    if (q.allowCustomAnswer) {
      properties[`${q.id}__custom`] = {
        type: "string",
        title: `${title} (Custom)`,
        description: "Optional custom answer",
      };
    } else {
      required.push(q.id);
    }
  }

  return {
    sessionId,
    mode: "form",
    message: messageLines.join("\n"),
    requestedSchema: {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
    },
  };
}

function parseSingleQuestionAnswer(
  q: WorkbenchPendingQuestionItem,
  content: Record<string, unknown>,
): { id: string; values: string[]; custom?: string } {
  const options = q.options ?? [];
  const validValues = new Set(options.map(questionOptionValue));
  const raw = content[q.id];
  const rawCustom = content[`${q.id}__custom`];

  let custom = typeof rawCustom === "string" ? rawCustom.trim() : "";

  if (options.length === 0 && q.allowCustomAnswer) {
    const text =
      typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : custom;
    return {
      id: q.id,
      values: [],
      ...(text ? { custom: text } : {}),
    };
  }

  const values: string[] = [];
  for (const entry of Array.isArray(raw) ? raw : [raw]) {
    if (typeof entry !== "string") continue;
    const value = entry.trim();
    if (!value) continue;
    if (validValues.has(value)) values.push(value);
    else if (q.allowCustomAnswer && !custom) custom = value;
  }

  return {
    id: q.id,
    values,
    ...(custom ? { custom } : {}),
  };
}

const acceptedForm = z.object({
  action: z.literal("accept"),
  content: z.record(z.string(), z.unknown()),
});

export function parseElicitationResult(
  pending: WorkbenchPendingQuestion,
  result: unknown,
): WorkbenchQuestionResponse {
  const parsed = acceptedForm.safeParse(result);
  if (!parsed.success) return { kind: "dismissed" };
  const answers = pending.questions.map((q) =>
    parseSingleQuestionAnswer(q, parsed.data.content),
  );
  return { kind: "answered", answers };
}

const QUESTION_DISMISS_OPTION_ID = "__concord_dismiss__";

export function isSingleChoiceQuestion(
  pending: WorkbenchPendingQuestion,
): boolean {
  if (pending.questions.length !== 1) return false;
  const q = pending.questions[0]!;
  return !q.multiSelect && !q.allowCustomAnswer && (q.options?.length ?? 0) > 0;
}

export function buildSingleChoicePermissionParams(
  sessionId: string,
  pending: WorkbenchPendingQuestion,
): RequestPermissionRequest {
  const q = pending.questions[0]!;
  const options = q.options ?? [];
  const title = q.header ? `${q.header}: ${q.question}` : q.question;
  return {
    sessionId,
    toolCall: {
      toolCallId: `question:${pending.taskId}`,
      title,
      kind: "other",
      status: "pending",
      rawInput: {
        question: q.question,
        options,
      },
    },
    options: [
      ...options.map((opt) => ({
        optionId: questionOptionValue(opt),
        name: opt.label,
        kind: "allow_once" as const,
      })),
      {
        optionId: QUESTION_DISMISS_OPTION_ID,
        name: "Dismiss",
        kind: "reject_once",
      },
    ],
  };
}

const selection = z.object({
  outcome: z.literal("selected"),
  optionId: z.string().min(1),
});
const permission = z.union([
  z.object({ outcome: selection }).transform(({ outcome }) => outcome),
  selection,
]);

export function parsePermissionOutcome(
  result: unknown,
): RequestPermissionOutcome {
  return permission.safeParse(result).data ?? { outcome: "cancelled" };
}

export function parseSingleChoicePermissionResult(
  pending: WorkbenchPendingQuestion,
  result: unknown,
): WorkbenchQuestionResponse {
  const q = pending.questions[0]!;
  const outcome = parsePermissionOutcome(result);
  if (
    outcome.outcome !== "selected" ||
    outcome.optionId === QUESTION_DISMISS_OPTION_ID
  ) {
    return { kind: "dismissed" };
  }
  return {
    kind: "answered",
    answers: [{ id: q.id, values: [outcome.optionId] }],
  };
}

export function formatQuestionFallbackNotice(
  pending: WorkbenchPendingQuestion,
  threadUrl: string,
): string {
  const summary = pending.questions
    .map((q) => (q.header ? `${q.header}: ${q.question}` : q.question))
    .join(" | ");
  return `Action required. The agent is waiting on a question that requires the Concord web UI (${summary}). Respond here: ${threadUrl}`;
}

export function formatCommandLine(
  command: WorkbenchCommandReceipt,
  pathContext: PathSanitizeContext,
): string {
  const raw = [
    command.request.command.executable,
    ...command.request.command.arguments,
  ].join(" ");
  return stripWorktreePaths(raw, pathContext);
}

export function buildCommandPermissionParams(
  sessionId: string,
  command: WorkbenchCommandReceipt,
  pathContext: PathSanitizeContext,
): RequestPermissionRequest {
  const commandLine = formatCommandLine(command, pathContext);
  const canAlwaysAllow =
    !command.requestedDestination && !command.requestedSecretName;
  return {
    sessionId,
    toolCall: {
      toolCallId: `command:${command.id}`,
      title: `Run ${commandLine}`,
      kind: "execute",
      status: "pending",
      rawInput: {
        executable: command.request.command.executable,
        arguments: command.request.command.arguments.map((arg) =>
          stripWorktreePaths(arg, pathContext),
        ),
        workingDirectory: command.request.command.workingDirectory,
      },
    },
    options: [
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
      ...(canAlwaysAllow
        ? [
            {
              optionId: "allow_always",
              name: "Always allow in this thread",
              kind: "allow_always" as const,
            },
          ]
        : []),
      { optionId: "reject_once", name: "Deny", kind: "reject_once" },
    ],
  };
}

export function buildCommandReviewBody(
  command: WorkbenchCommandReceipt,
  alwaysAllow = false,
): CommandReviewInput {
  return {
    expectedDigest: command.digest,
    ...(alwaysAllow ? { alwaysAllow: true } : {}),
    ...(command.requestedDestination
      ? { expectedDestination: command.requestedDestination }
      : {}),
    ...(command.requestedSecretName
      ? { expectedSecretName: command.requestedSecretName }
      : {}),
  };
}

export function formatCommandFallbackNotice(
  command: WorkbenchCommandReceipt,
  pathContext: PathSanitizeContext,
  threadUrl: string,
  reason?: string,
): string {
  const commandLine = formatCommandLine(command, pathContext);
  const detail = reason ? ` (${reason})` : "";
  return `Action required. Command "${commandLine}" is waiting for approval in Concord${detail}. Review and approve in the Workbench: ${threadUrl}`;
}
