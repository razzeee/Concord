import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  formatRunGuidance,
  repositoryGuidance,
} from "@concord/agents/interactive";
import { ContextSkills } from "./context-skills.js";
import { skillAdoptionsPath } from "@concord/contracts";

test("guidance limits count the resulting paths after writes and removals", () => {
  const files = Array.from({ length: 499 }, (_, index) => ({
    path: `skills/${index}/SKILL.md`,
    content: "",
  }));
  const catalog = new ContextSkills(
    randomUUID(),
    randomUUID(),
    files,
    new Date().toISOString(),
  );
  catalog.writes.set("skills-lock.json", "{}");
  expect(catalog.fitsSnapshotLimits()).toBe(true);
  catalog.writes.set(skillAdoptionsPath, "{}");
  expect(catalog.fitsSnapshotLimits()).toBe(false);
  catalog.removals.push(files[0]!.path);
  expect(catalog.fitsSnapshotLimits()).toBe(true);
});

test("guidance limits measure UTF-8 bytes for replaced files and the whole snapshot", () => {
  const fullFile = "é".repeat(256 * 1024);
  const files = Array.from({ length: 16 }, (_, index) => ({
    path: `skills/${index}/SKILL.md`,
    content: fullFile,
  }));
  const catalog = new ContextSkills(
    randomUUID(),
    randomUUID(),
    files,
    new Date().toISOString(),
  );
  catalog.writes.set(files[0]!.path, fullFile);
  expect(catalog.fitsSnapshotLimits()).toBe(true);
  catalog.writes.set("AGENTS.md", "x");
  expect(catalog.fitsSnapshotLimits()).toBe(false);
  catalog.removals.push(files[1]!.path);
  expect(catalog.fitsSnapshotLimits()).toBe(true);
  catalog.writes.set(files[0]!.path, fullFile + "x");
  expect(catalog.fitsSnapshotLimits()).toBe(false);
});

test("pinned runs retain legacy skills until their adoption or deletion is merged", () => {
  const legacy = {
    id: randomUUID(),
    name: "Old name",
    instructions: "Original instructions.",
  };
  const workspace = [legacy];
  const adoption = {
    path: skillAdoptionsPath,
    content: JSON.stringify({ [legacy.id]: "skills/new/SKILL.md" }),
  };
  const markdown = {
    path: "skills/new/SKILL.md",
    content: "---\nname: New name\n---\nAccepted instructions.",
  };
  const prompt = (
    files: { path: string; content: string }[],
    source = "context",
  ) =>
    formatRunGuidance(workspace, [
      repositoryGuidance(files, source, "analysis"),
    ]);
  expect(prompt([])).toContain(legacy.instructions);
  expect(prompt([adoption, markdown])).toContain("Accepted instructions.");
  expect(prompt([adoption, markdown])).not.toContain(legacy.instructions);
  const deletion = {
    ...adoption,
    content: JSON.stringify({ [legacy.id]: null }),
  };
  expect(prompt([deletion])).toBe("");
  expect(prompt([deletion], "application")).toContain(legacy.instructions);
});

test("importing an unchanged upstream adopts its legacy row once", () => {
  const workspaceId = randomUUID();
  const connectionId = randomUUID();
  const time = new Date().toISOString();
  const legacy = {
    id: randomUUID(),
    workspaceId,
    name: "Ship",
    description: "",
    instructions: "Prepare release notes.",
    useCases: ["analysis" as const],
    enabled: false,
    source: "team/skills",
    sourceType: "github" as const,
    skillPath: "skills/ship/SKILL.md",
    computedHash: "a".repeat(64),
    createdAt: time,
    updatedAt: time,
    syncedAt: time,
  };
  const catalog = new ContextSkills(workspaceId, connectionId, [], time, [
    legacy,
  ]);
  const upstream = {
    name: "Upstream name",
    description: "Upstream description",
    instructions: "Upstream instructions.",
    source: legacy.source,
    sourceType: legacy.sourceType,
    skillPath: legacy.skillPath,
    computedHash: legacy.computedHash,
  };
  expect(catalog.import(upstream, ["review"], true).outcome).toBe("updated");
  const files = [...catalog.writes].map(([path, content]) => ({
    path,
    content,
  }));
  const accepted = new ContextSkills(workspaceId, connectionId, files, time, [
    legacy,
  ]);
  expect(accepted.list()).toMatchObject([
    {
      id: legacy.id,
      name: legacy.name,
      instructions: legacy.instructions,
      enabled: false,
      useCases: ["analysis"],
    },
  ]);
  expect(accepted.import(upstream, ["review"], true).outcome).toBe("unchanged");
  expect(accepted.writes.size).toBe(0);
});

