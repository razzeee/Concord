import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createRegistry,
  defineExtension,
  Harness,
  section,
  type Conversation,
  type ConversationView,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { createConfiguredModels } from "./pi-durable.js";

export interface RepoDiscoveredSkill {
  name: string;
  path: string;
  content: string;
}

/** Discovers repo-local AGENTS.md / CLAUDE.md and SKILL.md files from a git worktree. */
export function discoverRepoSkills(worktreeDir: string): RepoDiscoveredSkill[] {
  const found: RepoDiscoveredSkill[] = [];
  const seen = new Set<string>();

  const addFile = (absPath: string, fallbackName: string) => {
    if (seen.has(absPath) || !existsSync(absPath)) return;
    try {
      const st = statSync(absPath);
      if (!st.isFile() || st.size === 0 || st.size > 64_000) return;
      const content = readFileSync(absPath, "utf8").trim();
      if (!content) return;
      seen.add(absPath);
      const rel = relative(worktreeDir, absPath);
      const nameMatch = /^name:\s*(.+)$/m.exec(content);
      const name = nameMatch ? nameMatch[1]!.trim().replace(/^["']|["']$/g, "") : fallbackName;
      found.push({ name, path: rel, content: content.slice(0, 8_000) });
    } catch { /* ignore unreadable files */ }
  };

  addFile(join(worktreeDir, "AGENTS.md"), "AGENTS.md");
  addFile(join(worktreeDir, "CLAUDE.md"), "CLAUDE.md");

  for (const root of [".agents/skills", ".claude/skills", "skills"]) {
    const dir = join(worktreeDir, root);
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          addFile(join(dir, entry.name, "SKILL.md"), entry.name);
        } else if (entry.isFile() && entry.name === "SKILL.md") {
          addFile(join(dir, entry.name), root);
        }
      }
    } catch { /* ignore */ }
  }
  return found;
}

export function createConcordSkillsExtension(input: {
  worktreeDir: string;
  systemContext?: string;
  workspaceSkills?: Array<{ name: string; description?: string; instructions: string }>;
}) {
  return defineExtension({
    name: "concord-context",
    sections: [
      section("concord-preamble", () => [
        "You are a Concord interactive coding agent running inside an isolated git worktree.",
        "Use your coding tools (`read`, `write`, `edit`, `bash`) to inspect the repository, implement changes cleanly, and verify your work.",
        "Keep edits focused, idiomatic, and ready to commit and push as a pull request.",
        ...(input.systemContext ? ["", input.systemContext] : []),
      ].join("\n"), { tag: false }),
      section("concord-skills", () => {
        const blocks: string[] = [];
        for (const sk of input.workspaceSkills ?? []) {
          blocks.push(`### Workspace Skill: ${sk.name}${sk.description ? ` — ${sk.description}` : ""}\n${sk.instructions}`);
        }
        const repoSkills = discoverRepoSkills(input.worktreeDir);
        for (const sk of repoSkills) {
          blocks.push(`### Repository Skill (${sk.path}): ${sk.name}\n${sk.content}`);
        }
        return blocks.length > 0 ? `Active Skills & Project Instructions:\n\n${blocks.join("\n\n")}` : "";
      }),
    ],
  });
}

export interface NormalizedTranscriptItem {
  id: string;
  kind: "user" | "assistant" | "tool_call" | "tool_result" | "system";
  text: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  timestamp?: string;
}

export interface InteractiveThreadView {
  busy: boolean;
  streamingText: string;
  activeTools: Array<{ id: string; name: string; status: string; output?: string }>;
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
      const obj = b as Record<string, unknown>;
      if (obj.type === "text" && typeof obj.text === "string") parts.push(obj.text);
      else if (obj.type === "thinking" && typeof obj.thinking === "string") parts.push(`[thinking] ${obj.thinking}`);
    }
  }
  return parts.join("\n").trim();
}

