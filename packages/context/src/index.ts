import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { editableArtifactFields } from "./editable.js";
export { editableArtifactFields } from "./editable.js";
import { parsePenpotReviewTarget } from "@werkli/contracts";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { Nodes } from "mdast";
import { SKIP, visit } from "unist-util-visit";
import { diff3Merge } from "node-diff3";
import { isMap, isSeq, parseDocument } from "yaml";
import { projectStoryMarkdown } from "./story.js";
import { createContextTargetResolver } from "./targets.js";
export { createContextTargetResolver } from "./targets.js";
export {
  projectStoryMarkdown,
  recordStoryDelivery,
  storyCriterionPassages,
  updateStoryMarkdown,
} from "./story.js";
import {
  documentDirectories,
  storyDeliverySchema,
  artifactRelationshipTypeSchema,
  artifactStatusSchema,
  artifactTypeSchema,
  capabilitySchema,
  idSchema,
  type ArtifactLink,
  type ArtifactRelationship,
  type ArtifactRelationshipType,
  type ArtifactStatus,
  type ArtifactType,
  type ArtifactValidationError,
  type Capability,
  type ContextArtifact,
  type ContextDraftConflict,
  type DraftArtifactInput,
  type RepositorySnapshotFile,
} from "@werkli/contracts";

export {
  artifactRelationshipTypeSchema,
  artifactStatusSchema,
  artifactTypeSchema,
} from "@werkli/contracts";
export type {
  ArtifactRelationshipType,
  ArtifactStatus,
  ArtifactType,
  ContextArtifact,
  ContextDraftConflict,
} from "@werkli/contracts";

const canonicalDirectories = new Map(
  artifactTypeSchema.options.map((type) => {
    const { folder, capability } = documentDirectories[type];
    return [String(folder), { type, capability }];
  }),
);

const capabilityValues = new Set<string>(capabilitySchema.options);
const relationshipValues = new Set<string>(
  artifactRelationshipTypeSchema.options,
);
const statusValues = new Set<string>(artifactStatusSchema.options);
const artifactTypeValues = new Set<string>(artifactTypeSchema.options);

function error(
  errors: ArtifactValidationError[],
  code: string,
  message: string,
  field?: string,
) {
  errors.push({ code, message, ...(field ? { field } : {}) });
}

function frontMatter(content: string, errors: ArtifactValidationError[]) {
  const opening = /^---\r?\n/.exec(content);
  if (!opening) {
    error(
      errors,
      "missing_front_matter",
      "Canonical artifacts must begin with YAML front matter",
    );
    return { properties: {} as Record<string, unknown>, markdown: content };
  }
  const remainder = content.slice(opening[0].length);
  const closing = /\r?\n---(?:\r?\n|$)/.exec(remainder);
  if (!closing) {
    error(
      errors,
      "invalid_front_matter",
      "YAML front matter is missing its closing delimiter",
    );
    return { properties: {} as Record<string, unknown>, markdown: content };
  }
  const source = remainder.slice(0, closing.index);
  const markdown = remainder.slice(closing.index + closing[0].length);
  const document = parseDocument(source);
  if (document.errors.length > 0) {
    error(
      errors,
      "invalid_front_matter",
      document.errors[0]?.message ?? "YAML front matter is invalid",
    );
    return { properties: {} as Record<string, unknown>, markdown };
  }
  const parsed = document.toJS() as unknown;
  let value: unknown;
  try {
    value = JSON.parse(JSON.stringify(parsed)) as unknown;
  } catch {
    error(
      errors,
      "invalid_front_matter",
      "YAML front matter must not contain circular aliases",
    );
    return { properties: {} as Record<string, unknown>, markdown };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    error(
      errors,
      "invalid_front_matter",
      "YAML front matter must be a mapping",
    );
    return { properties: {} as Record<string, unknown>, markdown };
  }
  return { properties: value as Record<string, unknown>, markdown };
}

