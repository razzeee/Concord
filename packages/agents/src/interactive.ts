import {
  BACKGROUND_CONTEXT,
  type Context,
} from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  AssistantEntry,
  configure,
  ConversationBusy,
  createRegistry,
  defineExtension,
  defineSignal,
  type EntryId,
  type SignalResult,
  type TaskId,
  type ToolTaskInput,
  type WatchEnd,
  defineTool,
  Harness,
  hook,
  ROOT_CONVERSATION_ID,
  section,
  ToolTask,
  type Conversation,
  type ConversationView,
  type Extension,
} from "@earendil-works/pi-durable";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  createFitImagesExtension,
  fitImage,
} from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import {
  CodingTools,
  createCodingTools,
  createReadTool,
  createWriteTool,
  createEditTool,
  DEFAULT_IMAGE_LIMITS,
  imageLimits,
  type ImageProcessor,
} from "@earendil-works/pi-durable/tools";
import { arr, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import {
  actorSchema,
  commandSchema,
  matchesQuestions,
  pendingQuestionSchema,
  questionParametersSchema,
  questionResponseSchema,
  WORKBENCH_MAX_IMAGE_BYTES,
  workbenchImageMimeTypeSchema,
  workbenchNonNegativeIntParamSchema,
  type Actor,
  type Command,
  type InteractiveCompactionFailure,
  type InteractiveContextUsage,
  type InteractiveRunFailure,
  type InteractiveTranscriptItemKind,
  type PendingQuestion,
  type QuestionResponse,
  type RunFailureKind,
  type WorkbenchImageInput,
  type WorkbenchImageMimeType,
  type WorkbenchSkillSummary,
  type WorkbenchTranscriptImage,
} from "@concord/contracts";
import {
  createConfiguredModelsWithStore,
  positiveInt,
  registerConfiguredModel,
  resolveConfiguredModelMetadata,
  type ConfiguredModel,
} from "./pi-durable.js";
import {
  createFindTool,
  createGrepTool,
  createLsTool,
} from "./search-tools.js";
import {
  discoverWorktreeContext,
  expandInvokedSkills,
  findSkillByReference,
  formatAvailableSkillsCatalog,
  formatProjectInstructionsSection,
  formatSkillContentBlock,
  mergeAvailableSkills,
  summarizeInteractiveSkill,
  type InteractiveSkill,
  type WorkspaceSkillInput,
} from "./skills.js";
export { isRepoSkillPath } from "./skills.js";
import { expandMentionedContext } from "./mentions.js";

export interface WorkspaceContextLookupInput {
  action: "list" | "search" | "get" | "design";
  query?: string;
  idOrPath?: string;
  type?: string;
}

export interface WorkspaceContextLookupResult {
  text: string;
  isError?: boolean;
}

export type WorkspaceContextLookup = (
  input: WorkspaceContextLookupInput,
) => Promise<WorkspaceContextLookupResult>;

const MAX_WORKSPACE_CONTEXT_TOOL_CHARS = 24_000;

async function resolveAvailableSkills(
  loadWorkspaceSkills: (() => Promise<WorkspaceSkillInput[]>) | undefined,
  env: ExecutionEnv | undefined,
  context: Context,
): Promise<InteractiveSkill[]> {
  const [workspace, worktree] = await Promise.all([
    loadWorkspaceSkills
      ? loadWorkspaceSkills().catch(() => [] as WorkspaceSkillInput[])
      : Promise.resolve([] as WorkspaceSkillInput[]),
    env
      ? discoverWorktreeContext(env, context)
      : Promise.resolve({ projectInstructions: [], skills: [] }),
  ]);
  return mergeAvailableSkills(workspace, worktree.skills);
}

const DANGEROUS_BASH_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\brm\s+-[a-z]*r[a-z]*f\s+\/(?:\s|$)/i,
    reason: "Refusing recursive delete of root filesystem.",
  },
  {
    pattern: /\bgit\s+push\b[^\n]*(--force|-f\b)/i,
    reason:
      "Force-pushing from bash is blocked; use Concord's Push to PR button.",
  },
  {
    pattern: /\bgit\s+reset\s+--hard\b/i,
    reason: "Hard reset is blocked to protect worktree history.",
  },
  {
    pattern: /\bcurl\b[^\n]*\|\s*(sh|bash|zsh)\b/i,
    reason: "Piping remote scripts into a shell is blocked.",
  },
  {
    pattern: /\bsudo\s+/i,
    reason: "Privilege escalation via sudo is blocked.",
  },
];

export function createConcordGuardExtension() {
  return defineExtension({
    name: "concord-guard",
    hooks: [
      hook(ToolTask, {
        beforeTool: (call) => {
          if (call.name !== "bash") return undefined;
          const cmd =
            typeof (call.arguments as Record<string, unknown> | undefined)
              ?.command === "string"
              ? String((call.arguments as Record<string, unknown>).command)
              : "";
          for (const rule of DANGEROUS_BASH_PATTERNS) {
            if (rule.pattern.test(cmd)) {
              return {
                block: `Blocked by Concord safety policy: ${rule.reason}`,
              };
            }
          }
          return undefined;
        },
      }),
    ],
  });
}

