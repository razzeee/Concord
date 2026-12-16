import { describe, expect, it } from "vitest";
import {
  discoverUpstreamSkills,
  fetchBulkSkills,
  parseSkillRepoReference,
  parseSkillFrontmatter,
} from "./skills-bulk.js";

it("limits concurrent downloads and keeps failures in selection order", async () => {
  const skillPaths = Array.from({ length: 12 }, (_, i) => `tool-${i}/SKILL.md`);
  let active = 0;
  let peak = 0;
  const { fetchOutcomes } = await fetchBulkSkills(
    {
      workspaceId: "workspace",
      userId: "user",
      requestId: "request",
      reference: "owner/repo",
      skillPaths,
      useCases: [],
    },
    async (url) => {
      peak = Math.max(peak, ++active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active--;
      return String(url).endsWith("/tool-1/SKILL.md")
        ? new Response(null, { status: 404 })
        : new Response("Instructions");
    },
  );
  expect(peak).toBe(8);
  expect(fetchOutcomes.map((result) => result.skillPath)).toEqual(skillPaths);
  expect(fetchOutcomes.filter((result) => !result.ok)).toMatchObject([
    { skillPath: skillPaths[1] },
  ]);
});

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
  it("rejects malformed entries instead of reporting a partial skill list", async () => {
    await expect(
      discoverUpstreamSkills("owner/repo", undefined, async () =>
        Response.json({
          tree: [
            { type: "blob", path: "SKILL.md" },
            { type: "blob", path: 42 },
          ],
        }),
      ),
    ).rejects.toThrow("skill_discovery_failed");
  });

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