export function storyScopeChanged(
  before: Pick<ContextArtifact, "properties" | "markdown">,
  after: Pick<ContextArtifact, "properties" | "markdown">,
) {
  function scope({ properties }: typeof before) {
    const fields = { ...properties };
    for (const key of ["delivery", "status", "owners"]) delete fields[key];
    if (fields.werkli_version === 1) delete fields.werkli_version;
    if (Array.isArray(fields.relationships) && !fields.relationships.length)
      delete fields.relationships;
    return fields;
  }
  return (
    before.markdown !== after.markdown ||
    !isDeepStrictEqual(scope(before), scope(after))
  );
}

export function storyHistoryChange(previous: string, current: string) {
  const errors: ArtifactValidationError[] = [];
  const before = frontMatter(previous, errors);
  const after = frontMatter(current, errors);
  if (
    errors.length ||
    before.properties.type !== "story" ||
    after.properties.type !== "story" ||
    typeof before.properties.id !== "string" ||
    before.properties.id !== after.properties.id
  )
    return;
  const scopeChanged = storyScopeChanged(before, after);
  const team = (value: unknown) =>
    value === undefined
      ? { status: undefined, assignees: [] }
      : storyDeliverySchema.safeParse(value).data;
  const oldTeam = team(before.properties.delivery);
  const newTeam = team(after.properties.delivery);
  if (!oldTeam || !newTeam) return;
  const withDefaults = (value: unknown) =>
    value && typeof value === "object" ? { assignees: [], ...value } : value;
  if (
    !isDeepStrictEqual(
      withDefaults(before.properties.delivery),
      withDefaults(after.properties.delivery),
    )
  ) {
    if (!isDeepStrictEqual(oldTeam, newTeam)) {
      const previousHandles = new Set(
        oldTeam.assignees.map((handle) => handle.toLowerCase()),
      );
      const currentHandles = new Set(
        newTeam.assignees.map((handle) => handle.toLowerCase()),
      );
      return {
        kind:
          oldTeam.status !== newTeam.status
            ? "status"
            : scopeChanged
              ? "scope"
              : "assignment",
        added: newTeam.assignees.filter(
          (handle) => !previousHandles.has(handle.toLowerCase()),
        ),
        removed: oldTeam.assignees.filter(
          (handle) => !currentHandles.has(handle.toLowerCase()),
        ),
      };
    }
    return;
  }
  if (scopeChanged) return { kind: "scope", added: [] };
  return { kind: "administrative", added: [] };
}

export function storyAssignmentChanges(
  history: RepositorySnapshotFile["storyAssignmentHistory"] | null,
  revision: unknown,
) {
  if (!history || typeof revision !== "string") return;
  const boundary = history.findIndex((entry) => entry.revision === revision);
  return boundary < 0 ? undefined : history.slice(0, boundary + 1);
}

export function hasAssignee(team: readonly string[], handle: string) {
  return team.some((member) => member.toLowerCase() === handle.toLowerCase());
}

export function renderStoryDelivery(
  content: string,
  status: ReturnType<typeof storyDeliverySchema.parse>["status"],
  assignment?: string | string[],
) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) throw new Error("Missing Story front matter");
  const document = parseDocument(match[1]!);
  const fields = document.toJS();
  if (document.errors.length || fields?.type !== "story")
    throw new Error("Invalid Story front matter");
  const assignees =
    fields.delivery === undefined
      ? []
      : storyDeliverySchema.parse(fields.delivery).assignees;
  if (typeof assignment === "string" && !hasAssignee(assignees, assignment))
    assignees.push(assignment);
  document.setIn(["delivery", "status"], status);
  if (assignment || fields.delivery === undefined)
    document.setIn(
      ["delivery", "assignees"],
      Array.isArray(assignment) ? assignment : assignees,
    );
  return `---\n${document.toString({ lineWidth: 0 })}---\n${content.slice(match[0].length)}`;
}