export function createConcordSubagentExtension(): Extension {
  const Subagent: Extension = defineExtension({
    name: "concord-subagent",
    tools: [
      defineTool({
        name: "subagent",
        description:
          "Delegate a focused sub-task (such as reviewing a diff, auditing files, or researching part of the repo) to a child conversation and return its final answer.",
        parameters: obj({
          task: str(),
        }),
        replay: "safe",
        execute: async (args, api, context) => {
          const childId = await api.commit(async (tx) => {
            const existing = (
              await tx.scanConversations({ ownerTaskId: api.taskId }, 1)
            ).items[0];
            if (existing !== undefined) return existing.id;
            const created = await tx.createConversation({
              ownership: { kind: "task", taskId: api.taskId },
            });
            await configure(tx, created.id, {
              extensions: { remove: [Subagent, questionExtension] },
              maxTurns: 15,
            });
            return created.id;
          }, context);
          await api.details({ conversationId: childId }, context);
          const childConv = await api.conversation(childId, context);
          if (!childConv) {
            return {
              output: [
                {
                  type: "text",
                  text: "Subagent conversation could not be opened.",
                },
              ],
              isError: true,
            };
          }
          const sub = await childConv.submit(
            {
              type: "input",
              content: args.task,
              requestId: `subagent:${api.taskId}`,
            },
            context,
          );
          const settled = await sub.wait(context);
          if (settled.status === "done" && settled.type === "input") {
            const answer = await api.commit(
              (tx) => tx.entry(AssistantEntry, settled.answer),
              context,
            );
            const text =
              extractModelText(answer?.model) ||
              "(subagent completed with no text)";
            return { output: [{ type: "text", text }] };
          }
          return {
            output: [
              {
                type: "text",
                text: `Subagent did not finish cleanly (${settled.status}).`,
              },
            ],
            isError: true,
          };
        },
      }),
    ],
  });
  return Subagent;
}

export function createConcordSkillsExtension(input: {
  reviewedCommands?: boolean;
  systemContext?: string;
  loadSystemContext?: () => Promise<string | undefined>;
  loadWorkspaceSkills?: () => Promise<WorkspaceSkillInput[]>;
  lookupWorkspaceContext?: WorkspaceContextLookup;
}) {
  const lookupWorkspaceContext = input.lookupWorkspaceContext;
  return defineExtension({
    name: "concord-context",
    sections: [
      section(
        "concord-preamble",
        () =>
          [
            "You are a Concord interactive coding agent working in a git worktree.",
            input.reviewedCommands
              ? "Use read, grep, find, ls, write and edit for files. Use request_command with an exact executable, argument list and relative working directory for commands. Its receipt identifies the frozen inputs and policy decision."
              : "Use your coding tools (`read`, `write`, `edit`, `bash`), `codemode` for multi-step scripts, and `subagent` for delegated reviews/research.",
            ...(lookupWorkspaceContext
              ? [
                  "Use `workspace_context` (read-only) to browse, search, or read Concord's indexed canonical context artifacts (features, stories, requirements, decisions, glossary) and Penpot design briefs on demand.",
                ]
              : []),
            "When a user message includes `@path` or `@symbol (path:line)` mentions, bounded excerpts may be attached as `<mentioned_file>` or `<mentioned_symbol>` blocks; use `read` if you need more of a file.",
            "Keep edits focused, idiomatic, and ready to commit and push as a pull request.",
          ].join("\n"),
        { tag: false },
      ),
      section(
        "concord-workspace-context",
        async () => {
          const content = input.loadSystemContext
            ? await input.loadSystemContext()
            : input.systemContext;
          const trimmed = content?.trim();
          return trimmed ? trimmed : undefined;
        },
        { tag: false },
      ),
      section("concord-project-instructions", async ({ env }, context) => {
        if (!env) return "";
        const { projectInstructions } = await discoverWorktreeContext(
          env,
          context,
        );
        return formatProjectInstructionsSection(projectInstructions);
      }),
      section("concord-skills", async ({ env }, context) => {
        const skills = await resolveAvailableSkills(
          input.loadWorkspaceSkills,
          env,
          context,
        );
        return formatAvailableSkillsCatalog(skills);
      }),
    ],
    tools: [
      defineTool({
        name: "skill",
        description:
          "Load the full instructions for an available skill by its id or name.",
        parameters: obj({
          name: str(),
        }),
        replay: "safe",
        execute: async (args, api, context) => {
          const skills = await resolveAvailableSkills(
            input.loadWorkspaceSkills,
            api.env,
            context,
          );
          const match = findSkillByReference(skills, args.name);
          if (!match) {
            const available = skills.map((s) => s.id).join(", ");
            return {
              output: [
                {
                  type: "text",
                  text: available
                    ? `Skill "${args.name}" not found. Available skills: ${available}`
                    : `Skill "${args.name}" not found. No skills are currently available in this workspace or repository.`,
                },
              ],
              isError: true,
            };
          }
          return {
            output: [{ type: "text", text: formatSkillContentBlock(match) }],
          };
        },
      }),
      ...(lookupWorkspaceContext
        ? [
            defineTool({
              name: "workspace_context",
              description:
                "Read-only lookup of Concord's indexed canonical context artifacts (stories, features, requirements, decisions, glossary) and Penpot design briefs.",
              parameters: obj({
                action: union([
                  lit("list"),
                  lit("search"),
                  lit("get"),
                  lit("design"),
                ]),
                query: opt(str()),
                idOrPath: opt(str()),
                type: opt(str()),
              }),
              replay: "safe",
              execute: async (args) => {
                const res = await lookupWorkspaceContext({
                  action: args.action,
                  ...(args.query !== undefined ? { query: args.query } : {}),
                  ...(args.idOrPath !== undefined
                    ? { idOrPath: args.idOrPath }
                    : {}),
                  ...(args.type !== undefined ? { type: args.type } : {}),
                });
                const bounded =
                  res.text.length > MAX_WORKSPACE_CONTEXT_TOOL_CHARS
                    ? `${res.text.slice(0, MAX_WORKSPACE_CONTEXT_TOOL_CHARS)}\n... (truncated)`
                    : res.text;
                return {
                  output: [{ type: "text", text: bounded }],
                  ...(res.isError ? { isError: true } : {}),
                };
              },
            }),
          ]
        : []),
    ],
  });
}

