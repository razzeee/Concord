import { parseContextSnapshot } from "@werkli/context";
import {
  documentDirectories,
  type Capability,
  type WorkspaceImportWarning,
} from "@werkli/contracts";
import { stringify } from "yaml";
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
    .replace(/^-+|-+$/g, "");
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
  let candidate = base;
  for (let suffix = 2; usedIds.has(candidate); suffix += 1) {
    const tag = `-${suffix}`;
    candidate = `${base.slice(0, MAX_SLUG_LENGTH - tag.length).replace(/-+$/g, "")}${tag}`;
  }
  usedIds.add(candidate);
  return candidate;
}

function featureOwners(
  record: ExternalIssueRecord,
  importingUser: string,
): string[] {
  const assignees = record.assignees.map((a) => a.name.trim()).filter(Boolean);
  if (assignees.length > 0) return Array.from(new Set(assignees));
  if (record.reporter?.trim()) return [record.reporter.trim()];
  return [importingUser.trim() || "werkli-importer"];
}

export interface ContextBatchMapOptions {
  existingFiles: readonly { path: string; content: string }[];
  importingUser: string;
  storyOwner: string;
  verifiedAccounts: ReadonlyMap<number, string>;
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
    workflow?: {
      status: string;
      milestone: string | null;
      unresolvedAssignees: ExternalIssueRecord["assignees"];
    };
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
  const featureIdByExternal = new Map<string, string>();

  for (const artifact of existingParsed) {
    if (artifact.id) usedIds.add(artifact.id);
    const src = artifact.properties.external_source;
    const extId = artifact.properties.external_id;
    if (typeof src === "string" && typeof extId === "string") {
      existingExternalKeys.add(`${src}\0${extId}`);
      if (artifact.type === "feature" && artifact.id) {
        featureIdByExternal.set(`${src}\0${extId}`, artifact.id);
      }
    }
  }

  const rawStories = records.filter((record) => record.kind === "story");
  const storyIds = new Set(rawStories.map((story) => story.externalId));
  const subtasksByParent = new Map<string, ExternalIssueRecord[]>();
  for (const sub of records) {
    if (sub.kind !== "subtask") continue;
    if (sub.parentExternalId && storyIds.has(sub.parentExternalId)) {
      const list = subtasksByParent.get(sub.parentExternalId) ?? [];
      list.push(sub);
      subtasksByParent.set(sub.parentExternalId, list);
    } else {
      rawStories.push({
        ...sub,
        kind: "story",
        parentExternalId: sub.epicExternalId ?? null,
      });
      storyIds.add(sub.externalId);
    }
  }

  let skippedExistingCount = 0;
  type File = MappedContextBatch["files"][number];
  function toFile(
    record: ExternalIssueRecord,
    kind: File["kind"],
    markdown: string,
    parentId?: string,
  ): File {
    const { externalId, externalUrl } = record;
    const title = record.title.trim() || `Imported ${kind} ${externalId}`;
    const id = allocateUniqueId(record.keyPrefix, title, usedIds);
    const { folder, capability } = documentDirectories[kind];
    const assignees = new Set<string>();
    const unresolvedAssignees: ExternalIssueRecord["assignees"] = [];
    if (kind === "story") {
      for (const identity of record.assignees) {
        const handle =
          record.provider !== "jira" &&
          typeof identity.id === "number" &&
          Number.isSafeInteger(identity.id) &&
          identity.id > 0
            ? options.verifiedAccounts.get(identity.id)
            : undefined;
        if (handle) assignees.add(handle);
        else unresolvedAssignees.push(identity);
      }
    }
    const frontmatter = stringify(
      {
        werkli_version: 1,
        id,
        type: kind,
        title,
        status: record.status,
        owners:
          kind === "story"
            ? [options.storyOwner]
            : featureOwners(record, options.importingUser),
        delivery:
          kind === "story"
            ? { status: "not-started", assignees: [...assignees] }
            : undefined,
        capabilities: [capability],
        relationships: parentId ? [{ type: "part-of", target: parentId }] : [],
        external_source: record.provider,
        external_id: externalId,
        external_url: externalUrl,
        external_status: kind === "feature" ? record.externalStatus : undefined,
        external_labels: record.labels,
        external_milestone:
          kind === "feature" ? record.milestone || undefined : undefined,
      },
      { blockQuote: false, lineWidth: 0 },
    );
    return {
      path: `${folder}/${id}.md`,
      stableId: id,
      ...(kind === "story" && {
        workflow: {
          status: record.externalStatus,
          milestone: record.milestone,
          unresolvedAssignees,
        },
      }),
      externalUrl,
      content: `---\n${frontmatter}---\n${markdown}\n`,
      kind,
      externalId,
    };
  }

