import { describe, expect, it } from "vitest";
import {
  discoverUpstreamSkills,
  parseSkillRepoReference,
  parseSkillFrontmatter,
} from "./skills-bulk.js";

it("imports skill metadata after leading whitespace and hashes the original file", () => {
  const raw =
    "\n---\nname: Publish\ndescription: Check releases\n---\nShip it.";
  expect(parseSkillFrontmatter(raw, "fallback")).toMatchObject({
    name: "Publish",
    description: "Check releases",
    instructions: "Ship it.",
  });
  expect(parseSkillFrontmatter(raw, "fallback").computedHash).not.toBe(
    parseSkillFrontmatter(raw.trim(), "fallback").computedHash,
  );
});

describe("parseSkillRepoReference", () => {
  it("parses owner/repo, github URLs, tree subpaths, and skills.sh URLs", () => {
    expect(parseSkillRepoReference("mattpocock/skills")).toEqual({
      owner: "mattpocock",
      repo: "skills",
      ref: "HEAD",
      subpath: "",
      source: "mattpocock/skills",
    });

    expect(parseSkillRepoReference("https://github.com/poteto/pstack")).toEqual(
      {
        owner: "poteto",
        repo: "pstack",
        ref: "HEAD",
        subpath: "",
        source: "poteto/pstack",
      },
    );

    expect(
      parseSkillRepoReference(
        "https://github.com/poteto/pstack/tree/main/plugins/pstack/skills",
      ),
    ).toEqual({
      owner: "poteto",
      repo: "pstack",
      ref: "main",
      subpath: "plugins/pstack/skills",
      source: "poteto/pstack",
    });

    expect(
      parseSkillRepoReference(
        "https://skills.sh/mattpocock/skills",
        "skills/engineering",
      ),
    ).toEqual({
      owner: "mattpocock",
      repo: "skills",
      ref: "HEAD",
      subpath: "skills/engineering",
      source: "mattpocock/skills",
    });
  });

  it("rejects invalid references", () => {
    expect(() => parseSkillRepoReference("not-a-repo")).toThrow(
      "invalid_skill_reference",
    );
  });
});

describe("discoverUpstreamSkills", () => {
  it("finds SKILL.md entries from GitHub tree API and filters by subpath", async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          tree: [
            { type: "blob", path: "README.md" },
            { type: "blob", path: "skills/engineering/code-review/SKILL.md" },
            { type: "blob", path: "skills/productivity/focus/SKILL.md" },
            { type: "blob", path: "node_modules/foo/SKILL.md" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const all = await discoverUpstreamSkills(
      "mattpocock/skills",
      undefined,
      fakeFetch,
    );
    expect(all.skills.map((s) => s.skillPath)).toEqual([
      "skills/engineering/code-review/SKILL.md",
      "skills/productivity/focus/SKILL.md",
    ]);

    const filtered = await discoverUpstreamSkills(
      "mattpocock/skills",
      "skills/engineering",
      fakeFetch,
    );
    expect(filtered.skills.map((s) => s.slug)).toEqual(["code-review"]);
  });
});
