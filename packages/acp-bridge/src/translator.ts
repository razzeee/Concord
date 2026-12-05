import type {
  InteractiveThreadView,
  WorkbenchActiveTool,
  WorkbenchViewItem,
} from "./concord-client.js";
import {
  extractToolLocations,
  formatToolTitle,
  inferToolKind,
  stripWorktreePaths,
  stripWorktreePathsInValue,
  type PathSanitizeContext,
} from "./paths.js";

export type AcpSessionUpdate = Record<string, unknown>;

interface ActiveToolSnapshot {
  name: string;
  status: string;
  output: string;
}

function parseJsonIfObject(text: string): unknown {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return text;
    }
  }
  return text;
}

export class SessionViewTranslator {
  private readonly pathContext: PathSanitizeContext;
  private readonly seenItemIds = new Set<string>();
  private readonly announcedToolCallIds = new Set<string>();
  private readonly activeTools = new Map<string, ActiveToolSnapshot>();
  private streamedAssistantText = "";
  private lastSnapshotEntryId = 0;
  private highestReplayedAnswerEntryId = 0;

  get lastDeliveredEntryId(): number {
    return Math.max(
      this.lastSnapshotEntryId,
      this.highestReplayedAnswerEntryId,
    );
  }

  constructor(pathContext: PathSanitizeContext) {
    this.pathContext = pathContext;
  }

  translateReceipt(
    answerEntryId: string,
    items: readonly WorkbenchViewItem[],
  ): AcpSessionUpdate[] {
    if (Number(answerEntryId) <= this.lastDeliveredEntryId) return [];
    this.highestReplayedAnswerEntryId = Number(answerEntryId);
    return this.translateItems(items);
  }

  private translateItems(
    items: readonly WorkbenchViewItem[],
  ): AcpSessionUpdate[] {
    const updates: AcpSessionUpdate[] = [];
    for (const item of items) {
      if (this.seenItemIds.has(item.id)) continue;
      this.seenItemIds.add(item.id);
      const mapped = this.translateItem(item);
      if (mapped) {
        updates.push(mapped);
      }
    }
    return updates;
  }