export function normalizeConversationView(view: ConversationView): InteractiveThreadView {
  const items: NormalizedTranscriptItem[] = [];
  const rawEntries = (view as unknown as { entries?: Array<Record<string, unknown>> }).entries ?? [];
  for (const entry of rawEntries) {
    const id = String(entry.id ?? items.length);
    const kind = String(entry.kind ?? "");
    const timestamp = typeof entry.createdAt === "number"
      ? new Date(entry.createdAt).toISOString()
      : typeof entry.createdAt === "string"
        ? entry.createdAt
        : undefined;
    if (kind === "pi.user") {
      const content = entry.model ?? (entry.data as Record<string, unknown> | undefined)?.content ?? "";
      const text = extractModelText(content) || (typeof content === "string" ? content : "");
      if (text) items.push({ id, kind: "user", text, timestamp });
    } else if (kind === "pi.assistant") {
      const blocks = Array.isArray(entry.model) ? (entry.model as Array<Record<string, unknown>>) : [];
      const textParts: string[] = [];
      for (const b of blocks) {
        if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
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
            text: typeof args === "string" ? args : JSON.stringify(args, null, 2),
            timestamp,
          });
        }
      }
      if (textParts.length > 0) {
        items.push({ id, kind: "assistant", text: textParts.join("\n\n"), timestamp });
      }
    } else if (kind === "pi.tool-result") {
      const data = (entry.data ?? {}) as Record<string, unknown>;
      const text = extractModelText(entry.model) || (typeof data.output === "string" ? data.output : "");
      items.push({
        id,
        kind: "tool_result",
        toolName: typeof data.toolName === "string" ? data.toolName : typeof data.name === "string" ? data.name : "tool",
        toolCallId: typeof data.toolCallId === "string" ? data.toolCallId : undefined,
        isError: Boolean(data.isError),
        text: text.slice(0, 6_000),
        timestamp,
      });
    }
  }

  const docs = (view as unknown as { docs?: Record<string, Record<string, unknown>> }).docs ?? {};
  const live = (docs["pi.live"] ?? {}) as Record<string, unknown>;
  const inbox = (docs["pi.inbox"] ?? {}) as Record<string, unknown>;
  const run = live.run as Record<string, unknown> | undefined;
  const generation = live.generation as Record<string, unknown> | undefined;
  const partial = generation?.partial as Record<string, unknown> | undefined;
  const streamingText = partial ? extractModelText(partial.content ?? partial) : "";

  const activeTools: Array<{ id: string; name: string; status: string; output?: string }> = [];
  const rawTools = (live.tools ?? {}) as Record<string, Record<string, unknown>>;
  if (rawTools && typeof rawTools === "object") {
    for (const [tid, t] of Object.entries(rawTools)) {
      if (!t || typeof t !== "object") continue;
      activeTools.push({
        id: tid,
        name: String(t.name ?? t.toolName ?? "tool"),
        status: String(t.status ?? "running"),
        output: typeof t.output === "string" ? t.output.slice(-2000) : undefined,
      });
    }
  }

  const queuedList = Array.isArray(inbox.items) ? inbox.items : Array.isArray(inbox.queued) ? inbox.queued : [];
  const runFailure = live.runFailure && typeof live.runFailure === "object"
    ? {
        reason: String((live.runFailure as Record<string, unknown>).reason ?? "failed"),
        detail: typeof (live.runFailure as Record<string, unknown>).detail === "string"
          ? String((live.runFailure as Record<string, unknown>).detail)
          : undefined,
      }
    : null;

  return {
    busy: Boolean(run),
    streamingText,
    activeTools,
    queuedInputs: queuedList.length,
    runFailure,
    items,
  };
}

export interface InteractiveSessionHandle {
  conversation: Conversation;
  submit(content: string, mode?: "steer" | "follow-up"): Promise<{ submissionId: string }>;
  abort(): Promise<void>;
  snapshot(): Promise<InteractiveThreadView>;
  subscribe(onUpdate: (view: InteractiveThreadView) => void): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

export async function openInteractivePiSession(config: {
  storageDir: string;
  worktreeDir: string;
  provider: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  systemContext?: string;
  workspaceSkills?: Array<{ name: string; description?: string; instructions: string }>;
}): Promise<InteractiveSessionHandle> {
  const models = await createConfiguredModels({
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
  });
  const registry = createRegistry();
  registry.install(CodingTools);
  registry.install(createConcordSkillsExtension({
    worktreeDir: config.worktreeDir,
    systemContext: config.systemContext,
    workspaceSkills: config.workspaceSkills,
  }));

  const env = new NodeExecutionEnv({ cwd: config.worktreeDir });
  const storage = await openNodeJsonlStorage(config.storageDir, BACKGROUND_CONTEXT);
  const harness = await Harness.open(storage, { models, registry, env: () => env }, BACKGROUND_CONTEXT);
  const conversation = await harness.root(BACKGROUND_CONTEXT, {
    agent: {
      model: { provider: config.provider, modelId: config.model },
      cwd: config.worktreeDir,
    },
  });
  harness.resume();

  return {
    conversation,
    async submit(content: string, mode: "steer" | "follow-up" = "follow-up") {
      const sub = await conversation.submit(
        mode === "steer"
          ? { type: "input", content, whenBusy: "steer" }
          : { type: "input", content },
        BACKGROUND_CONTEXT,
      );
      return { submissionId: String(sub.id) };
    },
    async abort() {
      const watch = await conversation.watch(BACKGROUND_CONTEXT);
      try {
        const docs = (watch.value as unknown as { docs?: Record<string, Record<string, unknown>> }).docs ?? {};
        const live = (docs["pi.live"] ?? {}) as Record<string, unknown>;
        const run = live.run as { taskId?: string } | undefined;
        if (run?.taskId && typeof (harness as unknown as { abortTask?: (id: string, ctx: unknown) => Promise<void> }).abortTask === "function") {
          await (harness as unknown as { abortTask: (id: string, ctx: unknown) => Promise<void> }).abortTask(run.taskId, BACKGROUND_CONTEXT);
        }
      } finally {
        await watch.stop();
      }
    },
    async snapshot() {
      const watch = await conversation.watch(BACKGROUND_CONTEXT);
      try {
        return normalizeConversationView(watch.value);
      } finally {
        await watch.stop();
      }
    },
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
      await harness.close(BACKGROUND_CONTEXT);
    },
  };
}
