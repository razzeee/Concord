import { describe, expect, test } from "vitest";
import {
  buildComposerMenuItems,
  detectComposerTrigger,
  parseCompactCommand,
  parseInvokedSkillBlocks,
  rankComposerSkills,
  replaceComposerTrigger,
  type ComposerSkill,
} from "./composer-skills";

const SKILLS: ComposerSkill[] = [
  {
    id: "code-review",
    name: "Code Review",
    description: "Review changes against standards",
    source: "repo",
    path: ".agents/skills/code-review/SKILL.md",
  },
  {
    id: "tdd",
    name: "tdd",
    description: "Test-driven development loop",
    source: "workspace",
    path: null,
  },
  {
    id: "diagnosing-bugs",
    name: "Diagnosing Bugs",
    description: "Systematic bug diagnosis",
    source: "repo",
    path: ".agents/skills/diagnosing-bugs/SKILL.md",
  },
];

describe("detectComposerTrigger", () => {
  test("detects $ skill trigger at start or mid-sentence", () => {
    expect(detectComposerTrigger("$rev", 4)).toEqual({
      kind: "skill",
      query: "rev",
      rangeStart: 0,
      rangeEnd: 4,
    });
    expect(detectComposerTrigger("Please run $code-review now", 16)).toEqual({
      kind: "skill",
      query: "code",
      rangeStart: 11,
      rangeEnd: 23,
    });
  });

  test("detects / trigger at start of any word and ignores file paths with a second slash", () => {
    expect(detectComposerTrigger("/tdd", 4)).toEqual({
      kind: "slash",
      query: "tdd",
      rangeStart: 0,
      rangeEnd: 4,
    });
    expect(detectComposerTrigger("Use /tdd for this", 8)).toEqual({
      kind: "slash",
      query: "tdd",
      rangeStart: 4,
      rangeEnd: 8,
    });
    expect(detectComposerTrigger("Check /etc/hosts", 9)).toBeNull();
    expect(detectComposerTrigger("/tmp/build.sh", 4)).toBeNull();
    expect(detectComposerTrigger("$tdd", 0)).toBeNull();
    expect(detectComposerTrigger("Use /tdd", 4)).toBeNull();
  });
});

describe("buildComposerMenuItems & rankComposerSkills", () => {
  test("ranks exact, prefix, word-boundary, and description matches", () => {
    expect(rankComposerSkills(SKILLS, "review").map((s) => s.id)).toEqual([
      "code-review",
    ]);
    expect(rankComposerSkills(SKILLS, "tdd").map((s) => s.id)).toEqual(["tdd"]);
    expect(rankComposerSkills(SKILLS, "bug").map((s) => s.id)).toEqual([
      "diagnosing-bugs",
    ]);
  });

  test("prefixes labels with $ or / matching the trigger", () => {
    const dollarItems = buildComposerMenuItems(
      { kind: "skill", query: "tdd", rangeStart: 0, rangeEnd: 4 },
      SKILLS,
    );
    expect(dollarItems.map((i) => i.label)).toEqual(["$tdd"]);

    const slashItems = buildComposerMenuItems(
      { kind: "slash", query: "tdd", rangeStart: 4, rangeEnd: 8 },
      SKILLS,
    );
    expect(slashItems.map((i) => i.label)).toEqual(["/tdd"]);
  });

  test("includes /compact in slash menu only at start of message when enabled", () => {
    const startSlash = buildComposerMenuItems(
      { kind: "slash", query: "com", rangeStart: 0, rangeEnd: 4 },
      SKILLS,
    );
    expect(startSlash).toEqual([
      expect.objectContaining({
        kind: "command",
        command: "compact",
        label: "/compact",
      }),
    ]);

    const midSlash = buildComposerMenuItems(
      { kind: "slash", query: "com", rangeStart: 5, rangeEnd: 9 },
      SKILLS,
    );
    expect(midSlash).toEqual([]);

    const dollarTrigger = buildComposerMenuItems(
      { kind: "skill", query: "com", rangeStart: 0, rangeEnd: 4 },
      SKILLS,
    );
    expect(dollarTrigger).toEqual([]);

    const disabled = buildComposerMenuItems(
      { kind: "slash", query: "com", rangeStart: 0, rangeEnd: 4 },
      SKILLS,
      { enableCompact: false },
    );
    expect(disabled).toEqual([]);
  });
});

describe("parseCompactCommand", () => {
  test("parses /compact with and without instructions", () => {
    expect(parseCompactCommand("/compact")).toEqual({});
    expect(parseCompactCommand("  /COMPACT  ")).toEqual({});
    expect(parseCompactCommand("/compact keep migration details")).toEqual({
      instructions: "keep migration details",
    });
    expect(parseCompactCommand("/compacting")).toBeNull();
    expect(parseCompactCommand("please /compact")).toBeNull();
  });
});

describe("replaceComposerTrigger", () => {
  test("replaces full token and avoids double trailing space", () => {
    const trigger = detectComposerTrigger("Use /code-rev now", 9)!;
    expect(
      replaceComposerTrigger("Use /code-rev now", trigger, "$code-review "),
    ).toEqual({
      text: "Use $code-review now",
      cursor: 17,
    });
  });
});

describe("parseInvokedSkillBlocks", () => {
  test("preserves consecutive examples in a closed fence", () => {
    const text = [
      "/Review-A-Change",
      "```xml",
      '<skill_content name="first" source="repo">First example</skill_content>',
      "",
      '<skill_content name="second" source="repo">Second example</skill_content>',
      "```",
    ].join("\n");
    const expanded = `${text}\n\n<skill_content name="code-review" source="repo">\nGenerated instructions\n</skill_content>`;
    expect(parseInvokedSkillBlocks(expanded)).toEqual({
      displayText: text,
      loadedSkills: [{ name: "code-review", source: "repo" }],
    });
  });

  test("does not match an unpaired quoted opener to an appended skill's closer", () => {
    const text =
      '/Review-A-Change\n```xml\n<skill_content name="example" source="repo">\n```';
    const expanded = `${text}\n\n<skill_content name="code-review" source="repo">\nDoc mentions &lt;/skill_content&gt; safely.\n<skill_content name="nested" source="repo">\nGenerated instructions\n&lt;/skill_content&gt;\n</skill_content>`;
    expect(parseInvokedSkillBlocks(expanded)).toEqual({
      displayText: text,
      loadedSkills: [{ name: "code-review", source: "repo" }],
    });
  });

  test("extracts loaded skill blocks and handles neutralized closing tags inside bodies", () => {
    const raw =
      'Please run $code-review\n\n<skill_content name="code-review" source="repo" path=".agents/skills/code-review/SKILL.md">\nDoc mentions &lt;/skill_content&gt; safely.\n</skill_content>';
    expect(parseInvokedSkillBlocks(raw)).toEqual({
      displayText: "Please run $code-review",
      loadedSkills: [{ name: "code-review", source: "repo" }],
    });
  });
});