export function renderContextArtifact(
  baseContent: string,
  input: DraftArtifactInput,
) {
  const opening = /^---\r?\n/.exec(baseContent);
  const remainder = opening ? baseContent.slice(opening[0].length) : "";
  const closing = opening ? /\r?\n---(?:\r?\n|$)/.exec(remainder) : null;
  const source = closing ? remainder.slice(0, closing.index) : "";
  const document = parseDocument(source);
  const value = document.toJS();
  if (
    document.errors.length > 0 ||
    (value !== null && (typeof value !== "object" || Array.isArray(value)))
  ) {
    throw new Error("Base artifact front matter is invalid");
  }
  if (
    value?.werkli_version === undefined &&
    value?.concord_version === undefined
  ) {
    document.set("werkli_version", 1);
  }
  if (input.type === "story" && !baseContent)
    document.set("delivery", { status: "not-started", assignees: [] });
  if (input.type === "story" && input.targetRepositoryId !== undefined) {
    if (input.targetRepositoryId === null)
      document.delete("target_repository_id");
    else document.set("target_repository_id", input.targetRepositoryId);
  }
  for (const field of [
    "id",
    "type",
    "title",
    "status",
    "owners",
    "capabilities",
    "relationships",
  ] as const) {
    if (field === "relationships") {
      const sequence = document.get(field, true);
      if (isSeq(sequence)) {
        const remaining = [...sequence.items];
        const items = input.relationships.map((relationship) => {
          const index = remaining.findIndex(
            (node) =>
              isMap(node) &&
              node.get("type") === relationship.type &&
              node.get("target") === relationship.target,
          );
          return index < 0
            ? document.createNode(relationship)
            : remaining.splice(index, 1)[0];
        });
        if (remaining.length || items.length !== sequence.items.length)
          sequence.items = items;
        continue;
      }
    }
    if (JSON.stringify(value?.[field]) !== JSON.stringify(input[field]))
      document.set(field, input[field]);
  }
  return `---\n${document.toString()}---\n${input.markdown}`;
}

function strings(value: unknown) {
  return Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim().length > 0)
    ? (value as string[])
    : null;
}

