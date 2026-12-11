import { parseContextSnapshot } from "@concord/context";
import type { Capability, WorkspaceImportWarning } from "@concord/contracts";
import {
  closeUnclosedFences,
  demoteTopLevelHeadings,
  normalizeImportedStoryBody,
} from "./markdown.js";
import type { ExternalIssueRecord } from "./types.js";

const MAX_SLUG_LENGTH = 80;

function slugifySegment(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

function allocateUniqueId(
  keyPrefix: string,
  title: string,
  usedIds: Set<string>,
): string {
  const prefix = slugifySegment(keyPrefix) || "item";
  const titleSlug = slugifySegment(title);
  const rawBase = titleSlug ? `${prefix}-${titleSlug}` : prefix;
  const base = rawBase.slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, "") || prefix;
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  for (let suffix = 2; ; suffix += 1) {
    const tag = `-${suffix}`;
    const candidate = `${base.slice(0, MAX_SLUG_LENGTH - tag.length).replace(/-+$/g, "")}${tag}`;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

function yamlScalar(value: string): string {
  return JSON.stringify(value);
}

function renderFrontmatter(fields: {
  id: string;
  type: "feature" | "story";
  title: string;
  status: "proposed" | "archived" | "deprecated";
  owners: string[];
  relationships: Array<{ type: "part-of"; target: string }>;
  externalSource: string;
  externalId: string;
  externalUrl: string;
  externalStatus: string;
  externalLabels: string[];
  externalMilestone: string | null;
}): string {
  const lines: string[] = [
    "---",
    "concord_version: 1",
    `id: ${fields.id}`,
    `type: ${fields.type}`,
    `title: ${yamlScalar(fields.title)}`,
    `status: ${fields.status}`,
    "owners:",
    ...fields.owners.map((o) => `  - ${yamlScalar(o)}`),
    "capabilities:",
    "  - product",
  ];
  if (fields.relationships.length === 0) {
    lines.push("relationships: []");
  } else {
    lines.push("relationships:");
    for (const rel of fields.relationships) {
      lines.push(`  - type: ${rel.type}`);
      lines.push(`    target: ${rel.target}`);
    }
  }
  lines.push(`external_source: ${yamlScalar(fields.externalSource)}`);
  lines.push(`external_id: ${yamlScalar(fields.externalId)}`);
  lines.push(`external_url: ${yamlScalar(fields.externalUrl)}`);
  lines.push(`external_status: ${yamlScalar(fields.externalStatus)}`);
  if (fields.externalLabels.length === 0) {
    lines.push("external_labels: []");
  } else {
    lines.push("external_labels:");
    for (const label of fields.externalLabels) {
      lines.push(`  - ${yamlScalar(label)}`);
    }
  }
  if (fields.externalMilestone) {
    lines.push(`external_milestone: ${yamlScalar(fields.externalMilestone)}`);
  }
  lines.push("---");
  return lines.join("\n");
}

function resolveOwners(
  record: ExternalIssueRecord,
  importingUser: string,
): string[] {
  const assignees = record.assignees.map((a) => a.trim()).filter(Boolean);
  if (assignees.length > 0) return Array.from(new Set(assignees));
  if (record.reporter?.trim()) return [record.reporter.trim()];
  return [importingUser.trim() || "concord-importer"];
}

export interface ContextBatchMapOptions {
  existingFiles: readonly { path: string; content: string }[];
  importingUser: string;
  enabledCapabilities: readonly Capability[];
}

export interface MappedContextBatch {
  files: Array<{
    path: string;
    content: string;
    stableId: string;
    externalUrl: string;
    kind: "feature" | "story";
    externalId: string;
  }>;
  importedFeatureCount: number;
  importedStoryCount: number;
  skippedExistingCount: number;
  warnings: WorkspaceImportWarning[];
}

export function mapExternalIssuesToContextBatch(
  records: readonly ExternalIssueRecord[],
  options: ContextBatchMapOptions,
): MappedContextBatch {
  const warnings: WorkspaceImportWarning[] = [];
  const existingParsed = parseContextSnapshot(
    options.existingFiles,
    options.enabledCapabilities,
  ).artifacts;

  const usedIds = new Set<string>();
  const existingExternalKeys = new Set<string>();
  const existingFeatureIdByExternal = new Map<string, string>();

  for (const artifact of existingParsed) {
    if (artifact.id) usedIds.add(artifact.id);
    const src = artifact.properties.external_source;
    const extId = artifact.properties.external_id;
    if (typeof src === "string" && typeof extId === "string") {
      existingExternalKeys.add(`${src}\0${extId}`);
      if (artifact.type === "feature" && artifact.id) {
        existingFeatureIdByExternal.set(`${src}\0${extId}`, artifact.id);
      }
    }
  }

  const rawFeatures: ExternalIssueRecord[] = [];
  const rawStories: ExternalIssueRecord[] = [];
  const rawSubtasks: ExternalIssueRecord[] = [];
  const storyByExternalId = new Map<string, ExternalIssueRecord>();

  for (const record of records) {
    if (record.kind === "feature") rawFeatures.push(record);
    else if (record.kind === "subtask") rawSubtasks.push(record);
    else {
      rawStories.push(record);
      storyByExternalId.set(record.externalId, record);
    }
  }

  const subtasksByParent = new Map<string, ExternalIssueRecord[]>();
  for (const sub of rawSubtasks) {
    if (sub.parentExternalId && storyByExternalId.has(sub.parentExternalId)) {
      const list = subtasksByParent.get(sub.parentExternalId) ?? [];
      list.push(sub);
      subtasksByParent.set(sub.parentExternalId, list);
    } else {
      const promoted: ExternalIssueRecord = {
        ...sub,
        kind: "story",
        parentExternalId: sub.epicExternalId ?? null,
      };
      rawStories.push(promoted);
      storyByExternalId.set(sub.externalId, promoted);
    }
  }

  let skippedExistingCount = 0;
  const featureIdByExternal = new Map<string, string>(
    existingFeatureIdByExternal,
  );
  const candidates: MappedContextBatch["files"] = [];

  for (const feature of rawFeatures) {
    const key = `${feature.provider}\0${feature.externalId}`;
    if (existingExternalKeys.has(key)) {
      skippedExistingCount += 1;
      continue;
    }
    const title =
      feature.title.trim() || `Imported feature ${feature.externalId}`;
    const id = allocateUniqueId(feature.keyPrefix, title, usedIds);
    featureIdByExternal.set(key, id);

    const body =
      closeUnclosedFences(
        demoteTopLevelHeadings(
          (feature.bodyMarkdown ?? "").replace(/\r\n/g, "\n").trim(),
        ),
      ) ||
      `Imported from ${feature.provider} (${feature.externalId}): [${feature.externalUrl}](${feature.externalUrl}).`;
    const frontmatter = renderFrontmatter({
      id,
      type: "feature",
      title,
      status: feature.status,
      owners: resolveOwners(feature, options.importingUser),
      relationships: [],
      externalSource: feature.provider,
      externalId: feature.externalId,
      externalUrl: feature.externalUrl,
      externalStatus: feature.externalStatus,
      externalLabels: feature.labels,
      externalMilestone: feature.milestone,
    });
    candidates.push({
      path: `context/product/features/${id}.md`,
      stableId: id,
      externalUrl: feature.externalUrl,
      content: `${frontmatter}\n${body}\n`,
      kind: "feature",
      externalId: feature.externalId,
    });
  }

  for (const story of rawStories) {
    const key = `${story.provider}\0${story.externalId}`;
    if (existingExternalKeys.has(key)) {
      skippedExistingCount +=
        1 + (subtasksByParent.get(story.externalId)?.length ?? 0);
      continue;
    }
    const title = story.title.trim() || `Imported story ${story.externalId}`;
    const id = allocateUniqueId(story.keyPrefix, title, usedIds);

    const relationships: Array<{ type: "part-of"; target: string }> = [];
    if (story.parentExternalId) {
      const parentKey = `${story.provider}\0${story.parentExternalId}`;
      const parentFeatureId = featureIdByExternal.get(parentKey);
      if (parentFeatureId) {
        relationships.push({ type: "part-of", target: parentFeatureId });
      } else {
        warnings.push({
          externalId: story.externalId,
          code: "missing_parent_feature",
          message: `Parent feature ${story.parentExternalId} was not found; imported as an unlinked story.`,
        });
      }
    }

    const normalized = normalizeImportedStoryBody(story.bodyMarkdown, {
      provider: story.provider,
      externalId: story.externalId,
      externalUrl: story.externalUrl,
    });
    if (normalized.truncated) {
      warnings.push({
        externalId: story.externalId,
        code: "body_truncated",
        message:
          "Issue description exceeded 500 KB and was truncated with a link to the source issue.",
      });
    }

    let description = normalized.description;
    const subtasks = subtasksByParent.get(story.externalId) ?? [];
    if (subtasks.length > 0) {
      const checklist = subtasks
        .map((sub) => {
          const checked = sub.status === "archived" ? "x" : " ";
          return `- [${checked}] ${sub.externalId}: ${sub.title.trim()}`;
        })
        .join("\n");
      description = `${description}\n\n### Subtasks\n\n${checklist}`;
    }

    const frontmatter = renderFrontmatter({
      id,
      type: "story",
      title,
      status: story.status,
      owners: resolveOwners(story, options.importingUser),
      relationships,
      externalSource: story.provider,
      externalId: story.externalId,
      externalUrl: story.externalUrl,
      externalStatus: story.externalStatus,
      externalLabels: story.labels,
      externalMilestone: story.milestone,
    });

    const markdown = `## Description\n\n${description}\n\n## Acceptance criteria\n\n${normalized.acceptanceCriteria}\n`;
    candidates.push({
      path: `context/product/stories/${id}.md`,
      stableId: id,
      externalUrl: story.externalUrl,
      content: `${frontmatter}\n${markdown}`,
      kind: "story",
      externalId: story.externalId,
    });
  }

  const featureCandidates = candidates.filter((c) => c.kind === "feature");
  let storyCandidates = candidates.filter((c) => c.kind === "story");

  const droppedFeatureIds = new Set<string>();
  const validFeatures: typeof candidates = [];
  if (featureCandidates.length > 0) {
    const featureByPath = new Map(featureCandidates.map((c) => [c.path, c]));
    const parsedFeatures = parseContextSnapshot(
      [...options.existingFiles, ...featureCandidates],
      options.enabledCapabilities,
    ).artifacts;
    const invalidFeaturePaths = new Set<string>();
    for (const artifact of parsedFeatures) {
      if (!featureByPath.has(artifact.path)) continue;
      if (artifact.errors.length > 0) {
        invalidFeaturePaths.add(artifact.path);
        if (artifact.id) droppedFeatureIds.add(artifact.id);
        const item = featureByPath.get(artifact.path)!;
        warnings.push({
          externalId: item.externalId,
          code: artifact.errors[0]?.code ?? "invalid_artifact",
          message: artifact.errors.map((e) => e.message).join("; "),
        });
      }
    }
    for (const f of featureCandidates) {
      if (!invalidFeaturePaths.has(f.path)) validFeatures.push(f);
    }
  }

  if (droppedFeatureIds.size > 0) {
    storyCandidates = storyCandidates.map((c) => {
      let updated = c.content;
      for (const fid of droppedFeatureIds) {
        const pattern = new RegExp(
          `relationships:\\n  - type: part-of\\n    target: ${fid}\\n`,
        );
        if (pattern.test(updated)) {
          updated = updated.replace(pattern, "relationships: []\n");
          warnings.push({
            externalId: c.externalId,
            code: "missing_parent_feature",
            message: `Parent feature ${fid} failed validation; imported as an unlinked story.`,
          });
        }
      }
      return updated === c.content ? c : { ...c, content: updated };
    });
  }

  let validCandidates = [...validFeatures, ...storyCandidates];
  for (let pass = 0; pass < 3; pass += 1) {
    if (validCandidates.length === 0) break;
    const candidateByPath = new Map(validCandidates.map((c) => [c.path, c]));
    const parsed = parseContextSnapshot(
      [...options.existingFiles, ...validCandidates],
      options.enabledCapabilities,
    ).artifacts;
    const invalidPaths = new Set<string>();
    for (const artifact of parsed) {
      if (!candidateByPath.has(artifact.path)) continue;
      if (artifact.errors.length > 0) {
        invalidPaths.add(artifact.path);
        const item = candidateByPath.get(artifact.path)!;
        warnings.push({
          externalId: item.externalId,
          code: artifact.errors[0]?.code ?? "invalid_artifact",
          message: artifact.errors.map((e) => e.message).join("; "),
        });
      }
    }
    if (invalidPaths.size === 0) break;
    validCandidates = validCandidates.filter((c) => !invalidPaths.has(c.path));
  }

  return {
    files: validCandidates,
    importedFeatureCount: validCandidates.filter((f) => f.kind === "feature")
      .length,
    importedStoryCount: validCandidates.filter((f) => f.kind === "story")
      .length,
    skippedExistingCount,
    warnings,
  };
}