let cachedImageProcessor: Promise<ImageProcessor | null> | undefined;
function getImageProcessor(): Promise<ImageProcessor | null> {
  cachedImageProcessor ??= createNodePhotonImages({ worker: false }).catch(
    () => null,
  );
  return cachedImageProcessor;
}

function detectImageMimeFromMagicBytes(
  bytes: Uint8Array,
): WorkbenchImageMimeType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export class WorkbenchImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkbenchImageError";
  }
}

export interface NormalizedTranscriptItem {
  id: string;
  kind: InteractiveTranscriptItemKind;
  text: string;
  author?: Actor;
  images?: WorkbenchTranscriptImage[];
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  timestamp?: string;
}

export type {
  InteractiveCompactionFailure,
  InteractiveRunFailure,
  RunFailureKind,
};

export function isConversationBusyError(error: unknown): boolean {
  return error instanceof ConversationBusy;
}

const CONTEXT_LIMIT_PATTERN =
  /context[_\s-]*(?:length|window|limit|overflow)|prompt is too long|input is too long|too many tokens|maximum context|exceeds.*(?:context|token)|reduce the length|request too large|payload too large/i;

const TRANSIENT_ERROR_PATTERN =
  /rate[_\s-]*limit|429|timeout|timed out|overloaded|503|502|504|529|econnreset|socket|network|temporarily unavailable|try again/i;

export function classifyRunFailure(
  reason: string,
  detail?: string,
): InteractiveRunFailure {
  const detailText = detail ?? "";
  let kind: RunFailureKind;
  if (
    (reason === "model_error" || reason === "faulted") &&
    CONTEXT_LIMIT_PATTERN.test(detailText)
  ) {
    kind = "context_limit";
  } else if (reason === "no_model") {
    kind = "no_model";
  } else if (reason === "aborted") {
    kind = "aborted";
  } else if (reason === "turn_limit") {
    kind = "turn_limit";
  } else if (reason === "interrupted" || reason === "restart_limit") {
    kind = "transient";
  } else if (reason === "model_error") {
    kind = TRANSIENT_ERROR_PATTERN.test(detailText)
      ? "transient"
      : "model_error";
  } else {
    kind = "other";
  }

  return {
    reason,
    ...(detail !== undefined ? { detail } : {}),
    kind,
    retryable: reason !== "nothing_to_answer" && reason !== "reset",
    canCompactAndRetry: kind === "context_limit",
  };
}

export interface InteractiveThreadView {
  pendingQuestions: PendingQuestion[];
  busy: boolean;
  compacting?: boolean;
  streamingText: string;
  activeTools: Array<{
    id: string;
    name: string;
    status: string;
    output?: string;
  }>;
  queuedInputs: number;
  runFailure?: InteractiveRunFailure | null;
  compactionFailure?: InteractiveCompactionFailure | null;
  contextUsage?: InteractiveContextUsage | null;
  items: NormalizedTranscriptItem[];
}

function extractContextTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const record = usage as Record<string, unknown>;
  const total = positiveInt(record.totalTokens) ?? 0;
  if (total > 0) return total;
  return (
    (positiveInt(record.input) ?? 0) +
    (positiveInt(record.output) ?? 0) +
    (positiveInt(record.cacheRead) ?? 0) +
    (positiveInt(record.cacheWrite) ?? 0)
  );
}

function extractModelText(blocks: unknown): string {
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return "";
  const parts: string[] = [];
  for (const b of blocks) {
    if (typeof b === "string") {
      parts.push(b);
    } else if (b && typeof b === "object") {
      const objBlock = b as Record<string, unknown>;
      if (objBlock.type === "text" && typeof objBlock.text === "string")
        parts.push(objBlock.text);
      else if (
        objBlock.type === "thinking" &&
        typeof objBlock.thinking === "string"
      )
        parts.push(`[thinking] ${objBlock.thinking}`);
    }
  }
  return parts.join("\n").trim();
}

function extractModelImageBlocks(
  blocks: unknown,
): Array<{ data: string; mimeType: string }> {
  if (!Array.isArray(blocks)) return [];
  const found: Array<{ data: string; mimeType: string }> = [];
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    const objBlock = b as Record<string, unknown>;
    if (
      objBlock.type === "image" &&
      typeof objBlock.data === "string" &&
      objBlock.data.length > 0 &&
      typeof objBlock.mimeType === "string" &&
      objBlock.mimeType.length > 0
    ) {
      found.push({ data: objBlock.data, mimeType: objBlock.mimeType });
    }
  }
  return found;
}

function extractEntryImages(
  entry: Record<string, unknown>,
): Array<{ data: string; mimeType: string }> {
  const modelMessages = Array.isArray(entry.model)
    ? (entry.model as Array<Record<string, unknown>>)
    : [];
  const collected: Array<{ data: string; mimeType: string }> = [];
  for (const msg of modelMessages) {
    collected.push(...extractModelImageBlocks(msg.content ?? msg));
  }
  if (collected.length === 0) {
    collected.push(
      ...extractModelImageBlocks(
        (entry.data as Record<string, unknown> | undefined)?.content,
      ),
    );
  }
  return collected;
}

