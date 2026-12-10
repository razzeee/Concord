import type { GetApiWorkspacesWorkspaceIdDraftsDraftIdAiReview200Report } from "@/api/generated/models";

export type StoryAiReport =
  NonNullable<GetApiWorkspacesWorkspaceIdDraftsDraftIdAiReview200Report>;

export type StoryFindingCategory =
  | "acceptance_gap"
  | "requirement_conflict"
  | "design_conflict"
  | "risk"
  | "recommendation";

export type StorySectionKey = "description" | "acceptance_criteria";

export interface StoryTextBlock {
  section: StorySectionKey;
  index: number;
  kind: "paragraph" | "list_item" | "heading" | "code";
  raw: string;
  /** Plain text content for quote matching and inline highlight slicing. */
  text: string;
  /** Optional list marker (e.g. "-", "*", "1.") when kind === "list_item". */
  marker?: string;
}

export interface QuoteMatch {
  section: StorySectionKey;
  blockIndex: number;
  start: number;
  end: number;
}

export interface StoryInlineFinding {
  id: string;
  category: StoryFindingCategory;
  regionLabel: string;
  title: string;
  detail: string;
  draftQuote?: string;
  draftContentHash: string;
  contextRevision: string | null;
  requirement?: { quote: string; path: string } | undefined;
  designObject?: {
    name: string;
    sourceId: string;
    snapshotId: string;
    objectId: string;
    artifactRevision?: string | null;
  };
  targetSection: StorySectionKey;
  match: QuoteMatch | null;
  addAction?:
    | {
        area: string;
        label: string;
        text: string;
      }
    | undefined;
}

/**
 * Splits a story section's Markdown into discrete blocks (paragraphs, list items,
 * headings, fenced code) so AI findings can anchor directly beneath the exact
 * sentence or criterion they cite.
 */
export function parseStoryBlocks(
  markdown: string,
  section: StorySectionKey,
): StoryTextBlock[] {
  const trimmed = markdown.trim();
  if (!trimmed) return [];

  const lines = trimmed.split(/\r?\n/);
  const blocks: StoryTextBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = /^(`{3,}|~{3,})/.exec(line.trim());
    if (fence) {
      const marker = fence[1]![0]!;
      const start = i;
      i += 1;
      while (
        i < lines.length &&
        !new RegExp(`^\\s*${marker}{${fence[1]!.length},}\\s*$`).test(lines[i]!)
      ) {
        i += 1;
      }
      if (i < lines.length) i += 1;
      const raw = lines.slice(start, i).join("\n");
      blocks.push({
        section,
        index: blocks.length,
        kind: "code",
        raw,
        text: raw,
      });
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (heading) {
      blocks.push({
        section,
        index: blocks.length,
        kind: "heading",
        raw: line,
        text: heading[2]!.trim(),
      });
      i += 1;
      continue;
    }

    // List item (unordered or ordered, including continuation lines)
    const listMatch = /^\s*([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (listMatch) {
      const marker = listMatch[1]!;
      const parts = [listMatch[2]!.trim()];
      const rawLines = [line];
      i += 1;
      while (
        i < lines.length &&
        lines[i]!.trim() !== "" &&
        !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]!) &&
        !/^\s*(#{1,6}\s+|`{3,}|~{3,})/.test(lines[i]!)
      ) {
        parts.push(lines[i]!.trim());
        rawLines.push(lines[i]!);
        i += 1;
      }
      blocks.push({
        section,
        index: blocks.length,
        kind: "list_item",
        marker,
        raw: rawLines.join("\n"),
        text: parts.join(" "),
      });
      continue;
    }

    // Paragraph (collect consecutive non-empty, non-list, non-heading lines)
    const paraLines = [line.trim()];
    const rawLines = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]!) &&
      !/^\s*(#{1,6}\s+|`{3,}|~{3,})/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!.trim());
      rawLines.push(lines[i]!);
      i += 1;
    }
    blocks.push({
      section,
      index: blocks.length,
      kind: "paragraph",
      raw: rawLines.join("\n"),
      text: paraLines.join(" "),
    });
  }

  return blocks;
}

/**
 * Finds the start/end character offsets of `quote` within `text`, tolerating
 * whitespace differences, leading list markers, and letter casing.
 */
export function findQuoteInText(
  text: string,
  quote: string,
): { start: number; end: number } | null {
  const cleanedQuote = quote
    .trim()
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .trim();
  if (cleanedQuote.length < 4) return null;

  // 1. Exact substring match
  const exactIdx = text.indexOf(cleanedQuote);
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + cleanedQuote.length };
  }

  // 2. Case-insensitive exact match
  const lowerText = text.toLowerCase();
  const lowerQuote = cleanedQuote.toLowerCase();
  const ciIdx = lowerText.indexOf(lowerQuote);
  if (ciIdx !== -1) {
    return { start: ciIdx, end: ciIdx + cleanedQuote.length };
  }

  // 3. Whitespace-collapsed case-insensitive match with index mapping back to original text
  const normalizedChars: string[] = [];
  const originalIndices: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      if (!prevSpace && normalizedChars.length > 0) {
        normalizedChars.push(" ");
        originalIndices.push(i);
        prevSpace = true;
      }
    } else {
      normalizedChars.push(ch.toLowerCase());
      originalIndices.push(i);
      prevSpace = false;
    }
  }
  const normText = normalizedChars.join("");
  const normQuote = cleanedQuote.toLowerCase().replace(/\s+/g, " ").trim();
  const normIdx = normText.indexOf(normQuote);
  if (normIdx !== -1) {
    const start = originalIndices[normIdx]!;
    const lastNormIdx = normIdx + normQuote.length - 1;
    const end = (originalIndices[lastNormIdx] ?? start) + 1;
    return { start, end };
  }

  return null;
}