function normalizedWords(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function storyCoverage(
  stories: { title: string | null; markdown: string }[],
) {
  const corpus = stories
    .map((story) => ` ${normalizedWords(`${story.title} ${story.markdown}`)} `)
    .join("\n");
  return (requirement: {
    title: string | null;
    stableId: string;
    markdown: string;
  }) =>
    [requirement.title, requirement.stableId, requirement.markdown].some(
      (text) => text && corpus.includes(` ${normalizedWords(text)} `),
    );
}

export function publishedStatements(markdown: string) {
  return publicationText(markdown)
    .text.split(/\r?\n/)
    .map((line) => line.trim().replace(/^\[[ x]\] /i, ""))
    .filter((line) => line && markdown.includes(line));
}

export function ruleKey(statement: string) {
  return statement
    .toLowerCase()
    .replace(/[.!]$/, "")
    .replace(/\s+/g, " ")
    .replace(/\bmust not\b/g, "must")
    .replace(/\b\d+ (?=(?:days|hours|minutes|weeks|months)\b)/g, "# ");
}

export function publicationText(markdown: string) {
  const attachments: { label: string; text: string }[] = [];
  const inline = new Set<number>();
  let omitted = false;
  function render(node: Nodes): string {
    switch (node.type) {
      case "text":
        return node.value.replace(/!?\[\[[^\]]*\]\]/g, () => {
          omitted = true;
          return "";
        });
      case "break":
        return "\n";
      case "root":
      case "list":
      case "listItem":
      case "blockquote":
        return node.children.map(render).filter(Boolean).join("\n");
      case "paragraph":
      case "heading":
      case "strong":
      case "emphasis":
        return node.children.map(render).join("");
      case "link": {
        const content = node.url.match(
          /^data:text\/plain;base64,([A-Za-z0-9+/=]{1,65536})$/,
        );
        const offset = node.position?.start.offset;
        if (content && offset !== undefined) {
          const bytes = Buffer.from(content[1]!, "base64");
          const text = bytes.toString("utf8");
          if (
            bytes.toString("base64") !== content[1] ||
            !Buffer.from(text).equals(bytes) ||
            text.includes("\0")
          )
            break;
          inline.add(offset);
          attachments.push({
            label: node.children.map(render).join(""),
            text,
          });
          return "";
        }
      }
    }
    omitted = true;
    return "";
  }
  const tree = fromMarkdown(markdown);
  const text = render(tree);
  const files = unresolvedLinks(markdown, tree, {
    includeLinkedImages: true,
  }).filter(({ kind, target, start }) => {
    if (kind === "markdown-image") return true;
    if (/^data:/i.test(target)) return !inline.has(start);
    if (/^[a-z][a-z\d+.-]*:/i.test(target)) return false;
    const extension = posix.extname(target.split(/[#?^]/, 1)[0]!).toLowerCase();
    return extension !== "" && extension !== ".md";
  });
  return { text, attachments, omitted, files };
}

function unresolvedLinks(
  markdown: string,
  parsed = fromMarkdown(markdown),
  { includeLinkedImages = false } = {},
): ArtifactLink[] {
  const links: ArtifactLink[] = [];
  const definitions = new Map<string, string>();
  visit(parsed, "definition", ({ identifier, url }) => {
    if (url) definitions.set(identifier.toLowerCase(), url);
  });
  function collect(node: Nodes) {
    if (
      includeLinkedImages &&
      (node.type === "link" || node.type === "linkReference")
    )
      visit(node, ["image", "imageReference"], collect);
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (
      (node.type === "link" ||
        node.type === "image" ||
        node.type === "linkReference" ||
        node.type === "imageReference") &&
      start !== undefined &&
      end !== undefined
    ) {
      const target =
        "url" in node
          ? node.url.trim()
          : definitions.get(node.identifier.toLowerCase());
      if (target === undefined) return SKIP;
      const label =
        node.type === "link"
          ? markdown
              .slice(start, end)
              .replace(/^\[/, "")
              .replace(/\]\([\s\S]*$/, "")
          : toString(node);
      links.push({
        kind:
          node.type === "image" || node.type === "imageReference"
            ? "markdown-image"
            : "markdown",
        label,
        target,
        targetPath: null,
        start,
        end,
      });
      return SKIP;
    }
    if (node.type === "text" && start !== undefined) {
      const obsidian = /(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
      for (const match of node.value.matchAll(obsidian)) {
        const linkStart = start + match.index;
        links.push({
          kind: match[1] ? "embed" : "wikilink",
          target: match[2]!.trim(),
          label: (match[3] ?? match[2])!.trim(),
          targetPath: null,
          start: linkStart,
          end: linkStart + match[0].length,
        });
      }
    }
    return undefined;
  }
  visit(parsed, collect);
  return links;
}

function pathType(path: string) {
  if (!path.endsWith(".md")) return null;
  return canonicalDirectories.get(posix.dirname(path)) ?? null;
}

function pathCapability(path: string): Exclude<Capability, "core"> | null {
  const match = /^context\/(product|design|delivery)\//.exec(path);
  return (match?.[1] as Exclude<Capability, "core"> | undefined) ?? null;
}

function parseArtifact(
  path: string,
  content: string,
  enabledCapabilities: Set<Capability>,
): ContextArtifact | null {
  const expected = pathType(path);
  const domainCapability = pathCapability(path);
  if (!domainCapability || !path.endsWith(".md")) return null;
  const errors: ArtifactValidationError[] = [];
  const { properties, markdown } = frontMatter(content, errors);
  const id =
    typeof properties.id === "string" &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(properties.id)
      ? properties.id
      : null;
  const declaredType =
    typeof properties.type === "string" &&
    artifactTypeValues.has(properties.type)
      ? (properties.type as ArtifactType)
      : null;
  const title =
    typeof properties.title === "string" && properties.title.trim()
      ? properties.title.trim()
      : null;
  const status =
    typeof properties.status === "string" && statusValues.has(properties.status)
      ? (properties.status as ArtifactStatus)
      : null;
  const owners = strings(properties.owners) ?? [];
  const declaredCapabilities = strings(properties.capabilities);
  const capabilities =
    declaredCapabilities?.filter((item): item is Capability =>
      capabilityValues.has(item),
    ) ?? [];

  if (!id)
    error(
      errors,
      "invalid_id",
      "id must be a lowercase, hyphenated stable identifier",
      "id",
    );
  if (!expected)
    error(
      errors,
      "invalid_path",
      "Artifact is not stored in a canonical artifact directory",
      "path",
    );
  else if (declaredType !== expected.type)
    error(
      errors,
      "type_path_mismatch",
      `type must be ${expected.type} for this path`,
      "type",
    );
  if (!title)
    error(errors, "invalid_title", "title must be a non-empty string", "title");
  if (!status)
    error(
      errors,
      "invalid_status",
      `status must be one of: ${artifactStatusSchema.options.join(", ")}`,
      "status",
    );
  if (owners.length === 0)
    error(
      errors,
      "invalid_owners",
      "owners must contain at least one owner",
      "owners",
    );
  if (
    !declaredCapabilities ||
    capabilities.length !== declaredCapabilities.length ||
    new Set(capabilities).size !== capabilities.length
  ) {
    error(
      errors,
      "invalid_capabilities",
      "capabilities must contain known capability names",
      "capabilities",
    );
  }
  if (!capabilities.includes(domainCapability)) {
    error(
      errors,
      "capability_path_mismatch",
      `capabilities must include ${domainCapability} for this path`,
      "capabilities",
    );
  }
  for (const capability of capabilities) {
    if (capability !== "core" && !enabledCapabilities.has(capability))
      error(
        errors,
        "capability_disabled",
        `The workspace does not enable the ${capability} capability`,
        "capabilities",
      );
  }

  if (declaredType === "story") {
    if (
      properties.target_repository_id !== undefined &&
      !idSchema.safeParse(properties.target_repository_id).success
    )
      error(
        errors,
        "invalid_target_repository",
        "Choose a valid target repository or clear the target",
        "targetRepositoryId",
      );
    const story = projectStoryMarkdown(markdown);
    errors.push(...story.errors);
    for (const field of ["description", "acceptanceCriteria"] as const) {
      if (
        !story[field].trim() &&
        !story.errors.some((item) => item.field === field)
      )
        error(
          errors,
          "missing_story_section",
          `Fill in the ${field === "description" ? "Description" : "Acceptance criteria"} section before publication`,
          field,
        );
    }
  }
  const relationships: ArtifactRelationship[] = [];
  if (
    properties.relationships !== undefined &&
    !Array.isArray(properties.relationships)
  ) {
    error(
      errors,
      "invalid_relationships",
      "relationships must be a list",
      "relationships",
    );
  }
  if (Array.isArray(properties.relationships))
    properties.relationships.forEach((value, index) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        error(
          errors,
          "invalid_relationship",
          "relationship must contain type and target",
          `relationships.${index}`,
        );
        return;
      }
      const item = value as Record<string, unknown>;
      if (typeof item.type !== "string" || !relationshipValues.has(item.type)) {
        error(
          errors,
          "invalid_relationship_type",
          "relationship type is not supported",
          `relationships.${index}.type`,
        );
        return;
      }
      if (typeof item.target !== "string" || !item.target.trim()) {
        error(
          errors,
          "invalid_relationship_target",
          "relationship target must be a stable ID or path",
          `relationships.${index}.target`,
        );
        return;
      }
      relationships.push({
        type: item.type as ArtifactRelationshipType,
        target: item.target.trim(),
        targetPath: null,
      });
    });

  return {
    path,
    id,
    type: expected?.type ?? declaredType,
    title,
    status,
    owners,
    capabilities,
    properties,
    markdown,
    links: unresolvedLinks(markdown),
    relationships,
    errors,
    authoritative: false,
  };
}

export function parseContextSnapshot(
  files: readonly { path: string; content: string }[],
  capabilities: readonly Capability[],
) {
  const enabled = new Set(capabilities);
  const artifacts = files.flatMap(({ path, content }) => {
    const artifact = parseArtifact(posix.normalize(path), content, enabled);
    return artifact ? [artifact] : [];
  });
  const byPath = new Map(
    artifacts.map((artifact) => [artifact.path, artifact]),
  );
  const byId = new Map<string, ContextArtifact[]>();
  for (const artifact of artifacts) {
    if (!artifact.id) continue;
    const matches = byId.get(artifact.id) ?? [];
    matches.push(artifact);
    byId.set(artifact.id, matches);
  }
  for (const [id, matches] of byId) {
    if (matches.length < 2) continue;
    for (const artifact of matches)
      error(
        artifact.errors,
        "duplicate_id",
        `Stable ID ${id} is used by more than one artifact`,
        "id",
      );
  }

  const resolveTarget = createContextTargetResolver(artifacts);

  for (const artifact of artifacts) {
    if (
      artifact.relationships.filter((item) => item.type === "part-of").length >
      1
    )
      error(
        artifact.errors,
        "duplicate_story_parent",
        "A story can have at most one parent feature",
        "relationships",
      );
    artifact.relationships = artifact.relationships.map(
      (relationship, index) => {
        if (
          relationship.type === "represented-by" &&
          parsePenpotReviewTarget(relationship.target)
        )
          return relationship;
        const targetPath = resolveTarget(artifact.path, relationship.target);
        if (!targetPath)
          error(
            artifact.errors,
            "unresolved_relationship",
            `Relationship target ${relationship.target} could not be resolved`,
            `relationships.${index}.target`,
          );
        if (
          relationship.type === "part-of" &&
          (artifact.type !== "story" ||
            targetPath === artifact.path ||
            (targetPath && byPath.get(targetPath)?.type !== "feature"))
        )
          error(
            artifact.errors,
            "invalid_story_parent",
            "part-of must link a story to a different feature in this snapshot",
            `relationships.${index}.target`,
          );
        return { ...relationship, targetPath };
      },
    );
    artifact.links = artifact.links.map((link, index) => {
      const external =
        /^[a-z][a-z\d+.-]*:/i.test(link.target) || link.target.startsWith("//");
      const extension = posix
        .extname(link.target.split(/[#^]/, 1)[0] ?? "")
        .toLowerCase();
      const artifactReference =
        link.kind !== "markdown-image" &&
        (extension === "" || extension === ".md");
      const targetPath =
        external || !artifactReference
          ? null
          : resolveTarget(artifact.path, link.target);
      if (!external && artifactReference && !targetPath)
        error(
          artifact.errors,
          "unresolved_link",
          `Link target ${link.target} could not be resolved`,
          `links.${index}`,
        );
      return { ...link, targetPath };
    });
  }
  for (const artifact of artifacts) {
    artifact.relationships.forEach((relationship, index) => {
      if (relationship.type === "part-of" && relationship.targetPath) {
        const target = byPath.get(relationship.targetPath);
        if (target?.type === "feature" && target.errors.length > 0)
          error(
            artifact.errors,
            "invalid_story_parent",
            "Repair the parent feature's validation errors before linking this story",
            `relationships.${index}.target`,
          );
      }
    });
    artifact.authoritative = artifact.errors.length === 0;
  }
  return { artifacts };
}

export function validateContextDraft(
  files: readonly { path: string; content: string }[],
  path: string,
  content: string,
  capabilities: readonly Capability[],
) {
  const baseline = parseContextSnapshot(files, capabilities);
  const proposed = parseContextSnapshot(
    files.filter((file) => file.path !== path).concat({ path, content }),
    capabilities,
  );
  const baselineErrors = new Set(
    baseline.artifacts.flatMap((artifact) =>
      artifact.errors.map((item) =>
        JSON.stringify([artifact.path, item.code, item.field, item.message]),
      ),
    ),
  );
  return proposed.artifacts.flatMap((artifact) =>
    artifact.errors.flatMap((item) => {
      const existed = baselineErrors.has(
        JSON.stringify([artifact.path, item.code, item.field, item.message]),
      );
      return artifact.path === path || !existed
        ? [{ ...item, path: artifact.path }]
        : [];
    }),
  );
}

export function editableArtifact(
  path: string,
  content: string,
  capabilities: readonly Capability[],
): DraftArtifactInput | null {
  const parsed = parseContextSnapshot([{ path, content }], capabilities)
    .artifacts[0];
  return editableArtifactFields(parsed);
}

function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function mergeContextDraft(
  path: string,
  baseContent: string | null,
  draft: DraftArtifactInput,
  currentContent: string | null,
  capabilities: readonly Capability[],
  draftContent = "",
  resolvedFields: readonly string[] = [],
) {
  if (baseContent === null && currentContent === null) {
    return {
      artifact: draft,
      markdown: renderContextArtifact(draftContent, draft),
      conflicts: [],
    };
  }
  if (baseContent === null || currentContent === null) {
    return {
      artifact: draft,
      markdown: null,
      conflicts: [
        {
          field: "artifact",
          base: baseContent,
          draft,
          current: currentContent,
        },
      ] satisfies ContextDraftConflict[],
    };
  }
  const base = editableArtifact(path, baseContent, capabilities);
  const current = editableArtifact(path, currentContent, capabilities);
  if (!base || !current) {
    return {
      artifact: draft,
      markdown: null,
      conflicts: [
        {
          field: "artifact",
          base: baseContent,
          draft,
          current: currentContent,
        },
      ] satisfies ContextDraftConflict[],
    };
  }

  const merged = { ...draft };
  const conflicts: ContextDraftConflict[] = [];
  const fields = [
    "targetRepositoryId",
    "id",
    "type",
    "title",
    "status",
    "owners",
    "capabilities",
    "relationships",
    "markdown",
  ] as const;
  for (const field of fields) {
    if (
      field === "targetRepositoryId" &&
      draft.targetRepositoryId === undefined
    ) {
      merged.targetRepositoryId = current.targetRepositoryId;
      continue;
    }
    if (same(draft[field], base[field]) && !resolvedFields.includes(field))
      merged[field] = current[field] as never;
    else if (
      !same(current[field], base[field]) &&
      !same(draft[field], current[field])
    ) {
      if (field === "relationships" && !resolvedFields.includes(field)) {
        const includes = (
          edges: typeof draft.relationships,
          edge: (typeof edges)[number],
        ) =>
          edges.some(
            (other) => other.type === edge.type && other.target === edge.target,
          );
        const combined = [
          ...draft.relationships.filter(
            (edge) =>
              !includes(base.relationships, edge) ||
              includes(current.relationships, edge),
          ),
          ...current.relationships.filter(
            (edge) =>
              !includes(base.relationships, edge) &&
              !includes(draft.relationships, edge),
          ),
        ];
        const parents = (edges: typeof combined) =>
          edges.filter((edge) => edge.type === "part-of");
        const originalParents = parents(base.relationships);
        const proposedParents = parents(draft.relationships);
        const currentParents = parents(current.relationships);
        const withParentFrom = (edges: typeof combined) => [
          ...combined.filter((edge) => edge.type !== "part-of"),
          ...parents(edges),
        ];
        if (
          !same(proposedParents, originalParents) &&
          !same(currentParents, originalParents) &&
          !same(proposedParents, currentParents)
        ) {
          merged.relationships = withParentFrom(draft.relationships);
          conflicts.push({
            field,
            base: base.relationships,
            draft: merged.relationships,
            current: withParentFrom(current.relationships),
          });
        } else merged.relationships = combined;
        continue;
      }
      if (field === "markdown" && !resolvedFields.includes(field)) {
        const passages = diff3Merge(
          draft.markdown.split("\n"),
          base.markdown.split("\n"),
          current.markdown.split("\n"),
        );
        const resolve = (side: "a" | "b") =>
          passages
            .flatMap((passage) => passage.ok ?? passage.conflict![side])
            .join("\n");
        merged.markdown = resolve("a");
        if (passages.some((passage) => passage.conflict))
          conflicts.push({
            field,
            base: base.markdown,
            draft: merged.markdown,
            current: resolve("b"),
          });
        continue;
      }
      conflicts.push({
        field,
        base: base[field],
        draft: draft[field],
        current: current[field],
      });
    }
  }
  if (conflicts.length > 0)
    return { artifact: merged, markdown: null, conflicts };
  return {
    artifact: merged,
    markdown: renderContextArtifact(currentContent, merged),
    conflicts,
  };
}