export function normalizeConversationView(
  view: ConversationView,
  options?: { contextWindow?: number },
): InteractiveThreadView {
  const items: NormalizedTranscriptItem[] = [];
  let latestContextTokens: number | null = null;
  const rawEntries =
    (view as unknown as { entries?: Array<Record<string, unknown>> }).entries ??
    [];
  for (const entry of rawEntries) {
    const id = String(entry.id ?? items.length);
    const kind = String(entry.kind ?? "");
    const timestamp =
      typeof entry.createdAt === "number"
        ? new Date(entry.createdAt).toISOString()
        : typeof entry.createdAt === "string"
          ? entry.createdAt
          : undefined;
    const modelMessages = Array.isArray(entry.model)
      ? (entry.model as Array<Record<string, unknown>>)
      : [];

    if (kind === "pi.user" || kind === "concord.user") {
      const textParts: string[] = [];
      for (const msg of modelMessages) {
        const content = msg.content ?? msg;
        const t = extractModelText(content);
        if (t) textParts.push(t);
      }
      const entryData = entry.data as Record<string, unknown> | undefined;
      if (textParts.length === 0) {
        const fallback = extractModelText(entryData?.content ?? "");
        if (fallback) textParts.push(fallback);
      }
      const parsedAuthor = actorSchema.safeParse(entryData?.author);
      const author = parsedAuthor.success ? parsedAuthor.data : undefined;
      const text = textParts.join("\n\n").trim();
      const images: WorkbenchTranscriptImage[] = extractEntryImages(entry).map(
        (img, index) => ({ index, mimeType: img.mimeType }),
      );
      if (text || images.length > 0) {
        items.push({
          id,
          kind: "user",
          text,
          ...(author ? { author } : {}),
          ...(images.length > 0 ? { images } : {}),
          timestamp,
        });
      }
    } else if (kind === "pi.compaction" || kind === "pi.reset") {
      latestContextTokens = null;
      if (kind === "pi.compaction") {
        const summary =
          modelMessages
            .map((m) => extractModelText(m.content ?? m))
            .filter(Boolean)
            .join("\n") ||
          String(
            (entry.data as Record<string, unknown> | undefined)?.summary ??
              "Conversation context compacted.",
          );
        items.push({
          id,
          kind: "system",
          text: `Compacted earlier context:\n${summary}`,
          timestamp,
        });
      }
    } else if (kind === "pi.assistant") {
      const textParts: string[] = [];
      let thinkingIdx = 0;
      for (const msg of modelMessages) {
        if (msg.stopReason !== "error" && msg.stopReason !== "aborted") {
          const msgTokens = extractContextTokens(msg.usage);
          if (msgTokens > 0) latestContextTokens = msgTokens;
        }
        const blocks = Array.isArray(msg.content)
          ? (msg.content as Array<Record<string, unknown>>)
          : [msg];
        for (const b of blocks) {
          if (
            b.type === "thinking" &&
            typeof b.thinking === "string" &&
            b.thinking.trim()
          ) {
            items.push({
              id: `${id}-thinking-${thinkingIdx++}`,
              kind: "thinking",
              text: b.thinking.trim(),
              timestamp,
            });
          } else if (
            b.type === "text" &&
            typeof b.text === "string" &&
            b.text.trim()
          ) {
            textParts.push(b.text.trim());
          } else if (b.type === "toolCall" || b.type === "tool_use") {
            const toolName = String(b.name ?? "tool");
            const toolCallId = typeof b.id === "string" ? b.id : undefined;
            const args = b.arguments ?? b.input ?? {};
            items.push({
              id: `${id}-call-${toolCallId ?? items.length}`,
              kind: "tool_call",
              toolName,
              toolCallId,
              text:
                typeof args === "string" ? args : JSON.stringify(args, null, 2),
              timestamp,
            });
          }
        }
      }
      if (textParts.length > 0) {
        items.push({
          id,
          kind: "assistant",
          text: textParts.join("\n\n"),
          timestamp,
        });
      }
    } else if (kind === "pi.tool-result") {
      const data = (entry.data ?? {}) as Record<string, unknown>;
      const firstMsg = modelMessages[0];
      const toolName =
        (typeof firstMsg?.toolName === "string" && firstMsg.toolName) ||
        (typeof data.toolName === "string" && data.toolName) ||
        (typeof data.name === "string" && data.name) ||
        "tool";
      const toolCallId =
        (typeof firstMsg?.toolCallId === "string" && firstMsg.toolCallId) ||
        (typeof data.toolCallId === "string" ? data.toolCallId : undefined);
      const isError = Boolean(firstMsg?.isError ?? data.isError);
      const text =
        modelMessages
          .map((m) => extractModelText(m.content ?? m))
          .filter(Boolean)
          .join("\n") || (typeof data.output === "string" ? data.output : "");
      items.push({
        id,
        kind: "tool_result",
        toolName,
        toolCallId,
        isError,
        text: text.slice(0, 6_000),
        timestamp,
      });
    }
  }

  const docs =
    (view as unknown as { docs?: Record<string, Record<string, unknown>> })
      .docs ?? {};
  const live = (docs["pi.live"] ?? {}) as Record<string, unknown>;
  const inbox = (docs["pi.inbox"] ?? {}) as Record<string, unknown>;
  const agentDoc = (docs["pi.agent"] ?? {}) as Record<string, unknown>;
  const run = live.run as Record<string, unknown> | undefined;
  const generation = live.generation as Record<string, unknown> | undefined;
  const partial = (generation?.message ?? generation?.partial) as
    Record<string, unknown> | undefined;
  if (partial) {
    const liveTokens = extractContextTokens(partial.usage);
    if (liveTokens > 0) latestContextTokens = liveTokens;
  }
  const streamingText = partial
    ? extractModelText(partial.content ?? partial)
    : "";

  let contextWindow = positiveInt(options?.contextWindow);
  if (contextWindow === undefined) {
    const agentModel = agentDoc.model as Record<string, unknown> | undefined;
    if (
      agentModel &&
      typeof agentModel.provider === "string" &&
      typeof agentModel.modelId === "string"
    ) {
      contextWindow = resolveConfiguredModelMetadata({
        provider: agentModel.provider,
        model: agentModel.modelId,
      }).contextWindow;
    }
  }
  const contextUsage: InteractiveContextUsage | null =
    latestContextTokens !== null && contextWindow !== undefined
      ? {
          tokens: latestContextTokens,
          contextWindow,
          percent: Math.min(
            100,
            Math.round((latestContextTokens / contextWindow) * 1000) / 10,
          ),
        }
      : null;

  const activeTools: Array<{
    id: string;
    name: string;
    status: string;
    output?: string;
  }> = [];
  const pendingQuestions = extractPendingQuestions(live);
  const rawTools = (live.tools ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  if (rawTools && typeof rawTools === "object") {
    for (const [tid, t] of Object.entries(rawTools)) {
      if (!t || typeof t !== "object") continue;
      activeTools.push({
        id: tid,
        name: String(t.name ?? t.toolName ?? "tool"),
        status: String(t.status ?? "running"),
        output:
          typeof t.output === "string" ? t.output.slice(-2000) : undefined,
      });
    }
  }

  const queuedList = Array.isArray(inbox.items)
    ? inbox.items
    : Array.isArray(inbox.queued)
      ? inbox.queued
      : [];
  const compacting =
    Array.isArray(live.compactions) && live.compactions.length > 0;
  const rawRunFailure =
    live.runFailure && typeof live.runFailure === "object"
      ? (live.runFailure as Record<string, unknown>)
      : null;
  const runFailure = rawRunFailure
    ? classifyRunFailure(
        String(rawRunFailure.reason ?? "failed"),
        typeof rawRunFailure.detail === "string"
          ? rawRunFailure.detail
          : undefined,
      )
    : null;
  const rawCompactionFailure =
    live.compactionFailure && typeof live.compactionFailure === "object"
      ? (live.compactionFailure as Record<string, unknown>)
      : null;
  const compactionFailure = rawCompactionFailure
    ? {
        trigger: String(rawCompactionFailure.trigger ?? "manual"),
        error: String(rawCompactionFailure.error ?? "Compaction failed"),
      }
    : null;

  return {
    busy: Boolean(run),
    compacting,
    streamingText,
    activeTools,
    pendingQuestions,
    queuedInputs: queuedList.length,
    runFailure,
    compactionFailure,
    contextUsage,
    items,
  };
}

function extractPendingQuestions(
  live: Record<string, unknown> | undefined,
): PendingQuestion[] {
  const pendingQuestions: PendingQuestion[] = [];
  const rawTools = (live?.tools ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  if (rawTools && typeof rawTools === "object") {
    for (const t of Object.values(rawTools)) {
      if (!t || typeof t !== "object") continue;
      if (t.name === "question" && t.status === "sleeping") {
        const pending = pendingQuestionSchema.safeParse(t.details);
        if (pending.success) pendingQuestions.push(pending.data);
      }
    }
  }
  return pendingQuestions;
}

export async function readInteractivePendingQuestions(
  storageDir: string,
): Promise<PendingQuestion[]> {
  try {
    const storage = await openNodeJsonlStorage(storageDir, BACKGROUND_CONTEXT, {
      readOnly: true,
    });
    try {
      const record = await storage.findDocument(
        {
          kind: "pi.live",
          scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
        },
        "current",
        BACKGROUND_CONTEXT,
      );
      if (!record) return [];
      const doc = await storage.document(
        record.id,
        "current",
        BACKGROUND_CONTEXT,
      );
      if (!doc?.value || typeof doc.value !== "object") return [];
      return extractPendingQuestions(doc.value as Record<string, unknown>);
    } finally {
      await storage.close(BACKGROUND_CONTEXT);
    }
  } catch {
    return [];
  }
}

export interface InteractiveSubscribeOptions {
  onError?: (error: unknown) => void;
  onEnd?: (end: WatchEnd) => void;
}

export interface InteractiveSessionHandle {
  respond(taskId: string, response: QuestionResponse): Promise<SignalResult>;
  conversation: Conversation;
  submit(
    content: string,
    mode?: "steer" | "follow-up",
    actor?: string | Actor,
    submittedImages?: readonly WorkbenchImageInput[],
    nextModel?: ConfiguredModel,
  ): Promise<{ submissionId: string }>;
  getEntryImage(
    entryId: string,
    imageIndex: number,
  ): Promise<{ data: Buffer; mimeType: string } | null>;
  continue(): Promise<{ submissionId: string }>;
  compactAndContinue(instructions?: string): Promise<{
    taskId: string;
    done: Promise<{ submissionId: string }>;
  }>;
  setModel(next: ConfiguredModel): Promise<void>;
  getModel(): { provider: string; model: string };
  abort(): Promise<void>;
  compact(instructions?: string): Promise<{ taskId: string }>;
  snapshot(): Promise<InteractiveThreadView>;
  subscribe(
    onUpdate: (view: InteractiveThreadView) => void,
    options?: InteractiveSubscribeOptions,
  ): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

const questionSignal = defineSignal({
  name: "concord.question-response",
  version: 1,
  schema: questionResponseSchema.toJSONSchema(),
});
const questionExtension = defineExtension({
  name: "concord-question",
  tools: [
    defineTool({
      name: "question",
      callers: ["model"],
      description:
        "Pause and ask the user to choose options or provide a custom answer before continuing.",
      parameters: questionParametersSchema.toJSONSchema(),
      replay: "safe",
      async execute(args, api, context) {
        const { questions } = questionParametersSchema.parse(args);
        const response = await api.readSignal(
          questionSignal,
          "response",
          context,
        );
        if (response?.kind === "value")
          return {
            output: [{ type: "text", text: JSON.stringify(response.value) }],
          };
        await api.details(
          {
            questions,
            taskId: String(api.taskId),
            createdAt: new Date(api.now()).toISOString(),
          },
          context,
        );
        return { kind: "sleep", signals: [questionSignal.key("response")] };
      },
    }),
  ],
});

export function createWorktreeExecutionEnv(cwd: string): ExecutionEnv {
  return new NodeExecutionEnv({ cwd });
}

export async function listWorktreeSkills(
  worktreeDir: string,
  workspaceSkills: readonly WorkspaceSkillInput[],
): Promise<WorkbenchSkillSummary[]> {
  const worktree = await discoverWorktreeContext(
    new NodeExecutionEnv({ cwd: worktreeDir }),
    BACKGROUND_CONTEXT,
  );
  return mergeAvailableSkills(workspaceSkills, worktree.skills).map(
    summarizeInteractiveSkill,
  );
}

export {
  createFindTool,
  createGrepTool,
  createLsTool,
} from "./search-tools.js";

export type InteractiveMcpActor =
  { kind: "user"; userId: string } | { kind: "ambiguous" } | { kind: "none" };

export interface InteractiveMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  replay?: "safe" | "unsafe";
}

export interface InteractiveMcpBridge {
  tools: readonly InteractiveMcpTool[];
  callTool(
    name: string,
    args: Record<string, unknown>,
    actor?: InteractiveMcpActor,
  ): Promise<{
    content: Array<{ type: "text"; text: string }>;
    isError?: boolean;
  }>;
}

export function createConcordMcpExtension(
  mcp: InteractiveMcpBridge,
  resolveActor?: () => Promise<InteractiveMcpActor>,
): Extension {
  return defineExtension({
    name: "concord-mcp",
    namespace: {
      name: "concord",
      description:
        "Concord workspace MCP tools for product context, code index, reviews, designs, analysis sessions, and Workbench threads.",
    },
    sections: [
      section(
        "concord-mcp",
        () =>
          "Concord workspace MCP tools are available directly and in `codemode` under the `concord` namespace. Use them to inspect workspace context, artifacts, reviews, designs, agent profiles, and sessions, or to spawn (`start_workbench_thread`), wait for (`wait_for_workbench_thread`), inspect (`get_workbench_thread`), message (`send_workbench_message`), or abort (`abort_workbench_thread`) additional Workbench threads. When mentioning a Workbench thread in your reply, include its returned `url`.",
      ),
    ],
    tools: mcp.tools.map((tool) =>
      defineTool({
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
        replay: tool.replay ?? "unsafe",
        execute: async (args) => {
          try {
            const actor = await resolveActor?.();
            const result = await mcp.callTool(
              tool.name,
              (args && typeof args === "object" ? args : {}) as Record<
                string,
                unknown
              >,
              actor,
            );
            return {
              output: result.content,
              ...(result.isError ? { isError: true } : {}),
            };
          } catch (error) {
            return {
              output: [
                {
                  type: "text",
                  text: error instanceof Error ? error.message : String(error),
                },
              ],
              isError: true,
            };
          }
        },
      }),
    ),
  });
}

export async function openInteractivePiSession(
  config: ConfiguredModel & {
    storageDir: string;
    closeEnvironment?: () => void;
    systemContext?: string;
    loadSystemContext?: () => Promise<string | undefined>;
    loadWorkspaceSkills?: () => Promise<WorkspaceSkillInput[]>;
    lookupWorkspaceContext?: WorkspaceContextLookup;
    mcp?: InteractiveMcpBridge;
  } & (
      | {
          env: ExecutionEnv;
          worktreeDir?: never;
          requestCommand?: (
            command: Command,
            taskId: string,
            actorId?: string,
          ) => Promise<{ id: string; status: string }>;
        }
      | { worktreeDir: string; env?: never; requestCommand?: never }
    ),
): Promise<InteractiveSessionHandle> {
  const { models, credentials } = await createConfiguredModelsWithStore(config);
  let activeModel = { provider: config.provider, model: config.model };

  const imageProcessor = await getImageProcessor();
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
  const registry = createRegistry();
  const resolveActiveActor = async (): Promise<InteractiveMcpActor> => {
    const placed = await storage.scanSubmissions(
      { conversationId: conversation.id, status: "placed" },
      128,
      undefined,
      BACKGROUND_CONTEXT,
    );
    if (placed.next) return { kind: "ambiguous" };
    if (placed.items.length === 0) return { kind: "none" };
    const actors = new Set(
      placed.items.map((input) => input.requestId?.split(":")[0] ?? ""),
    );
    if (actors.size > 1) return { kind: "ambiguous" };
    const [only] = actors;
    return only ? { kind: "user", userId: only } : { kind: "none" };
  };
  const requestCommand = config.requestCommand;
  if (requestCommand) {
    registry.install(
      defineExtension({
        name: "coding-tools",
        tools: [
          createReadTool(imageProcessor ? { images: imageProcessor } : {}),
          createGrepTool(),
          createFindTool(),
          createLsTool(),
          createWriteTool(),
          createEditTool(),
          defineTool({
            name: "request_command",
            description:
              "Request an isolated command on the current worktree. Return the command receipt; approval and execution proceed separately.",
            parameters: obj({
              executable: str(),
              arguments: arr(str()),
              workingDirectory: str(),
            }),
            replay: "unsafe",
            execute: async (args, api) => {
              const actor = await resolveActiveActor();
              const actorId = actor.kind === "user" ? actor.userId : undefined;
              const receipt = await requestCommand(
                commandSchema.parse(args),
                String(api.taskId),
                actorId,
              );
              return {
                output: [{ type: "text", text: JSON.stringify(receipt) }],
              };
            },
          }),
        ],
      }),
    );
  } else {
    registry.install(
      imageProcessor
        ? createCodingTools({ images: imageProcessor })
        : CodingTools,
    );
  }
  if (imageProcessor)
    registry.install(createFitImagesExtension(imageProcessor));
  registry.install(createCodemodeExtension({ sandbox }));
  registry.install(createConcordGuardExtension());
  registry.install(questionExtension);
  registry.install(createConcordSubagentExtension());
  if (config.mcp && config.mcp.tools.length > 0) {
    registry.install(createConcordMcpExtension(config.mcp, resolveActiveActor));
  }
  registry.install(
    createConcordSkillsExtension({
      reviewedCommands: Boolean(requestCommand),
      systemContext: config.systemContext,
      loadSystemContext: config.loadSystemContext,
      loadWorkspaceSkills: config.loadWorkspaceSkills,
      lookupWorkspaceContext: config.lookupWorkspaceContext,
    }),
  );

  const env =
    config.worktreeDir === undefined
      ? config.env
      : new NodeExecutionEnv({ cwd: config.worktreeDir });
  const storage = await openNodeJsonlStorage(
    config.storageDir,
    BACKGROUND_CONTEXT,
  );
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      env: () => env,
      settings: {
        compaction: {
          enabled: true,
          reserveTokens: 16_384,
          keepRecentTokens: 20_000,
          backgroundTokens: 32_768,
        },
      },
    },
    BACKGROUND_CONTEXT,
  );
  const conversation = await harness.root(BACKGROUND_CONTEXT, {
    agent: {
      model: { provider: config.provider, modelId: config.model },
      cwd: env.cwd,
    },
  });
  const agentState = await conversation.agent(BACKGROUND_CONTEXT);
  const agentPatch: {
    cwd?: string;
    model?: { provider: string; modelId: string };
  } = {};
  if (agentState.cwd !== env.cwd) {
    agentPatch.cwd = env.cwd;
  }
  if (
    agentState.model?.provider !== config.provider ||
    agentState.model?.modelId !== config.model
  ) {
    agentPatch.model = { provider: config.provider, modelId: config.model };
  }
  if (agentPatch.cwd !== undefined || agentPatch.model !== undefined) {
    await conversation.configure(agentPatch, BACKGROUND_CONTEXT);
  }
  harness.resume();

  const activeContextWindow = () =>
    models.getModel(activeModel.provider, activeModel.model)?.contextWindow;
  const normalize = (view: ConversationView) =>
    normalizeConversationView(view, {
      contextWindow: activeContextWindow(),
    });

  async function snapshot() {
    const watch = await conversation.watch(BACKGROUND_CONTEXT);
    try {
      return normalize(watch.value);
    } finally {
      await watch.stop();
    }
  }

  return {
    conversation,
    async respond(taskId, response) {
      if (!/^[1-9]\d*$/.test(taskId) || !Number.isSafeInteger(Number(taskId)))
        return "not_found";
      const id = Number(taskId) as TaskId;
      const pending = (await snapshot()).pendingQuestions.find(
        (p) => p.taskId === taskId,
      );
      if (!pending) {
        const task = await storage.task(id, BACKGROUND_CONTEXT);
        if (
          task?.kind !== ToolTask.definition.name ||
          task.conversationId !== conversation.id
        )
          return "not_found";
        const input = task.input as ToolTaskInput;
        if (input.kind !== "model") return "not_found";
        const entry = await storage.entry(
          conversation.id,
          input.assistant,
          BACKGROUND_CONTEXT,
        );
        const message = entry?.entry.model?.[0];
        const isQuestion =
          message?.role === "assistant" &&
          message.content.some(
            (block) =>
              block.type === "toolCall" &&
              block.id === input.callId &&
              block.name === "question",
          );
        return isQuestion ? "closed" : "not_found";
      }
      if (!matchesQuestions(pending.questions, response)) return "invalid";
      return harness.signal(
        id,
        questionSignal,
        "response",
        response,
        BACKGROUND_CONTEXT,
      );
    },
    async submit(
      content: string,
      mode: "steer" | "follow-up" = "follow-up",
      actor?: string | Actor,
      submittedImages?: readonly WorkbenchImageInput[],
      nextModel?: ConfiguredModel,
    ) {
      if (nextModel) {
        await registerConfiguredModel(models, credentials, nextModel);
      }
      const targetModelRef = nextModel
        ? { provider: nextModel.provider, model: nextModel.model }
        : activeModel;

      const trimmedContent = content.trim();
      let expanded = "";
      if (trimmedContent) {
        const [availableSkills, mentionExpansion] = await Promise.all([
          resolveAvailableSkills(
            config.loadWorkspaceSkills,
            env,
            BACKGROUND_CONTEXT,
          ),
          expandMentionedContext(trimmedContent, env, BACKGROUND_CONTEXT),
        ]);
        const { invokedSkills } = expandInvokedSkills(
          trimmedContent,
          availableSkills,
        );
        const primedBlocks = [
          ...invokedSkills.map(formatSkillContentBlock),
          ...mentionExpansion.blocks,
        ];
        expanded =
          primedBlocks.length > 0
            ? `${trimmedContent}\n\n${primedBlocks.join("\n\n")}`
            : trimmedContent;
      }
      const actorId = typeof actor === "string" ? actor : actor?.id;
      const author =
        typeof actor === "object" && actor !== null
          ? { id: actor.id, name: actor.name, email: actor.email }
          : undefined;

      let submissionContent: string | (TextContent | ImageContent)[] = expanded;
      if (submittedImages && submittedImages.length > 0) {
        const targetModel = models.getModel(
          targetModelRef.provider,
          targetModelRef.model,
        );
        if (targetModel && !targetModel.input.includes("image")) {
          throw new WorkbenchImageError(
            "The active model does not support image inputs",
          );
        }
        const limits = targetModel
          ? imageLimits(targetModel)
          : DEFAULT_IMAGE_LIMITS;
        const blocks: (TextContent | ImageContent)[] = [];
        if (expanded) {
          blocks.push({ type: "text", text: expanded });
        }
        for (const image of submittedImages) {
          const bytes = Buffer.from(image.data, "base64");
          if (bytes.byteLength === 0) {
            throw new WorkbenchImageError("Attached image is empty");
          }
          if (bytes.byteLength > WORKBENCH_MAX_IMAGE_BYTES) {
            throw new WorkbenchImageError(
              `Attached image exceeds the ${Math.round(WORKBENCH_MAX_IMAGE_BYTES / (1024 * 1024))} MB size limit`,
            );
          }
          if (imageProcessor) {
            const fitted = await fitImage(
              bytes,
              image.mimeType,
              limits,
              imageProcessor,
            );
            if (fitted.kind === "omitted") {
              throw new WorkbenchImageError(
                fitted.note || "Attached image could not be decoded",
              );
            }
            blocks.push(fitted.image);
          } else {
            const detectedMime = detectImageMimeFromMagicBytes(bytes);
            if (!detectedMime) {
              throw new WorkbenchImageError(
                "Attached image could not be decoded",
              );
            }
            if (image.data.length > limits.maxBytes) {
              throw new WorkbenchImageError(
                "Attached image exceeds the model image size limit",
              );
            }
            blocks.push({
              type: "image",
              data: image.data,
              mimeType: detectedMime,
            });
          }
        }
        submissionContent = blocks;
      }

      if (nextModel) {
        await conversation.configure(
          { model: { provider: nextModel.provider, modelId: nextModel.model } },
          BACKGROUND_CONTEXT,
        );
        activeModel = { provider: nextModel.provider, model: nextModel.model };
      }

      const sub = await conversation.submit(
        {
          type: "input",
          content: submissionContent,
          ...(mode === "steer" ? { whenBusy: "steer" as const } : {}),
          ...(actorId
            ? { requestId: `${actorId}:${crypto.randomUUID()}` }
            : {}),
          ...(author
            ? { entry: { kind: "concord.user", data: { author } } }
            : {}),
        },
        BACKGROUND_CONTEXT,
      );
      return { submissionId: String(sub.id) };
    },
    async getEntryImage(entryId: string, imageIndex: number) {
      if (!Number.isInteger(imageIndex) || imageIndex < 0) return null;
      const parsedEntryId =
        workbenchNonNegativeIntParamSchema.safeParse(entryId);
      if (!parsedEntryId.success) return null;
      const found = await storage.entry(
        conversation.id,
        parsedEntryId.data as unknown as EntryId,
        BACKGROUND_CONTEXT,
      );
      if (
        !found ||
        (found.entry.kind !== "pi.user" && found.entry.kind !== "concord.user")
      ) {
        return null;
      }
      const entryImages = extractEntryImages(
        found.entry as unknown as Record<string, unknown>,
      );
      const target = entryImages[imageIndex];
      if (!target) return null;
      const safeMime = workbenchImageMimeTypeSchema.safeParse(target.mimeType);
      if (!safeMime.success) return null;
      return {
        data: Buffer.from(target.data, "base64"),
        mimeType: safeMime.data,
      };
    },
    async continue() {
      const sub = await conversation.submit(
        { type: "continue" },
        BACKGROUND_CONTEXT,
      );
      return { submissionId: String(sub.id) };
    },
    async compactAndContinue(instructions?: string) {
      const taskId = await conversation.compact(
        instructions,
        BACKGROUND_CONTEXT,
      );
      const done = (async () => {
        const settled = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
        const outcome = settled.state.outcome;
        if (outcome.status !== "completed") {
          const reason =
            outcome.error?.message ||
            outcome.reason ||
            `Compaction ended with status "${outcome.status}"`;
          throw new Error(reason);
        }
        const sub = await conversation.submit(
          { type: "continue" },
          BACKGROUND_CONTEXT,
        );
        return { submissionId: String(sub.id) };
      })();
      return { taskId: String(taskId), done };
    },
    async setModel(next) {
      const provider = next.provider.trim();
      const model = next.model.trim();
      await registerConfiguredModel(models, credentials, {
        ...next,
        provider,
        model,
      });
      await conversation.configure(
        { model: { provider, modelId: model } },
        BACKGROUND_CONTEXT,
      );
      activeModel = { provider, model };
    },
    getModel() {
      return activeModel;
    },
    async abort() {
      await conversation.abort(BACKGROUND_CONTEXT);
    },
    async compact(instructions?: string) {
      const taskId = await conversation.compact(
        instructions,
        BACKGROUND_CONTEXT,
      );
      return { taskId: String(taskId) };
    },
    snapshot,
    async subscribe(
      onUpdate: (view: InteractiveThreadView) => void,
      options?: InteractiveSubscribeOptions,
    ) {
      const watch = await conversation.watch(BACKGROUND_CONTEXT);
      let stopped = false;
      onUpdate(normalize(watch.value));
      watch.start(async (call) => {
        if (call.kind === "value") {
          onUpdate(normalize(call.value));
        } else if (call.kind === "failed") {
          options?.onError?.(call.error);
        }
      });
      void watch.closed.then((end) => {
        if (stopped || end.kind === "stopped") return;
        options?.onEnd?.(end);
      });
      return async () => {
        if (stopped) return;
        stopped = true;
        await watch.stop();
      };
    },
    async close() {
      try {
        await harness.close(BACKGROUND_CONTEXT);
      } finally {
        config.closeEnvironment?.();
      }
    },
  };
}
