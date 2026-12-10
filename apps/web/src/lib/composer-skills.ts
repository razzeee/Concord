import type { GetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdSkills200Item } from "@/api/generated/models";
import { replaceWorkbenchPromptBlocks } from "@concord/contracts";

export type ComposerSkill =
  GetApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdSkills200Item;

export type ComposerTrigger = {
  kind: "skill" | "slash";
  query: string;
  rangeStart: number;
  rangeEnd: number;
};

export type ComposerMenuItem =
  | {
      kind: "skill";
      id: string;
      skill: ComposerSkill;
      label: string;
      description: string;
    }
  | {
      kind: "command";
      id: string;
      command: "compact";
      label: string;
      description: string;
    };

export function parseCompactCommand(
  input: string,
): { instructions?: string } | null {
  const trimmed = input.trim();
  const match = /^\/compact(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  const instructions = match[1]?.trim();
  return instructions ? { instructions } : {};
}

export function detectComposerTrigger(
  text: string,
  cursor: number,
): ComposerTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));

  let rangeStart = safeCursor;
  while (rangeStart > 0 && !/\s/.test(text[rangeStart - 1]!)) {
    rangeStart -= 1;
  }

  let rangeEnd = safeCursor;
  while (rangeEnd < text.length && !/\s/.test(text[rangeEnd]!)) {
    rangeEnd += 1;
  }

  const token = text.slice(rangeStart, rangeEnd);
  if (!token || safeCursor <= rangeStart) return null;

  const prefix = token[0];
  if (prefix === "$") {
    const query = text.slice(rangeStart + 1, safeCursor);
    return { kind: "skill", query, rangeStart, rangeEnd };
  }

  if (prefix === "/") {
    if (token.indexOf("/", 1) !== -1) return null;
    const rawQuery = text.slice(rangeStart + 1, safeCursor);
    const query = rawQuery.replace(/^skill:/i, "");
    return { kind: "slash", query, rangeStart, rangeEnd };
  }

  return null;
}

function scoreField(value: string, query: string, base: number): number | null {
  const haystack = value.toLowerCase();
  if (!haystack) return null;
  if (haystack === query) return base;
  if (haystack.startsWith(query)) return base + 2;
  const idx = haystack.indexOf(query);
  if (idx !== -1) {
    const prev = idx > 0 ? haystack[idx - 1]! : "";
    if (prev === "-" || prev === "_" || prev === " " || prev === "/") {
      return base + 4;
    }
    return base + 6;
  }
  return null;
}

export function rankComposerSkills(
  skills: readonly ComposerSkill[],
  rawQuery: string,
  limit = 20,
): ComposerSkill[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return skills.slice(0, limit);
  }
  const scored: Array<{ skill: ComposerSkill; score: number }> = [];
  for (const skill of skills) {
    const scores = [
      scoreField(skill.id, query, 0),
      scoreField(skill.name, query, 1),
      scoreField(skill.description, query, 20),
    ].filter((s): s is number => s !== null);
    if (scores.length > 0) {
      scored.push({ skill, score: Math.min(...scores) });
    }
  }
  scored.sort(
    (a, b) => a.score - b.score || a.skill.id.localeCompare(b.skill.id),
  );
  return scored.slice(0, limit).map((entry) => entry.skill);
}

export function buildComposerMenuItems(
  trigger: ComposerTrigger,
  skills: readonly ComposerSkill[],
  options?: { enableCompact?: boolean },
): ComposerMenuItem[] {
  const prefix = trigger.kind === "slash" ? "/" : "$";
  const items: ComposerMenuItem[] = [];

  if (
    trigger.kind === "slash" &&
    trigger.rangeStart === 0 &&
    options?.enableCompact !== false
  ) {
    const query = trigger.query.trim().toLowerCase();
    const matchesCompact =
      !query ||
      scoreField("compact", query, 0) !== null ||
      scoreField("summarize context", query, 10) !== null;
    if (matchesCompact) {
      items.push({
        kind: "command",
        id: "command:compact",
        command: "compact",
        label: "/compact",
        description:
          "Compact earlier conversation context (optional instructions)",
      });
    }
  }

  for (const skill of rankComposerSkills(skills, trigger.query)) {
    items.push({
      kind: "skill",
      id: `skill:${skill.id}`,
      skill,
      label: `${prefix}${skill.id}`,
      description:
        skill.description ||
        (skill.source === "repo" ? "Repository skill" : "Workspace skill"),
    });
  }

  return items;
}

export function replaceComposerTrigger(
  text: string,
  trigger: ComposerTrigger,
  replacement: string,
): { text: string; cursor: number } {
  let end = trigger.rangeEnd;
  if (replacement.endsWith(" ") && text[end] === " ") {
    end += 1;
  }
  const nextText = `${text.slice(0, trigger.rangeStart)}${replacement}${text.slice(end)}`;
  return {
    text: nextText,
    cursor: trigger.rangeStart + replacement.length,
  };
}

export interface ParsedSkillMessage {
  displayText: string;
  loadedSkills: Array<{ name: string; source?: string }>;
}

export function parseInvokedSkillBlocks(text: string): ParsedSkillMessage {
  const loadedSkills: Array<{ name: string; source?: string }> = [];
  const seen = new Set<string>();
  const displayText = replaceWorkbenchPromptBlocks(
    text,
    (block, tag, attrStr) => {
      if (tag !== "skill_content") return block;
      const nameMatch = /\bname="([^"]+)"/.exec(attrStr);
      const sourceMatch = /\bsource="([^"]+)"/.exec(attrStr);
      const name = nameMatch?.[1];
      if (name && !seen.has(name)) {
        seen.add(name);
        loadedSkills.push({
          name,
          ...(sourceMatch?.[1] ? { source: sourceMatch[1] } : {}),
        });
      }
      return "\n";
    },
  ).trim();

  return { displayText, loadedSkills };
}
