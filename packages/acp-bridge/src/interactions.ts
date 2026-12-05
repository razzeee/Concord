import type {
  CommandReviewInput,
  WorkbenchCommandReceipt,
  WorkbenchPendingQuestion,
  WorkbenchPendingQuestionItem,
  WorkbenchQuestionResponse,
} from "./concord-client.js";
import { stripWorktreePaths, type PathSanitizeContext } from "./paths.js";

function optionValue(option: { label: string; value?: string }): string {
  return option.value ?? option.label;
}

export function buildElicitationParams(
  sessionId: string,
  pending: WorkbenchPendingQuestion,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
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

    const enumValues = options.map(optionValue);
    const oneOf = options.map((opt) => ({
      const: optionValue(opt),
      title: opt.label,
      ...(opt.description ? { description: opt.description } : {}),
    }));

    if (q.multiSelect) {
      properties[q.id] = {
        type: "array",
        title,
        description: q.question,
        minItems: q.allowCustomAnswer ? 0 : 1,
        uniqueItems: true,
        items: {
          type: "string",
          enum: enumValues,
          oneOf,
        },
      };
    } else {
      properties[q.id] = {
        type: "string",
        title,
        description: q.question,
        enum: enumValues,
        oneOf,
      };
    }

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
  const validValues = new Set(options.map(optionValue));
  const raw = content[q.id];
  const rawCustom = content[`${q.id}__custom`];

  let custom =
    typeof rawCustom === "string" && rawCustom.trim().length > 0
      ? rawCustom.trim()
      : undefined;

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
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        const trimmed = entry.trim();
        if (validValues.has(trimmed)) {
          values.push(trimmed);
        } else if (q.allowCustomAnswer && !custom) {
          custom = trimmed;
        }
      }
    }
  } else if (typeof raw === "string" && raw.trim().length > 0) {
    const trimmed = raw.trim();
    if (validValues.has(trimmed)) {
      values.push(trimmed);
    } else if (q.allowCustomAnswer && !custom) {
      custom = trimmed;
    }
  }

  return {
    id: q.id,
    values,
    ...(custom ? { custom } : {}),
  };
}

export function parseElicitationResult(
  pending: WorkbenchPendingQuestion,
  result: unknown,
): WorkbenchQuestionResponse {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return { kind: "dismissed" };
  }
  const rec = result as Record<string, unknown>;
  if (rec.action !== "accept") {
    return { kind: "dismissed" };
  }
  const content =
    typeof rec.content === "object" &&
    rec.content !== null &&
    !Array.isArray(rec.content)
      ? (rec.content as Record<string, unknown>)
      : null;
  if (!content) {
    return { kind: "dismissed" };
  }
  const answers = pending.questions.map((q) =>
    parseSingleQuestionAnswer(q, content),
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
): Record<string, unknown> {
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
        optionId: optionValue(opt),
        name: opt.label,
        kind: "allow_once",
      })),
      {
        optionId: QUESTION_DISMISS_OPTION_ID,
        name: "Dismiss",
        kind: "reject_once",
      },
    ],
  };
}

export function parsePermissionOutcome(
  result: unknown,
): { outcome: "selected"; optionId: string } | { outcome: "cancelled" } {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return { outcome: "cancelled" };
  }
  const rec = result as Record<string, unknown>;
  const rawOutcome =
    typeof rec.outcome === "object" &&
    rec.outcome !== null &&
    !Array.isArray(rec.outcome)
      ? (rec.outcome as Record<string, unknown>)
      : rec;
  if (
    rawOutcome.outcome === "selected" &&
    typeof rawOutcome.optionId === "string" &&
    rawOutcome.optionId.length > 0
  ) {
    return { outcome: "selected", optionId: rawOutcome.optionId };
  }
  return { outcome: "cancelled" };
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
): Record<string, unknown> {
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
              kind: "allow_always",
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
