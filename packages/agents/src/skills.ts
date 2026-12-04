import {
  BACKGROUND_CONTEXT,
  type Context,
} from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { WorkbenchSkillSummary } from "@concord/contracts";

export interface WorkspaceSkillInput {
  id?: string;
  name: string;
  description?: string;
  instructions: string;
}

export interface InteractiveSkill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  source: "workspace" | "repo";
  path?: string;
}

export interface ProjectInstructionFile {
  name: string;
  path: string;
  content: string;
}

export interface WorktreeSkillContext {
  projectInstructions: ProjectInstructionFile[];
  skills: InteractiveSkill[];
}

const MAX_SKILL_FILE_BYTES = 64_000;
const MAX_PROJECT_INSTRUCTION_CHARS = 16_000;
const MAX_SKILL_INSTRUCTION_CHARS = 24_000;

export function slugifySkillName(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "skill";
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function extractYamlField(
  source: string,
  key: string,
  allowMultiline: boolean,
): string {
  const match = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(source);
  if (!match) return "";
  const inline = match[1]!.trim();
  if (inline && (!allowMultiline || !/^[|>]-?$/.test(inline))) {
    return unquoteYamlScalar(inline);
  }
  if (!allowMultiline) return "";
  const afterKey = source.slice(match.index + match[0].length);
  const lines: string[] = [];
  for (const line of afterKey.split(/\r?\n/)) {
    if (!line) continue;
    if (/^[ \t]+/.test(line)) {
      lines.push(line.trim());
    } else {
      break;
    }
  }
  return lines.join(" ").trim();
}

export function parseSkillDocument(
  raw: string,
  fallbackName: string,
): { name: string; description: string; instructions: string } {
  const trimmed = raw.trim();
  const fm = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const metadataSource = fm ? fm[1]! : trimmed;
  const instructions = (fm ? fm[2]!.trim() : "") || trimmed;
  const name = extractYamlField(metadataSource, "name", false) || fallbackName;
  const description = extractYamlField(
    metadataSource,
    "description",
    Boolean(fm),
  );

  return {
    name: name.slice(0, 120),
    description: description.slice(0, 500),
    instructions: instructions.slice(0, MAX_SKILL_INSTRUCTION_CHARS),
  };
}

async function readSafeWorktreeText(
  env: ExecutionEnv,
  path: string,
  context: Context,
): Promise<string | null> {
  const reader = await env.openBinaryReader(path, { noFollow: true }, context);
  if (!reader.ok) return null;
  try {
    const info = await reader.value.info(context);
    if (!info.ok || !info.value.size || info.value.size > MAX_SKILL_FILE_BYTES)
      return null;
    const bytes = await reader.value.read(0, info.value.size, context);
    if (!bytes.ok) return null;
    const content = new TextDecoder().decode(bytes.value).trim();
    return content || null;
  } finally {
    await reader.value.close(BACKGROUND_CONTEXT);
  }
}

export async function discoverWorktreeContext(
  env: ExecutionEnv,
  context: Context,
): Promise<WorktreeSkillContext> {
  const projectInstructions: ProjectInstructionFile[] = [];
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const content = await readSafeWorktreeText(env, file, context);
    if (content) {
      projectInstructions.push({
        name: file,
        path: file,
        content: content.slice(0, MAX_PROJECT_INSTRUCTION_CHARS),
      });
    }
  }

  const skills: InteractiveSkill[] = [];
  const seenIds = new Set<string>();
  const worktree = await env.canonicalPath(".", context);
  if (!worktree.ok) {
    return { projectInstructions, skills };
  }

  const addSkillFile = async (path: string, fallbackName: string) => {
    const raw = await readSafeWorktreeText(env, path, context);
    if (!raw) return;
    const parsed = parseSkillDocument(raw, fallbackName);
    const id = slugifySkillName(parsed.name || fallbackName);
    if (seenIds.has(id)) return;
    seenIds.add(id);
    skills.push({
      id,
      name: parsed.name,
      description: parsed.description,
      instructions: parsed.instructions,
      source: "repo",
      path,
    });
  };

  for (const root of [".agents/skills", ".claude/skills", "skills"]) {
    const canonical = await env.canonicalPath(root, context);
    const expected = await env.joinPath([worktree.value, root], context);
    if (!canonical.ok || !expected.ok || canonical.value !== expected.value)
      continue;
    const entries = await env.listDir(root, context);
    if (!entries.ok) continue;
    for (const entry of entries.value) {
      if (entry.kind === "directory") {
        await addSkillFile(`${root}/${entry.name}/SKILL.md`, entry.name);
      } else if (entry.kind === "file" && entry.name === "SKILL.md") {
        await addSkillFile(`${root}/SKILL.md`, root);
      }
    }
  }

  return { projectInstructions, skills };
}