  translateSnapshot(view: InteractiveThreadView): AcpSessionUpdate[] {
    if (view.lastEntryId !== undefined) {
      if (view.lastEntryId < this.lastDeliveredEntryId) return [];
      this.lastSnapshotEntryId = view.lastEntryId;
    }
    const updates = this.translateItems(
      Array.isArray(view.items) ? view.items : [],
    );
    const rawStreaming =
      typeof view.streamingText === "string" ? view.streamingText : "";
    const streamingText = stripWorktreePaths(rawStreaming, this.pathContext);

    if (streamingText.length > 0) {
      if (streamingText.startsWith(this.streamedAssistantText)) {
        const delta = streamingText.slice(this.streamedAssistantText.length);
        if (delta.length > 0) {
          updates.push({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: delta },
          });
        }
        this.streamedAssistantText = streamingText;
      } else {
        updates.push({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: streamingText },
        });
        this.streamedAssistantText = streamingText;
      }
    } else if (!view.busy) {
      this.streamedAssistantText = "";
    }

    const currentTools = Array.isArray(view.activeTools)
      ? view.activeTools
      : [];
    const currentToolIds = new Set<string>();

    for (const tool of currentTools) {
      currentToolIds.add(tool.id);
      const toolUpdates = this.translateActiveTool(tool);
      updates.push(...toolUpdates);
    }

    for (const existingId of this.activeTools.keys()) {
      if (!currentToolIds.has(existingId)) {
        this.activeTools.delete(existingId);
      }
    }

    return updates;
  }

  private translateItem(item: WorkbenchViewItem): AcpSessionUpdate | null {
    switch (item.kind) {
      case "user": {
        const update: AcpSessionUpdate = {
          sessionUpdate: "user_message_chunk",
          content: {
            type: "text",
            text: [
              item.text,
              ...(item.images ?? []).map(
                (image) => `Image ${image.index + 1}: ${image.mimeType}`,
              ),
              ...(item.attachments ?? []).map(
                (file) => `Attachment: ${file.name}`,
              ),
            ]
              .filter(Boolean)
              .join("\n"),
          },
        };
        if (item.author) {
          update._meta = {
            concord: {
              itemId: item.id,
              author: item.author,
            },
          };
        }
        return update;
      }

      case "thinking": {
        const text = stripWorktreePaths(item.text, this.pathContext);
        if (!text) return null;
        return {
          sessionUpdate: "agent_thought_chunk",
          content: {
            type: "text",
            text,
          },
        };
      }

      case "assistant": {
        const text = stripWorktreePaths(item.text, this.pathContext);
        if (this.streamedAssistantText.length > 0) {
          if (text === this.streamedAssistantText) {
            this.streamedAssistantText = "";
            return null;
          }
          if (text.startsWith(this.streamedAssistantText)) {
            const remainder = text.slice(this.streamedAssistantText.length);
            this.streamedAssistantText = "";
            if (!remainder) return null;
            return {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: remainder },
            };
          }
          this.streamedAssistantText = "";
        }
        if (!text) return null;
        return {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text,
          },
        };
      }

      case "tool_call": {
        const toolCallId = item.toolCallId ?? item.id;
        this.announcedToolCallIds.add(toolCallId);
        const parsedInput = parseJsonIfObject(item.text);
        const rawInput = stripWorktreePathsInValue(
          parsedInput,
          this.pathContext,
        );
        const locations = extractToolLocations(rawInput);
        const title = formatToolTitle(item.toolName, locations, rawInput);
        const update: AcpSessionUpdate = {
          sessionUpdate: "tool_call",
          toolCallId,
          title,
          kind: inferToolKind(item.toolName),
          status: "in_progress",
          rawInput,
        };
        if (locations.length > 0) {
          update.locations = locations;
        }
        return update;
      }

      case "tool_result": {
        const toolCallId = item.toolCallId ?? item.id;
        const strippedText = stripWorktreePaths(item.text, this.pathContext);
        return {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: item.isError ? "failed" : "completed",
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: strippedText,
              },
            },
          ],
          rawOutput: strippedText,
        };
      }

      case "system": {
        const text = stripWorktreePaths(item.text, this.pathContext);
        if (!text) return null;
        return {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text,
          },
          _meta: {
            concord: {
              itemId: item.id,
              system: true,
            },
          },
        };
      }

      default:
        return null;
    }
  }

  private translateActiveTool(tool: WorkbenchActiveTool): AcpSessionUpdate[] {
    const updates: AcpSessionUpdate[] = [];
    const output = stripWorktreePaths(tool.output ?? "", this.pathContext);
    const prev = this.activeTools.get(tool.id);

    if (!this.announcedToolCallIds.has(tool.id)) {
      this.announcedToolCallIds.add(tool.id);
      updates.push({
        sessionUpdate: "tool_call",
        toolCallId: tool.id,
        title: tool.name,
        kind: inferToolKind(tool.name),
        status: "in_progress",
      });
    }

    if (!prev || prev.status !== tool.status || prev.output !== output) {
      this.activeTools.set(tool.id, {
        name: tool.name,
        status: tool.status,
        output,
      });

      if (output.length > 0 || (prev && prev.status !== tool.status)) {
        const acpStatus =
          tool.status === "error" || tool.status === "failed"
            ? "failed"
            : tool.status === "completed" || tool.status === "done"
              ? "completed"
              : "in_progress";
        const update: AcpSessionUpdate = {
          sessionUpdate: "tool_call_update",
          toolCallId: tool.id,
          status: acpStatus,
        };
        if (output.length > 0) {
          update.content = [
            {
              type: "content",
              content: {
                type: "text",
                text: output,
              },
            },
          ];
          update.rawOutput = output;
        }
        updates.push(update);
      }
    }

    return updates;
  }
}
