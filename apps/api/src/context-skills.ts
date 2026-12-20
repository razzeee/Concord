import { createHash } from "node:crypto";
import {
  agentSkillSchema,
  agentSkillUseCaseSchema,
  isRepoSkillPath,
  readSkillAdoptions,
  repositorySnapshotLimits,
  skillAdoptionsPath,
  skillsLockSchema,
  type AgentSkill,
  type CreateAgentSkill,
} from "@werkli/contracts";
import {
  parseSkillDocument,
  slugifySkillName,
} from "@werkli/agents/interactive";

type Upstream = Pick<
  AgentSkill,
  "source" | "sourceType" | "skillPath" | "computedHash"
>;
type File = { path: string; content: string };
type Lock = ReturnType<typeof skillsLockSchema.parse>;
type LockSelection = {
  key: string;
  version: Lock["version"];
  entry: Lock["skills"][string];
};
export class ContextSkillConflict extends Error {
  readonly statusCode = 409;
}

function skillId(connectionId: string, path: string) {
  const hash = createHash("sha256")
    .update(`${connectionId}:${path}`)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function contentHash(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

export class ContextSkills {
  readonly entries = new Map<
    string,
    { path: string; skill: AgentSkill; header: string }
  >();
  readonly writes = new Map<string, string>();
  readonly removals: string[] = [];
  private readonly fileSizes: Map<string, number>;
  private readonly adoptions: Record<string, string | null>;
  private readonly legacyIds = new Set<string>();
  private readonly existingLock: string | undefined;

  constructor(
    private readonly workspaceId: string,
    private readonly connectionId: string,
    files: File[],
    timestamp: string,
    legacy: AgentSkill[] = [],
  ) {
    this.adoptions = readSkillAdoptions(files);
    const adoptedPaths = new Map(
      Object.entries(this.adoptions).map(([id, path]) => [path, id]),
    );
    this.fileSizes = new Map(
      files.map(({ path, content }) => [path, Buffer.byteLength(content)]),
    );
    this.existingLock = files.find(
      (file) => file.path === "skills-lock.json",
    )?.content;
    for (const { path, content } of files) {
      if (!isRepoSkillPath(path) || !content.trim()) continue;
      const parsed = parseSkillDocument(
        content,
        path.split("/").at(-2) ?? path,
      );
      const id = adoptedPaths.get(path) ?? skillId(connectionId, path);
      const { settings } = parsed;
      if (settings === null) continue;
      const skill = agentSkillSchema.safeParse({
        id,
        workspaceId,
        name: parsed.name,
        description: parsed.description,
        instructions: parsed.instructions,
        useCases: agentSkillUseCaseSchema.options,
        enabled: true,
        source: null,
        sourceType: "manual",
        skillPath: null,
        computedHash: null,
        syncedAt: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        ...settings,
        contentHash: contentHash(content),
      });
      if (skill.success)
        this.entries.set(id, {
          path,
          skill: skill.data,
          header: parsed.header,
        });
    }
    for (const skill of legacy) {
      if (Object.hasOwn(this.adoptions, skill.id)) continue;
      this.legacyIds.add(skill.id);
      const path = `.agents/skills/${slugifySkillName(skill.name)}-${skill.id}/SKILL.md`;
      this.entries.set(skill.id, {
        path,
        skill: { ...skill, contentHash: contentHash(JSON.stringify(skill)) },
        header: "",
      });
    }
  }

  private adopt(id: string, path: string | null) {
    this.adoptions[id] = path;
    this.legacyIds.delete(id);
    this.writes.set(
      skillAdoptionsPath,
      JSON.stringify(this.adoptions, null, 2) + "\n",
    );
  }

  list() {
    return [...this.entries.values()].map((entry) => entry.skill);
  }

  fitsSnapshotLimits() {
    const sizes = new Map(this.fileSizes);
    for (const path of this.removals) sizes.delete(path);
    for (const [path, content] of this.writes)
      sizes.set(path, Buffer.byteLength(content));
    if (sizes.size > repositorySnapshotLimits.maxFiles) return false;
    let total = 0;
    for (const bytes of sizes.values()) {
      if (bytes > repositorySnapshotLimits.maxFileBytes) return false;
      total += bytes;
    }
    return total <= repositorySnapshotLimits.maxTotalBytes;
  }

  private updateLock(
    skill: AgentSkill,
    removedPath?: string,
    selection?: LockSelection,
  ) {
    const raw = this.writes.get("skills-lock.json") ?? this.existingLock;
    const lock = skillsLockSchema.parse(
      raw === undefined
        ? { version: selection?.version ?? 1, skills: {} }
        : JSON.parse(raw),
    );
    const matchedKey = Object.keys(lock.skills).find(
      (key) =>
        lock.skills[key]?.source === skill.source &&
        lock.skills[key]?.skillPath === skill.skillPath,
    );
    const key = matchedKey ?? selection?.key ?? slugifySkillName(skill.name);
    if (removedPath) {
      const installedKey =
        matchedKey ??
        (!skill.source ? removedPath.split("/").at(-2) : undefined);
      if (!installedKey || !Object.hasOwn(lock.skills, installedKey)) return;
      delete lock.skills[installedKey];
    } else {
      if (
        !skill.source ||
        !skill.sourceType ||
        skill.sourceType === "manual" ||
        !skill.skillPath
      )
        return;
      if (!matchedKey && Object.hasOwn(lock.skills, key))
        throw new ContextSkillConflict(
          `Another upstream skill uses lockfile key ${key}`,
        );
      const previous = lock.skills[key];
      const entry = {
        ...previous,
        ...selection?.entry,
        source: skill.source,
        sourceType: skill.sourceType,
        skillPath: skill.skillPath,
        ...(skill.computedHash ? { computedHash: skill.computedHash } : {}),
      };
      if (
        selection
          ? !selection.entry.commit
          : previous?.computedHash !== skill.computedHash
      )
        delete entry.commit;
      if (JSON.stringify(previous) === JSON.stringify(entry)) return;
      lock.skills[key] = entry;
    }
    this.writes.set("skills-lock.json", JSON.stringify(lock, null, 2) + "\n");
  }

  import(
    fetched: Upstream &
      Pick<AgentSkill, "name" | "instructions" | "description">,
    useCases: AgentSkill["useCases"],
    enabled: boolean,
    selection?: LockSelection,
  ) {
    const existing = [...this.entries.values()].find(
      ({ path, skill }) =>
        (skill.source === fetched.source &&
          skill.skillPath === fetched.skillPath) ||
        (selection &&
          !skill.source &&
          path === `.agents/skills/${selection.key}/SKILL.md`),
    )?.skill;
    if (
      existing?.computedHash &&
      existing.computedHash === fetched.computedHash
    ) {
      if (this.legacyIds.has(existing.id))
        return {
          outcome: "updated" as const,
          skill: this.save(existing, undefined, existing, selection),
        };
      if (selection) this.updateLock(existing, undefined, selection);
      return { outcome: "unchanged" as const, skill: existing };
    }
    const skill = this.save(
      {
        ...fetched,
        useCases: existing?.useCases ?? useCases,
        enabled: existing?.enabled ?? enabled,
      },
      fetched,
      existing,
      selection,
    );
    return {
      outcome: existing ? ("updated" as const) : ("created" as const),
      skill,
    };
  }

  save(
    input: CreateAgentSkill,
    upstream?: Upstream,
    existing?: AgentSkill,
    selection?: LockSelection,
  ) {
    const entry = existing && this.entries.get(existing.id);
    const path =
      entry?.path ?? `.agents/skills/${slugifySkillName(input.name)}/SKILL.md`;
    const id = existing?.id ?? skillId(this.connectionId, path);
    if (
      !existing &&
      this.list().some(
        (skill) =>
          slugifySkillName(skill.name) === slugifySkillName(input.name) ||
          (upstream &&
            skill.source === upstream.source &&
            skill.skillPath === upstream.skillPath),
      )
    )
      throw new ContextSkillConflict(
        "A skill already exists for " + input.name,
      );
    if (
      (!existing || this.legacyIds.has(id)) &&
      (this.fileSizes.has(path) || this.writes.has(path))
    )
      throw new ContextSkillConflict("A skill already exists at " + path);
    const now = new Date().toISOString();
    const skill = agentSkillSchema.parse({
      source: null,
      sourceType: "manual",
      skillPath: null,
      computedHash: null,
      syncedAt: null,
      createdAt: now,
      ...existing,
      ...input,
      ...upstream,
      ...(upstream ? { syncedAt: now } : {}),
      id,
      workspaceId: this.workspaceId,
      updatedAt: now,
    });
    const {
      name,
      description,
      instructions,
      workspaceId: _workspaceId,
      id: _id,
      contentHash: _contentHash,
      ...settings
    } = skill;
    const extra = (entry?.header ?? "")
      .replace(
        /^(?:name|description|werkli|concord):[^\n]*(?:\n[ \t][^\n]*)*\n?/gm,
        "",
      )
      .trim();
    const header = [
      `name: ${JSON.stringify(name)}`,
      `description: ${JSON.stringify(description)}`,
      `werkli: ${JSON.stringify(settings)}`,
      extra,
    ]
      .filter(Boolean)
      .join("\n");
    const content = `---\n${header}\n---\n\n${instructions}\n`;
    if ([name, description, content].some((value) => value.includes("\0")))
      throw new ContextSkillConflict(
        "Skill Markdown cannot contain a NUL character.",
      );
    skill.contentHash = contentHash(content);
    if (upstream || this.legacyIds.has(id))
      this.updateLock(skill, undefined, selection);
    if (this.legacyIds.has(id)) this.adopt(id, path);
    this.writes.set(path, content);
    this.entries.set(id, { path, skill, header });
    return skill;
  }

  remove(id: string) {
    const entry = this.entries.get(id);
    if (!entry) throw new Error("Skill not found");
    this.updateLock(entry.skill, entry.path);
    this.writes.delete(entry.path);
    if (!this.legacyIds.has(id) && this.fileSizes.has(entry.path))
      this.removals.push(entry.path);
    if (this.legacyIds.has(id) || Object.hasOwn(this.adoptions, id))
      this.adopt(id, null);
    this.entries.delete(id);
  }
}
