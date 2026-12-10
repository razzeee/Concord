import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import { workspaceAgentSkills, type createDatabase } from "@concord/database";
import type { AgentSkillUseCase } from "@concord/contracts";
import { readBoundedText } from "@concord/git";
import { fetchGitHubSkillText } from "./upstream-fetch.js";

type Database = ReturnType<typeof createDatabase>["db"];

export interface ParsedSkillRepoRef {
  owner: string;
  repo: string;
  ref: string;
  subpath: string;
  source: string;
}

export interface DiscoveredSkillEntry {
  skillPath: string;
  slug: string;
  directory: string;
}

export interface FetchedSkillMarkdown {
  source: string;
  sourceType: "github";
  skillPath: string;
  name: string;
  description: string;
  instructions: string;
  computedHash: string;
}

export function parseSkillRepoReference(
  reference: string,
  explicitSubpath?: string,
): ParsedSkillRepoRef {
  const trimmed = reference
    .trim()
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  if (!trimmed) throw new Error("invalid_skill_reference");

  let owner = "";
  let repo = "";
  let ref = "HEAD";
  let subpath = "";

  const githubTreeMatch = trimmed.match(
    /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+)(?:\/tree\/([^/\s?#]+)(?:\/([^?#]+))?)?/i,
  );
  const skillsShMatch = trimmed.match(
    /^https?:\/\/(?:www\.)?skills\.sh\/([^/\s]+)\/([^/\s?#]+)(?:\/([^?#]+))?/i,
  );

  if (githubTreeMatch) {
    owner = githubTreeMatch[1]!;
    repo = githubTreeMatch[2]!.replace(/\.git$/i, "");
    if (githubTreeMatch[3]) ref = githubTreeMatch[3];
    if (githubTreeMatch[4]) subpath = githubTreeMatch[4];
  } else if (skillsShMatch) {
    owner = skillsShMatch[1]!;
    repo = skillsShMatch[2]!;
    if (skillsShMatch[3]) subpath = skillsShMatch[3];
  } else {
    const cleaned = trimmed.replace(/^github:/i, "");
    const parts = cleaned.split("/").filter(Boolean);
    if (parts.length < 2) throw new Error("invalid_skill_reference");
    owner = parts[0]!;
    repo = parts[1]!.replace(/\.git$/i, "");
    subpath = parts.slice(2).join("/");
  }

  if (explicitSubpath?.trim()) {
    subpath = explicitSubpath.trim();
  }
  subpath = subpath.replace(/^\/+|\/+$/g, "");

  if (!owner || !repo || /[?#\s]/.test(owner) || /[?#\s]/.test(repo)) {
    throw new Error("invalid_skill_reference");
  }

  return { owner, repo, ref, subpath, source: `${owner}/${repo}` };
}

export function parseSkillFrontmatter(raw: string, fallbackName: string) {
  const computedHash = createHash("sha256").update(raw, "utf8").digest("hex");
  let name = fallbackName;
  let description = "";
  let instructions = raw.trim();
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fm) {
    const frontmatter = fm[1]!;
    instructions = fm[2]!.trim() || raw.trim();
    const nameMatch = frontmatter.match(/^name:\s*["']?(.+?)["']?\s*$/m);
    const descMatch = frontmatter.match(/^description:\s*["']?(.+?)["']?\s*$/m);
    if (nameMatch?.[1]) name = nameMatch[1].trim().slice(0, 120);
    if (descMatch?.[1]) description = descMatch[1].trim().slice(0, 500);
  }
  return {
    name: name.slice(0, 120),
    description: description.slice(0, 500),
    instructions: instructions.slice(0, 40_000),
    computedHash,
  };
}

function skillSlugFromPath(skillPath: string, repoFallback: string): string {
  const segments = skillPath.split("/").filter(Boolean);
  if (segments.length >= 2) return segments[segments.length - 2]!;
  return repoFallback;
}

export async function discoverUpstreamSkills(
  reference: string,
  explicitSubpath?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  owner: string;
  repo: string;
  ref: string;
  source: string;
  subpath: string;
  skills: DiscoveredSkillEntry[];
}> {
  const parsed = parseSkillRepoReference(reference, explicitSubpath);
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "concord-skills",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const refsToTry =
    parsed.ref === "HEAD" ? ["HEAD", "main", "master"] : [parsed.ref];
  let tree: Array<{ path?: string; type?: string }> | null = null;
  let resolvedRef = parsed.ref;
  let lastStatus = 0;

  for (const candidateRef of refsToTry) {
    const url = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/git/trees/${encodeURIComponent(candidateRef)}?recursive=1`;
    const res = await fetchImpl(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    lastStatus = res.status;
    if (res.ok) {
      const payload = JSON.parse(
        await readBoundedText(res, 7 * 1024 * 1024),
      ) as {
        tree?: Array<{ path?: string; type?: string }>;
      };
      if (Array.isArray(payload.tree)) {
        tree = payload.tree;
        resolvedRef = candidateRef;
        break;
      }
    } else {
      await res.body?.cancel().catch(() => {});
    }
    if (res.status === 403 || res.status === 429) {
      throw new Error("github_rate_limited");
    }
  }

  if (!tree) {
    throw new Error(
      lastStatus === 404
        ? "skill_repo_not_found"
        : `skill_discovery_failed_${lastStatus}`,
    );
  }

  const prefix = parsed.subpath ? `${parsed.subpath.toLowerCase()}/` : "";
  const exactLower = parsed.subpath.toLowerCase();

  const skills: DiscoveredSkillEntry[] = [];
  for (const node of tree) {
    if (node.type !== "blob" || typeof node.path !== "string") continue;
    const p = node.path;
    if (!/(^|\/)SKILL\.md$/i.test(p)) continue;
    if (/(^|\/)(node_modules|\.git)\//i.test(p)) continue;
    if (parsed.subpath) {
      const lower = p.toLowerCase();
      if (lower !== exactLower && !lower.startsWith(prefix)) continue;
    }
    const slug = skillSlugFromPath(p, parsed.repo);
    const directory = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".";
    skills.push({ skillPath: p, slug, directory });
  }

  skills.sort((a, b) => a.skillPath.localeCompare(b.skillPath));

  return {
    owner: parsed.owner,
    repo: parsed.repo,
    ref: resolvedRef,
    source: parsed.source,
    subpath: parsed.subpath,
    skills,
  };
}

async function fetchRawGitHubSkill(
  owner: string,
  repo: string,
  ref: string,
  skillPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedSkillMarkdown> {
  const cleanPath = skillPath.replace(/^\/+/, "");
  const encodedPath = cleanPath.split("/").map(encodeURIComponent).join("/");
  const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${encodedPath}`;
  const raw = await fetchGitHubSkillText(url, fetchImpl);
  const slug = skillSlugFromPath(cleanPath, repo);
  return {
    source: `${owner}/${repo}`,
    sourceType: "github",
    skillPath: cleanPath,
    ...parseSkillFrontmatter(raw, slug),
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (true) {
        const index = cursor++;
        if (index >= items.length) return;
        results[index] = await fn(items[index]!);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

export async function bulkImportWorkspaceSkills(
  db: Database,
  input: {
    workspaceId: string;
    userId: string;
    requestId: string;
    reference: string;
    subpath?: string | undefined;
    skillPaths?: string[] | undefined;
    useCases: AgentSkillUseCase[];
    enabled?: boolean;
  },
  fetchImpl: typeof fetch = fetch,
) {
  const parsed = parseSkillRepoReference(input.reference, input.subpath);
  let targetPaths: string[];
  let ref = parsed.ref;

  if (input.skillPaths && input.skillPaths.length > 0) {
    targetPaths = [
      ...new Set(
        input.skillPaths
          .map((p) => p.trim().replace(/^\/+/, ""))
          .filter(Boolean),
      ),
    ];
  } else {
    const discovered = await discoverUpstreamSkills(
      input.reference,
      input.subpath,
      fetchImpl,
    );
    ref = discovered.ref;
    targetPaths = discovered.skills.map((s) => s.skillPath);
  }

  if (targetPaths.length === 0) {
    throw new Error("no_skills_found");
  }

  const MAX_BULK_SKILLS = 150;
  const boundedPaths = targetPaths.slice(0, MAX_BULK_SKILLS);
  const uniqueUseCases = [...new Set(input.useCases)];
  const enabled = input.enabled ?? true;

  const fetchOutcomes = await mapWithConcurrency(
    boundedPaths,
    8,
    async (skillPath) => {
      try {
        const fetched = await fetchRawGitHubSkill(
          parsed.owner,
          parsed.repo,
          ref,
          skillPath,
          fetchImpl,
        );
        return { ok: true as const, skillPath, fetched };
      } catch (error) {
        return {
          ok: false as const,
          skillPath,
          reason:
            error instanceof Error ? error.message : "Failed to fetch SKILL.md",
        };
      }
    },
  );

  const existingRows = await db
    .select()
    .from(workspaceAgentSkills)
    .where(eq(workspaceAgentSkills.workspaceId, input.workspaceId));

  let created = 0;
  let updated = 0;
  let unchanged = 0;
  const failed: Array<{ skillPath: string; reason: string }> = [];
  const now = new Date();

  await db.transaction(async (tx) => {
    for (const outcome of fetchOutcomes) {
      if (!outcome.ok) {
        failed.push({ skillPath: outcome.skillPath, reason: outcome.reason });
        continue;
      }
      const { fetched } = outcome;
      const match = existingRows.find(
        (row) =>
          (row.source === fetched.source &&
            row.skillPath === fetched.skillPath) ||
          row.name.toLowerCase() === fetched.name.toLowerCase(),
      );

      if (!match) {
        const [inserted] = await tx
          .insert(workspaceAgentSkills)
          .values({
            workspaceId: input.workspaceId,
            name: fetched.name,
            description: fetched.description,
            instructions: fetched.instructions,
            useCases: uniqueUseCases,
            enabled,
            source: fetched.source,
            sourceType: fetched.sourceType,
            skillPath: fetched.skillPath,
            computedHash: fetched.computedHash,
            syncedAt: now,
            createdByUserId: input.userId,
          })
          .returning();
        if (inserted) existingRows.push(inserted);
        created += 1;
      } else if (
        match.computedHash !== fetched.computedHash ||
        match.source !== fetched.source ||
        match.skillPath !== fetched.skillPath
      ) {
        await tx
          .update(workspaceAgentSkills)
          .set({
            description: fetched.description || match.description,
            instructions: fetched.instructions,
            source: fetched.source,
            sourceType: fetched.sourceType,
            skillPath: fetched.skillPath,
            computedHash: fetched.computedHash,
            syncedAt: now,
            updatedAt: now,
          })
          .where(eq(workspaceAgentSkills.id, match.id));
        match.computedHash = fetched.computedHash;
        updated += 1;
      } else {
        unchanged += 1;
      }
    }

    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: input.userId,
      action: "agent_skill.bulk_imported",
      targetType: "workspace",
      targetId: input.workspaceId,
      requestId: input.requestId,
      outcome: "succeeded",
      metadata: {
        source: parsed.source,
        ref,
        total: boundedPaths.length,
        created,
        updated,
        unchanged,
        failedCount: failed.length,
      },
    });
  });

  return {
    source: parsed.source,
    ref,
    total: boundedPaths.length,
    created,
    updated,
    unchanged,
    failed,
  };
}
