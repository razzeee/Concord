import { describe, expect, test } from "vitest";
import {
  buildComposerMenuItems,
  detectComposerTrigger,
  parseCompactCommand,
  parseInvokedSkillBlocks,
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
  test("ignores file paths and cursors before a trigger", () => {
    expect(detectComposerTrigger("Check /etc/hosts", 9)).toBeNull();
    expect(detectComposerTrigger("/tmp/build.sh", 4)).toBeNull();
    expect(detectComposerTrigger("$tdd", 0)).toBeNull();
    expect(detectComposerTrigger("Use /tdd", 4)).toBeNull();
  });
});

describe("composer skill menu", () => {
  test("ranks matching skills and replaces the whole token with the selected label", () => {
    const text = "Please run $review-later now";
    const trigger = detectComposerTrigger(text, 18)!;
    expect(trigger).toEqual({
      kind: "skill",
      query: "review",
      rangeStart: 11,
      rangeEnd: 24,
    });
    const descriptionMatch: ComposerSkill = {
      id: "ship",
      name: "Ship",
      description: "Start with a review",
      source: "workspace",
      path: null,
    };
    const items = buildComposerMenuItems(trigger, [
      ...SKILLS,
      descriptionMatch,
      { ...SKILLS[0]!, id: "review-plan", name: "Review plan" },
      { ...SKILLS[0]!, id: "review", name: "Review" },
    ]);
    expect(items.map((item) => item.label)).toEqual([
      "$review",
      "$review-plan",
      "$code-review",
      "$ship",
    ]);
    expect(
      replaceComposerTrigger(text, trigger, `${items[0]!.label} `),
    ).toEqual({
      text: "Please run $review now",
      cursor: 19,
    });
  });

  test("includes /compact in slash menu only at start of message when enabled", () => {
    const startSlash = buildComposerMenuItems(
      detectComposerTrigger("/com", 4)!,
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
      detectComposerTrigger("Use /tdd", 8)!,
      SKILLS,
    );
    expect(midSlash.map((item) => item.label)).toEqual(["/tdd"]);
    expect(
      buildComposerMenuItems(detectComposerTrigger("Use /com", 8)!, SKILLS),
    ).toEqual([]);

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