export function locateQuoteInBlocks(
  blocks: StoryTextBlock[],
  quote?: string,
): QuoteMatch | null {
  if (!quote || !quote.trim()) return null;
  for (const block of blocks) {
    const found = findQuoteInText(block.text, quote);
    if (found) {
      return {
        section: block.section,
        blockIndex: block.index,
        start: found.start,
        end: found.end,
      };
    }
  }
  return null;
}

/**
 * Projects an AI story review report into unified, quote-anchored inline findings
 * aligned with the story's Description and Acceptance criteria blocks.
 */
export function buildStoryInlineFindings(
  report: StoryAiReport,
  descriptionBlocks: StoryTextBlock[],
  criteriaBlocks: StoryTextBlock[],
): StoryInlineFinding[] {
  const allBlocks = [...descriptionBlocks, ...criteriaBlocks];
  const items: StoryInlineFinding[] = [];

  report.storyFindings?.forEach((finding, index) => {
    const isGap = finding.kind === "acceptance_gap";
    const match = locateQuoteInBlocks(allBlocks, finding.draftQuote);
    items.push({
      id: `story-finding-${index}`,
      category: isGap ? "acceptance_gap" : "requirement_conflict",
      regionLabel: isGap ? "Acceptance criteria gap" : "Requirement conflict",
      title: isGap ? "Acceptance criteria gap" : "Requirement conflict",
      detail: finding.detail,
      draftQuote: finding.draftQuote,
      draftContentHash: report.draftContentHash,
      contextRevision: report.contextRevision,
      requirement: finding.requirement
        ? { quote: finding.requirement.quote, path: finding.requirement.path }
        : undefined,
      targetSection:
        match?.section ?? (isGap ? "acceptance_criteria" : "description"),
      match,
      addAction: isGap
        ? {
            area: "acceptance_criteria",
            label: "Add to acceptance criteria",
            text: finding.detail,
          }
        : undefined,
    });
  });

  report.storyDesignConflicts?.forEach((conflict, index) => {
    const match = locateQuoteInBlocks(allBlocks, conflict.draftQuote);
    items.push({
      id: `design-conflict-${index}`,
      category: "design_conflict",
      regionLabel: "Design conflict",
      title: "Design conflict",
      detail: conflict.detail,
      draftQuote: conflict.draftQuote,
      draftContentHash: report.draftContentHash,
      contextRevision: report.contextRevision,
      designObject: {
        name: conflict.object.name,
        sourceId: conflict.object.sourceId,
        snapshotId: conflict.object.snapshotId,
        objectId: conflict.object.objectId,
        artifactRevision: conflict.object.artifactRevision,
      },
      targetSection: match?.section ?? "description",
      match,
    });
  });

  report.storyRisks?.forEach((risk, index) => {
    const match = locateQuoteInBlocks(allBlocks, risk.draftQuote);
    items.push({
      id: `story-risk-${index}`,
      category: "risk",
      regionLabel: "Story risks",
      title: "Risk",
      detail: risk.detail,
      draftQuote: risk.draftQuote,
      draftContentHash: report.draftContentHash,
      contextRevision: report.contextRevision,
      targetSection: match?.section ?? "acceptance_criteria",
      match,
    });
  });

  report.recommendations?.forEach((rec, index) => {
    const targetSection: StorySectionKey =
      rec.area === "acceptance_criteria"
        ? "acceptance_criteria"
        : "description";
    items.push({
      id: `recommendation-${index}`,
      category: "recommendation",
      regionLabel: "Recommendation",
      title: rec.title,
      detail: rec.detail,
      draftContentHash: report.draftContentHash,
      contextRevision: report.contextRevision,
      targetSection,
      match: null,
      addAction: {
        area: rec.area,
        label:
          rec.area === "acceptance_criteria"
            ? "Add to acceptance criteria"
            : "Add to description",
        text: `${rec.title}: ${rec.detail}`,
      },
    });
  });

  const sectionOrder: Record<StorySectionKey, number> = {
    description: 0,
    acceptance_criteria: 1,
  };

  return items.sort((a, b) => {
    const secDiff =
      sectionOrder[a.targetSection] - sectionOrder[b.targetSection];
    if (secDiff !== 0) return secDiff;
    const aAnchored = a.match ? 0 : 1;
    const bAnchored = b.match ? 0 : 1;
    if (aAnchored !== bAnchored) return aAnchored - bAnchored;
    if (a.match && b.match) {
      if (a.match.blockIndex !== b.match.blockIndex)
        return a.match.blockIndex - b.match.blockIndex;
      if (a.match.start !== b.match.start) return a.match.start - b.match.start;
    }
    return 0;
  });
}