test("saved Markdown round-trips through settings and run discovery", () => {
  const workspaceId = randomUUID();
  const connectionId = randomUUID();
  const time = new Date().toISOString();
  const catalog = new ContextSkills(workspaceId, connectionId, [], time);
  const skill = catalog.save({
    name: 'Review "UI"',
    description: "Check\nlabels",
    useCases: ["review"],
    enabled: true,
    instructions: "Check each label.",
  });
  expect(() =>
    catalog.save({ ...skill, name: "Invalid", instructions: "a\0b" }),
  ).toThrow("NUL character");
  for (const field of ["name", "description"] as const) {
    expect(() =>
      catalog.save({ ...skill, name: "Invalid", [field]: "a\0b" }),
    ).toThrow("NUL character");
  }
  const files = [...catalog.writes].map(([path, content]) => ({
    path,
    content,
  }));
  expect(files[0]?.path).toBe(".agents/skills/review-ui/SKILL.md");
  expect(files[0]!.content).not.toContain("contentHash");
  expect(skill.contentHash).toBe(
    createHash("sha256").update(files[0]!.content).digest("hex"),
  );
  const reloaded = new ContextSkills(workspaceId, connectionId, files, time);
  expect(reloaded.list()).toEqual([skill]);
  expect(repositoryGuidance(files, "context", "analysis").skills).toEqual([]);
  expect(
    repositoryGuidance(files, "context", "review").skills[0],
  ).toMatchObject({ name: skill.name, instructions: skill.instructions });
  reloaded.save({ ...skill, enabled: false }, undefined, skill);
  expect(
    repositoryGuidance(
      [...reloaded.writes].map(([path, content]) => ({ path, content })),
      "context",
    ).skills,
  ).toEqual([]);
  reloaded.remove(skill.id);
  expect(reloaded.removals).toEqual([files[0]!.path]);
});

test("runs keep both instruction files and prefer the used repository's version of a skill", () => {
  const context = repositoryGuidance(
    [
      { path: "AGENTS.md", content: "Workspace conventions." },
      { path: "skills/review/SKILL.md", content: "Workspace review." },
      { path: "skills/ship/SKILL.md", content: "Ship it." },
    ],
    "context",
  );
  const used = repositoryGuidance(
    [
      { path: "AGENTS.md", content: "Application conventions." },
      { path: "DESIGN.md", content: "Design guidance." },
      { path: "skills/review/SKILL.md", content: "Application review." },
    ],
    "application",
  );
  const prompt = formatRunGuidance([], [context, used]);
  expect(prompt).toContain('path="context:AGENTS.md"');
  expect(prompt).toContain('path="application:AGENTS.md"');
  expect(prompt).toContain("Design guidance.");
  expect(prompt).toContain("Ship it.");
  expect(prompt).toContain("Application review.");
  expect(prompt).not.toContain("Workspace review.");
});

test("import and removal update the matching lock entry alongside its Markdown", () => {
  const catalog = new ContextSkills(
    randomUUID(),
    randomUUID(),
    [],
    new Date().toISOString(),
  );
  const upstream = {
    name: "Ship",
    description: "",
    instructions: "Prepare release notes.",
    source: "team/skills",
    sourceType: "github" as const,
    skillPath: "skills/ship/SKILL.md",
    computedHash: "a".repeat(64),
  };
  expect(catalog.import(upstream, ["review"], true).outcome).toBe("created");
  expect(
    JSON.parse(catalog.writes.get("skills-lock.json")!).skills.ship.skillPath,
  ).toBe(upstream.skillPath);
  expect(catalog.import(upstream, ["review"], true).outcome).toBe("unchanged");
  const pinned = {
    key: "ship",
    version: 2 as const,
    entry: { ...upstream, commit: "b".repeat(40) },
  };
  catalog.import(upstream, ["review"], true, pinned);
  expect(
    JSON.parse(catalog.writes.get("skills-lock.json")!).skills.ship.commit,
  ).toBe(pinned.entry.commit);
  catalog.import(upstream, ["review"], true, { ...pinned, entry: upstream });
  expect(
    JSON.parse(catalog.writes.get("skills-lock.json")!).skills.ship,
  ).not.toHaveProperty("commit");
  expect(() =>
    catalog.import({ ...upstream, source: "another/team" }, ["review"], true),
  ).toThrow("A skill already exists");
  catalog.remove(catalog.list()[0]!.id);
  expect(JSON.parse(catalog.writes.get("skills-lock.json")!).skills).toEqual(
    {},
  );
});

test("deleting an installed skill removes its lock entry without Concord frontmatter", () => {
  const path = ".agents/skills/ship/SKILL.md";
  const upstream = {
    source: "team/skills",
    sourceType: "github",
    skillPath: "skills/release/SKILL.md",
  };
  const catalog = new ContextSkills(
    randomUUID(),
    randomUUID(),
    [
      { path, content: "---\nname: Publish release\n---\nShip it." },
      {
        path: "skills-lock.json",
        content: JSON.stringify({
          version: 2,
          skills: {
            ship: upstream,
            build: { ...upstream, skillPath: "skills/build/SKILL.md" },
          },
        }),
      },
    ],
    new Date().toISOString(),
  );
  catalog.remove(catalog.list()[0]!.id);
  expect(catalog.removals).toEqual([path]);
  expect(
    Object.keys(JSON.parse(catalog.writes.get("skills-lock.json")!).skills),
  ).toEqual(["build"]);
});
