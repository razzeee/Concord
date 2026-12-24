import { z } from "zod";

export const skillAdoptionsPath = ".werkli/skill-adoptions.json";
export const skillAdoptionPaths = [
  skillAdoptionsPath,
  ".concord/skill-adoptions.json",
];
export const repositorySnapshotLimits = {
  maxPriorStoryVersions: 32,
  maxFirstParents: 256,
  maxFiles: 500,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
} as const;

const skillAdoptionsSchema = z.record(
  z.uuid(),
  z.string().refine(isRepoSkillPath).nullable(),
);

export function readSkillAdoptions(
  files: readonly { path: string; content: string }[],
) {
  for (const path of skillAdoptionPaths) {
    const file = files.find((item) => item.path === path);
    if (file) return skillAdoptionsSchema.parse(JSON.parse(file.content));
  }
  return {};
}

export const repoSkillRoots = [
  ".pi/skills",
  ".agents/skills",
  ".claude/skills",
  "skills",
] as const;
export const projectInstructionNames = [
  "AGENTS.md",
  "CLAUDE.md",
  "DESIGN.md",
  "agents.md",
  "claude.md",
  "design.md",
] as const;

export function isRepoSkillPath(path: string) {
  return repoSkillRoots.some((root) => {
    if (!path.startsWith(`${root}/`)) return false;
    const parts = path.slice(root.length + 1).split("/");
    if (parts.length === 1) return parts[0] === "SKILL.md";
    const [directory, file] = parts;
    return (
      parts.length === 2 &&
      Boolean(directory) &&
      directory !== "." &&
      directory !== ".." &&
      file === "SKILL.md"
    );
  });
}

export function isRepositoryGuidancePath(path: string) {
  return (
    skillAdoptionPaths.includes(path) ||
    path === "skills-lock.json" ||
    projectInstructionNames.some((name) => name === path) ||
    isRepoSkillPath(path)
  );
}
