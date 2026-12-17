import type { GetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadId200View as InteractiveThreadView } from "@/api/generated/models";

type NormalizedTranscriptItem = InteractiveThreadView["items"][number];

type PairedToolStep = {
  id: string;
  toolName: string;
  failed?: boolean;
  argsText?: string;
  resultText?: string;
  label: string;
};

export type TraceStep = PairedToolStep | { id: string; thought: string };

type GroupedTurn =
  | { kind: "user"; item: NormalizedTranscriptItem }
  | { kind: "assistant"; item: NormalizedTranscriptItem }
  | { kind: "trace"; id: string; steps: TraceStep[] };

const toolVerbs = new Map<string, string>([
  ["read", "Read"],
  ["grep", "Searched"],
  ["find", "Found"],
  ["ls", "Listed"],
  ["write", "Wrote"],
  ["edit", "Edited"],
  ["bash", "Ran"],
  ["request_command", "Requested command"],
  ["codemode", "Ran script"],
  ["subagent", "Subagent"],
  ["skill", "Loaded skill"],
  ["workspace_context", "Context"],
]);

function toolArguments(argsText?: string): Record<string, unknown> | null {
  if (argsText) {
    try {
      const v = JSON.parse(argsText);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {}
  }
  return null;
}

function formatToolLabel(
  toolName: string,
  argsText?: string,
  isError?: boolean,
): string {
  const parsed = toolArguments(argsText);
  if (toolName === "skill" && typeof parsed?.name === "string") {
    return isError
      ? `Failed loading skill ${parsed.name}`
      : `Loaded skill ${parsed.name}`;
  }
  const verb = isError
    ? "Failed"
    : (toolVerbs.get(toolName) ?? `Ran ${toolName}`);
  if (toolName === "grep" && typeof parsed?.pattern === "string") {
    const p = parsed.pattern.replace(/\s+/g, " ").trim();
    const loc = typeof parsed.path === "string" ? ` in ${parsed.path}` : "";
    return `${verb} "${p.length > 48 ? `${p.slice(0, 48)}...` : p}"${loc}`;
  }
  if (toolName === "find") {
    const pat = typeof parsed?.pattern === "string" ? parsed.pattern : "*";
    const loc = typeof parsed?.path === "string" ? ` in ${parsed.path}` : "";
    return `${verb} ${pat}${loc}`;
  }
  if (toolName === "ls") {
    return `${verb} ${typeof parsed?.path === "string" ? parsed.path : "."}`;
  }
  if (toolName === "bash" && typeof parsed?.command === "string") {
    const cmd = parsed.command.replace(/\s+/g, " ").trim();
    return `${verb} ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
  }
  if (
    toolName === "request_command" &&
    typeof parsed?.executable === "string"
  ) {
    const args = Array.isArray(parsed.arguments)
      ? parsed.arguments.map(String)
      : [];
    const cmd = [parsed.executable, ...args]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return `${isError ? "Failed" : "Requested"} ${cmd.length > 72 ? `${cmd.slice(0, 72)}...` : cmd}`;
  }
  if (
    (toolName === "read" || toolName === "write" || toolName === "edit") &&
    typeof parsed?.path === "string"
  ) {
    return `${verb} ${parsed.path}`;
  }
  if (toolName === "subagent" && typeof parsed?.task === "string") {
    const t = parsed.task.replace(/\s+/g, " ").trim();
    return `${verb}: ${t.length > 64 ? `${t.slice(0, 64)}...` : t}`;
  }
  if (isError) {
    return toolName === "codemode" ? "Failed script" : `Failed ${toolName}`;
  }
  return verb;
}

function formatToolResultLabel(
  item: NormalizedTranscriptItem,
  toolName: string,
  argsText?: string,
): string {
  const label = formatToolLabel(toolName, argsText);
  const text = item.text ?? "";
  if (
    toolName === "read" &&
    item.isError &&
    /ENOENT|no such file or directory/i.test(text)
  ) {
    return `${label.replace(/^Read\b/, "Checked")} · File not found`;
  }
  if (toolName === "grep" && text.trim() === "No matches found.") {
    return `${label} · No matches`;
  }
  if (toolName === "find" && text.trim() === "No matching files found.") {
    return `${label} · No matching files`;
  }
  if (toolName === "request_command") {
    const result =
      /^commandId: [^\n]+\r?\nstatus: (\w+)(?:\r?\nexitCode: (\d+))?/.exec(
        text,
      );
    switch (result?.[1]) {
      case "completed":
        if (!item.isError) return `${label} · Completed`;
        break;
      case "failed":
        if (result[2]) return `${label} · Exited with code ${result[2]}`;
        break;
      case "policy_denied":
        return `${label} · Policy denied`;
      case "review_denied":
        return `${label} · Approval denied`;
      case "review_expired":
        return `${label} · Approval expired`;
      case "timed_out":
        return `${label} · Timed out`;
      case "cancelled":
        return `${label} · Cancelled`;
      case "stale":
        return `${label} · Stale`;
    }
  }
  return item.isError ? formatToolLabel(toolName, argsText, true) : label;
}

export function groupTranscriptItems(
  items: NormalizedTranscriptItem[],
): GroupedTurn[] {
  const groups: GroupedTurn[] = [];
  const stepByCallId = new Map<string, PairedToolStep>();
  function appendStep(step: TraceStep) {
    const previous = groups.at(-1);
    if (previous?.kind === "trace") previous.steps.push(step);
    else groups.push({ kind: "trace", id: `trace-${step.id}`, steps: [step] });
  }
  const answeredCalls = new Set(
    items.flatMap((item) =>
      item.kind === "question" && item.toolCallId ? [item.toolCallId] : [],
    ),
  );

  for (const item of items) {
    if (item.kind === "tool_call") {
      if (item.toolCallId && answeredCalls.has(item.toolCallId)) continue;
      const step: PairedToolStep = {
        id: item.id,
        toolName: item.toolName ?? "tool",
        argsText: item.text,
        label: formatToolLabel(item.toolName ?? "tool", item.text),
      };
      if (item.toolCallId) stepByCallId.set(item.toolCallId, step);
      appendStep(step);
    } else if (item.kind === "tool_result") {
      const existing = item.toolCallId
        ? stepByCallId.get(item.toolCallId)
        : undefined;
      if (existing) {
        existing.resultText = item.text;
        existing.failed = Boolean(item.isError);
        existing.label = formatToolResultLabel(
          item,
          existing.toolName,
          existing.argsText,
        );
      } else {
        const toolName = item.toolName ?? "tool";
        appendStep({
          id: item.id,
          toolName,
          failed: Boolean(item.isError),
          resultText: item.text,
          label: formatToolResultLabel(item, toolName),
        });
      }
    } else if (item.kind === "user") {
      groups.push({ kind: "user", item });
    } else if (item.kind === "thinking") {
      appendStep({ id: item.id, thought: item.text });
    } else {
      groups.push({ kind: "assistant", item });
    }
  }
  return groups;
}

export function summarizeTools(tools: PairedToolStep[]) {
  if (!tools.length) return "Thought process";
  if (tools.length === 1) return tools[0]!.label;
  const reads = new Set<string>();
  const changes = new Set<string>();
  let commands = 0;
  let requests = 0;
  let searches = 0;
  let other = 0;
  for (const tool of tools) {
    const { toolName } = tool;
    if (toolName === "request_command") {
      requests++;
      continue;
    }
    if (tool.failed) continue;
    if (toolName === "read" || toolName === "edit" || toolName === "write") {
      const path = toolArguments(tool.argsText)?.path;
      if (typeof path === "string") {
        (toolName === "read" ? reads : changes).add(path);
      } else other++;
    } else if (toolName === "bash") commands++;
    else if (toolName === "grep" || toolName === "find" || toolName === "ls")
      searches++;
    else other++;
  }
  const labels = [];
  if (reads.size)
    labels.push(`read ${reads.size} ${reads.size === 1 ? "file" : "files"}`);
  if (changes.size)
    labels.push(
      `changed ${changes.size} ${changes.size === 1 ? "file" : "files"}`,
    );
  if (commands)
    labels.push(`ran ${commands} ${commands === 1 ? "command" : "commands"}`);
  if (requests)
    labels.push(
      `requested ${requests} ${requests === 1 ? "command" : "commands"}`,
    );
  if (searches)
    labels.push(`ran ${searches} ${searches === 1 ? "search" : "searches"}`);
  if (other) labels.push(`used ${other} ${other === 1 ? "tool" : "tools"}`);
  if (!labels.length) return "Tool calls";
  const summary = new Intl.ListFormat("en").format(labels);
  return summary.charAt(0).toUpperCase() + summary.slice(1);
}