export function mergeAvailableSkills(
  workspaceSkills: readonly WorkspaceSkillInput[],
  repoSkills: readonly InteractiveSkill[],
): InteractiveSkill[] {
  const byId = new Map<string, InteractiveSkill>();
  for (const sk of workspaceSkills) {
    const id = slugifySkillName(sk.id ?? sk.name);
    if (!sk.instructions.trim()) continue;
    byId.set(id, {
      id,
      name: sk.name.trim(),
      description: (sk.description ?? "").trim(),
      instructions: sk.instructions
        .trim()
        .slice(0, MAX_SKILL_INSTRUCTION_CHARS),
      source: "workspace",
    });
  }
  for (const sk of repoSkills) {
    byId.set(sk.id, sk);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function summarizeInteractiveSkill(
  skill: InteractiveSkill,
): WorkbenchSkillSummary {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    source: skill.source,
    path: skill.path ?? null,
  };
}

export function findSkillByReference(
  skills: readonly InteractiveSkill[],
  reference: string,
): InteractiveSkill | undefined {
  const cleaned = reference
    .trim()
    .replace(/^[$@]/, "")
    .replace(/^\/(?:skill:)?/i, "");
  if (!cleaned) return undefined;
  const targetSlug = slugifySkillName(cleaned);
  return skills.find(
    (s) =>
      s.id === targetSlug ||
      s.id.toLowerCase() === cleaned.toLowerCase() ||
      slugifySkillName(s.name) === targetSlug,
  );
}

export function extractInvokedSkillIds(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const tokenRegex =
    /(?:^|[\s(])(\$([a-zA-Z0-9][a-zA-Z0-9._-]*)|\/(?:skill:)?([a-zA-Z0-9][a-zA-Z0-9._-]*))(?![/\w-])/g;
  for (const match of text.matchAll(tokenRegex)) {
    const rawId = (match[2] ?? match[3] ?? "").replace(/[.,;:!?)]+$/, "");
    if (!rawId) continue;
    const slug = slugifySkillName(rawId);
    if (!seen.has(slug)) {
      seen.add(slug);
      found.push(slug);
    }
  }
  return found;
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replaceAll('"', "&quot;");
}

export function formatSkillContentBlock(skill: InteractiveSkill): string {
  const attrs = [
    `name="${escapeXmlAttr(skill.id)}"`,
    `source="${escapeXmlAttr(skill.source)}"`,
    ...(skill.path ? [`path="${escapeXmlAttr(skill.path)}"`] : []),
  ].join(" ");
  const safeBody = skill.instructions.replace(
    /<\/skill_content>/gi,
    "&lt;/skill_content&gt;",
  );
  return `<skill_content ${attrs}>\n${safeBody}\n</skill_content>`;
}

export function expandInvokedSkills(
  content: string,
  availableSkills: readonly InteractiveSkill[],
): { expanded: string; invokedSkills: InteractiveSkill[] } {
  const referenced = extractInvokedSkillIds(content);
  if (referenced.length === 0 || availableSkills.length === 0) {
    return { expanded: content, invokedSkills: [] };
  }
  const invokedSkills: InteractiveSkill[] = [];
  const seen = new Set<string>();
  for (const ref of referenced) {
    const skill = findSkillByReference(availableSkills, ref);
    if (skill && !seen.has(skill.id)) {
      seen.add(skill.id);
      invokedSkills.push(skill);
    }
  }
  if (invokedSkills.length === 0) {
    return { expanded: content, invokedSkills: [] };
  }
  const blocks = invokedSkills.map(formatSkillContentBlock).join("\n\n");
  return {
    expanded: `${content}\n\n${blocks}`,
    invokedSkills,
  };
}

export function formatAvailableSkillsCatalog(
  skills: readonly InteractiveSkill[],
): string {
  if (skills.length === 0) return "";
  const entries = skills.map((sk) =>
    [
      "  <skill>",
      `    <id>${escapeXmlText(sk.id)}</id>`,
      `    <name>${escapeXmlText(sk.name)}</name>`,
      `    <source>${sk.source}</source>`,
      ...(sk.description
        ? [`    <description>${escapeXmlText(sk.description)}</description>`]
        : []),
      "  </skill>",
    ].join("\n"),
  );
  return [
    "Skills provide specialized instructions and workflows for specific tasks.",
    "Use the `skill` tool with the skill `id` to load a skill's full instructions when a task matches its description or when the user asks for it.",
    "When the user invokes a skill directly (such as `$skill-id` or `/skill-id`), its instructions appear in the message as a `<skill_content>` block; a skill already provided that way does not need to be loaded again.",
    "<available_skills>",
    ...entries,
    "</available_skills>",
  ].join("\n");
}