  const validationWarnings: WorkspaceImportWarning[] = [];
  const droppedFeatureIds = new Set<string>();
  function validate(candidates: File[]) {
    if (!candidates.length) return candidates;
    const byPath = new Map(candidates.map((file) => [file.path, file]));
    const { artifacts } = parseContextSnapshot(
      [...options.existingFiles, ...candidates],
      options.enabledCapabilities,
    );
    const invalidPaths = new Set<string>();
    for (const { path, errors } of artifacts) {
      const file = byPath.get(path);
      if (!file || !errors.length) continue;
      invalidPaths.add(path);
      if (file.kind === "feature") droppedFeatureIds.add(file.stableId);
      validationWarnings.push({
        externalId: file.externalId,
        code: errors[0]!.code,
        message: errors.map((e) => e.message).join("; "),
      });
    }
    return candidates.filter((file) => !invalidPaths.has(file.path));
  }

  const features: File[] = [];
  for (const feature of records) {
    if (feature.kind !== "feature") continue;
    const key = `${feature.provider}\0${feature.externalId}`;
    if (existingExternalKeys.has(key)) {
      skippedExistingCount += 1;
      continue;
    }
    const body =
      closeUnclosedFences(
        demoteTopLevelHeadings(
          (feature.bodyMarkdown ?? "").replace(/\r\n/g, "\n").trim(),
        ),
      ) ||
      `Imported from ${feature.provider} (${feature.externalId}): [${feature.externalUrl}](${feature.externalUrl}).`;
    const file = toFile(feature, "feature", body);
    featureIdByExternal.set(key, file.stableId);
    features.push(file);
  }

  const candidates = rawStories.length ? validate(features) : features;
  for (const story of rawStories) {
    const key = `${story.provider}\0${story.externalId}`;
    if (existingExternalKeys.has(key)) {
      skippedExistingCount +=
        1 + (subtasksByParent.get(story.externalId)?.length ?? 0);
      continue;
    }
    let parentId: string | undefined;
    if (story.parentExternalId) {
      const parentKey = `${story.provider}\0${story.parentExternalId}`;
      parentId = featureIdByExternal.get(parentKey);
      if (!parentId) {
        warnings.push({
          externalId: story.externalId,
          code: "missing_parent_feature",
          message: `Parent feature ${story.parentExternalId} was not found; imported as an unlinked story.`,
        });
      } else if (droppedFeatureIds.has(parentId)) {
        validationWarnings.push({
          externalId: story.externalId,
          code: "missing_parent_feature",
          message: `Parent feature ${parentId} failed validation; imported as an unlinked story.`,
        });
        parentId = undefined;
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

    const markdown = `## Description\n\n${description}\n\n## Acceptance criteria\n\n${normalized.acceptanceCriteria}`;
    candidates.push(toFile(story, "story", markdown, parentId));
  }

  let validCandidates = candidates;
  for (let pass = 0; pass < 3 && validCandidates.length; pass++) {
    const valid = validate(validCandidates);
    if (valid.length === validCandidates.length) break;
    validCandidates = valid;
  }

  for (const file of validCandidates) {
    for (const { name, id } of file.workflow?.unresolvedAssignees ?? []) {
      warnings.push({
        externalId: file.externalId,
        code: "unresolved_assignee",
        message:
          `No verified member match for ${name}${id == null ? "" : ` (${id})`}. Choose an Assignee in Story details.`.slice(
            0,
            2000,
          ),
      });
    }
  }
  return {
    files: validCandidates,
    importedFeatureCount: validCandidates.filter((f) => f.kind === "feature")
      .length,
    importedStoryCount: validCandidates.filter((f) => f.kind === "story")
      .length,
    skippedExistingCount,
    warnings: [...warnings, ...validationWarnings],
  };
}
