import {
  BACKGROUND_CONTEXT,
  type Context,
} from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  AssistantEntry,
  configure,
  createRegistry,
  defineExtension,
  defineSignal,
  type SignalResult,
  type TaskId,
  type ToolTaskInput,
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
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import {
  CodingTools,
  createCodingTools,
  createReadTool,
  createWriteTool,
  createEditTool,
  type ImageProcessor,
} from "@earendil-works/pi-durable/tools";
import { arr, obj, str } from "@earendil-works/pi-schema";
import {
  actorSchema,
  commandSchema,
  matchesQuestions,
  pendingQuestionSchema,
  questionParametersSchema,
  questionResponseSchema,
  type Actor,
  type Command,
  type PendingQuestion,
  type QuestionResponse,
  type WorkbenchSkillSummary,
} from "@concord/contracts";
import {
  createConfiguredModelsWithStore,
  registerConfiguredModel,
  type ConfiguredModel,
} from "./pi-durable.js";
import {
  discoverWorktreeContext,
  expandInvokedSkills,
  findSkillByReference,
  formatAvailableSkillsCatalog,
  formatSkillContentBlock,
  mergeAvailableSkills,
  summarizeInteractiveSkill,
  type InteractiveSkill,
  type WorkspaceSkillInput,
} from "./skills.js";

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
  loadWorkspaceSkills?: () => Promise<WorkspaceSkillInput[]>;
}) {
  return defineExtension({
    name: "concord-context",
    sections: [
      section(
        "concord-preamble",
        () =>
          [
            "You are a Concord interactive coding agent working in a git worktree.",
            input.reviewedCommands
              ? "Use read, write and edit for files. Use request_command with an exact executable, argument list and relative working directory for commands. Its receipt identifies the frozen inputs and policy decision."
              : "Use your coding tools (`read`, `write`, `edit`, `bash`), `codemode` for multi-step scripts, and `subagent` for delegated reviews/research.",
            "Keep edits focused, idiomatic, and ready to commit and push as a pull request.",
            ...(input.systemContext ? ["", input.systemContext] : []),
          ].join("\n"),
        { tag: false },
      ),
      section("concord-project-instructions", async ({ env }, context) => {
        if (!env) return "";
        const { projectInstructions } = await discoverWorktreeContext(
          env,
          context,
        );
        if (projectInstructions.length === 0) return "";
        const blocks = projectInstructions.map(
          (doc) => `### Project Instructions (${doc.path})\n${doc.content}`,
        );
        return blocks.join("\n\n");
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

export interface NormalizedTranscriptItem {
  id: string;
  kind: "user" | "assistant" | "tool_call" | "tool_result" | "system";
  text: string;
  author?: Actor;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  timestamp?: string;
}

export interface InteractiveThreadView {
  pendingQuestions: PendingQuestion[];
  busy: boolean;
  streamingText: string;
  activeTools: Array<{
    id: string;
    name: string;
    status: string;
    output?: string;
  }>;
  queuedInputs: number;
  runFailure?: { reason: string; detail?: string } | null;
  items: NormalizedTranscriptItem[];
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

export function normalizeConversationView(
  view: ConversationView,
): InteractiveThreadView {
  const items: NormalizedTranscriptItem[] = [];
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
      if (text)
        items.push({
          id,
          kind: "user",
          text,
          ...(author ? { author } : {}),
          timestamp,
        });
    } else if (kind === "pi.compaction") {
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
    } else if (kind === "pi.assistant") {
      const textParts: string[] = [];
      for (const msg of modelMessages) {
        const blocks = Array.isArray(msg.content)
          ? (msg.content as Array<Record<string, unknown>>)
          : [msg];
        for (const b of blocks) {
          if (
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
  const run = live.run as Record<string, unknown> | undefined;
  const generation = live.generation as Record<string, unknown> | undefined;
  const partial = generation?.partial as Record<string, unknown> | undefined;
  const streamingText = partial
    ? extractModelText(partial.content ?? partial)
    : "";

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
  const runFailure =
    live.runFailure && typeof live.runFailure === "object"
      ? {
          reason: String(
            (live.runFailure as Record<string, unknown>).reason ?? "failed",
          ),
          detail:
            typeof (live.runFailure as Record<string, unknown>).detail ===
            "string"
              ? String((live.runFailure as Record<string, unknown>).detail)
              : undefined,
        }
      : null;

  return {
    busy: Boolean(run),
    streamingText,
    activeTools,
    pendingQuestions,
    queuedInputs: queuedList.length,
    runFailure,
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

export interface InteractiveSessionHandle {
  respond(taskId: string, response: QuestionResponse): Promise<SignalResult>;
  conversation: Conversation;
  submit(
    content: string,
    mode?: "steer" | "follow-up",
    actor?: string | Actor,
  ): Promise<{ submissionId: string }>;
  setModel(next: ConfiguredModel): Promise<void>;
  getModel(): { provider: string; model: string };
  abort(): Promise<void>;
  compact(instructions?: string): Promise<{ taskId: string }>;
  snapshot(): Promise<InteractiveThreadView>;
  subscribe(
    onUpdate: (view: InteractiveThreadView) => void,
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

export async function openInteractivePiSession(
  config: ConfiguredModel & {
    storageDir: string;
    closeEnvironment?: () => void;
    systemContext?: string;
    loadWorkspaceSkills?: () => Promise<WorkspaceSkillInput[]>;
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

  const images = await getImageProcessor();
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
  const registry = createRegistry();
  const requestCommand = config.requestCommand;
  if (requestCommand) {
    registry.install(
      defineExtension({
        name: "coding-tools",
        tools: [
          createReadTool(images ? { images } : {}),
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
              const placed = await storage.scanSubmissions(
                { conversationId: conversation.id, status: "placed" },
                128,
                undefined,
                BACKGROUND_CONTEXT,
              );
              const actors = new Set(
                placed.items.map((input) => input.requestId?.split(":")[0]),
              );
              const actorId =
                !placed.next && actors.size === 1 ? [...actors][0] : undefined;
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
    registry.install(images ? createCodingTools({ images }) : CodingTools);
  }
  if (images) registry.install(createFitImagesExtension(images));
  registry.install(createCodemodeExtension({ sandbox }));
  registry.install(createConcordGuardExtension());
  registry.install(questionExtension);
  registry.install(createConcordSubagentExtension());
  registry.install(
    createConcordSkillsExtension({
      reviewedCommands: Boolean(requestCommand),
      systemContext: config.systemContext,
      loadWorkspaceSkills: config.loadWorkspaceSkills,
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
  if ((await conversation.agent(BACKGROUND_CONTEXT)).cwd !== env.cwd) {
    await conversation.configure({ cwd: env.cwd }, BACKGROUND_CONTEXT);
  }
  harness.resume();

  async function snapshot() {
    const watch = await conversation.watch(BACKGROUND_CONTEXT);
    try {
      return normalizeConversationView(watch.value);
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
    ) {
      const availableSkills = await resolveAvailableSkills(
        config.loadWorkspaceSkills,
        env,
        BACKGROUND_CONTEXT,
      );
      const { expanded } = expandInvokedSkills(content, availableSkills);
      const actorId = typeof actor === "string" ? actor : actor?.id;
      const author =
        typeof actor === "object" && actor !== null
          ? { id: actor.id, name: actor.name, email: actor.email }
          : undefined;
      const sub = await conversation.submit(
        {
          type: "input",
          content: expanded,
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
    async setModel(next) {
      await registerConfiguredModel(models, credentials, next);
      await conversation.configure(
        { model: { provider: next.provider, modelId: next.model } },
        BACKGROUND_CONTEXT,
      );
      activeModel = { provider: next.provider, model: next.model };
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
    async subscribe(onUpdate: (view: InteractiveThreadView) => void) {
      const watch = await conversation.watch(BACKGROUND_CONTEXT);
      onUpdate(normalizeConversationView(watch.value));
      watch.start(async (call) => {
        if (call.kind === "value") {
          onUpdate(normalizeConversationView(call.value));
        }
      });
      return async () => {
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
