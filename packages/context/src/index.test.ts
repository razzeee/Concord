import { describe, expect, test } from "vitest";
import {
  createContextTargetResolver,
  editableArtifact,
  mergeContextDraft,
  parseContextSnapshot,
  publicationText,
  projectStoryMarkdown,
  storyCriterionPassages,
  storyHistoryChange,
  updateStoryMarkdown,
  renderContextArtifact,
  renderStoryDelivery,
  validateContextDraft,
} from "./index.js";

test("Story history crosses equivalent YAML only with valid delivery evidence", () => {
  const story = (fields: string) =>
    `---\nid: checkout\ntype: story\ndelivery: {${fields}}\n---\nPaid\n`;
  const before = story("status: done, milestone: winter");
  const empty = story("status: done, assignees: [], milestone: winter");
  for (const [from, to] of [
    [before, empty],
    [empty, before],
  ] as const) {
    expect(storyHistoryChange(from, to)).toEqual({
      kind: "administrative",
      added: [],
    });
    expect(storyHistoryChange(from, to.replace("Paid", "Refunded"))).toEqual({
      kind: "scope",
      added: [],
    });
    expect(
      storyHistoryChange(from, to.replace("winter", "summer")),
    ).toBeUndefined();
  }
  expect(
    storyHistoryChange(before, empty.replace("[]", "null")),
  ).toBeUndefined();
  expect(
    storyHistoryChange(before, story('milestone: winter, status: "done"')),
  ).toEqual({ kind: "administrative", added: [] });
  expect(
    storyHistoryChange(before, story("status: done, milestone: summer")),
  ).toBeUndefined();
  for (const fields of [
    "status: invalid",
    "status: done, status: done",
    "status: done, assignees: null",
    "status: [",
  ]) {
    expect(
      storyHistoryChange(
        story(fields),
        story(fields).replace("checkout", '"checkout"'),
      ),
    ).toBeUndefined();
  }
});

test("starting work preserves Git edits, unresolved assignments and the Story body", () => {
  const body = "## Delivery\r\nMerged in 2024.\r\n";
  const content = `---\ntype: story\nstatus: approved\nowners: [Product]\ndelivery:\n  status: not-started\n  milestone: winter\n  assignees: ["@unknown@remote.example"]\n---\n${body}`;
  const result = renderStoryDelivery(
    content,
    "in-progress",
    "@ada@team.example",
  );
  expect(result).toContain("status: approved");
  expect(result).toContain("owners: [ Product ]");
  expect(result).toContain("milestone: winter");
  expect(result).toContain("status: in-progress");
  expect(result).toContain("@unknown@remote.example");
  expect(result).toContain("@ada@team.example");
  expect(result.endsWith(body)).toBe(true);
  expect(renderStoryDelivery(result, "in-progress", "@Ada@Team.example")).toBe(
    result,
  );
});

test("publication resolves a linked image against the last matching definition", () => {
  const markdown =
    "[![Diagram][art]](https://example.org)\n\n[Art]: first.png\n[art]: second.png";
  expect(publicationText(markdown).files).toEqual([
    expect.objectContaining({
      kind: "markdown-image",
      label: "Diagram",
      target: "second.png",
      start: 1,
      end: 16,
    }),
  ]);
});

const canonicalPaths = {
  "context/product/initiatives/initiative.md": "initiative",
  "context/product/features/feature.md": "feature",
  "context/product/requirements/requirement.md": "requirement",
  "context/product/decisions/decision.md": "decision",
  "context/product/personas/persona.md": "persona",
  "context/product/journeys/journey.md": "journey",
  "context/design/flows/flow.md": "flow",
  "context/design/screens/screen.md": "screen",
  "context/design/components/component.md": "component",
  "context/design/research/study.md": "research",
  "context/delivery/plans/plan.md": "plan",
  "context/delivery/impact-reviews/review.md": "impact-review",
  "context/delivery/acceptance-evidence/evidence.md": "acceptance-evidence",
} as const;

function artifact(path: string, type: string, extra = "") {
  const capability = path.split("/")[1];
  return `---\nid: ${type}-1\ntype: ${type}\ntitle: ${type} title\nstatus: approved\nowners:\n  - product@example.com\ncapabilities:\n  - ${capability}\n${extra}---\n# ${type} title\n`;
}

describe("parseContextSnapshot", () => {
  test.each(["not-started", "in-progress", "in-review", "done"])(
    "preserves %s delivery, unknown Handles and old merge notes",
    (status) => {
      const path = "context/product/stories/outcome.md";
      const body = "## Delivery\nMerged last year.\n";
      const base =
        artifact(
          path,
          "story",
          `custom: retained\ndelivery:\n  status: ${status}\n  assignees: ["@unknown@remote.example"]\n`,
        ) + body;
      const rendered = renderContextArtifact(base, {
        ...editableArtifact(path, base, ["product"])!,
        title: "Edited",
      });
      expect(rendered).toContain('"@unknown@remote.example"');
      const parsed = parseContextSnapshot(
        [{ path, content: rendered }],
        ["product"],
      ).artifacts[0]!;
      expect(parsed.properties).toMatchObject({
        custom: "retained",
        delivery: { status, assignees: ["@unknown@remote.example"] },
      });
      expect(parsed.markdown).toContain(body);
    },
  );
  test.each(["proposed", "approved"] as const)(
    "new %s Stories start unassigned, legacy edits keep delivery implicit",
    (status) => {
      const path = "context/product/stories/outcome.md";
      const legacy = artifact(path, "story");
      const draft = { ...editableArtifact(path, legacy, ["product"])!, status };
      expect(renderContextArtifact("", draft)).toContain(
        "delivery:\n  status: not-started\n  assignees: []",
      );
      expect(renderContextArtifact(legacy, draft)).not.toContain("delivery:");
    },
  );

  test("a published story target round-trips, can be cleared, and conflicts with a concurrent retarget", () => {
    const path = "context/product/stories/outcome.md";
    const first = "22222222-2222-4333-8444-555555555555";
    const second = "33333333-2222-4333-8444-555555555555";
    const base = artifact(path, "story", `target_repository_id: ${first}\n`);
    const capabilities = ["product"] as const;
    const draft = editableArtifact(path, base, capabilities)!;
    expect(draft.targetRepositoryId).toBe(first);
    const cleared = { ...draft, targetRepositoryId: null };
    expect(renderContextArtifact(base, cleared)).not.toContain(
      "target_repository_id",
    );
    const current = renderContextArtifact(base, {
      ...draft,
      targetRepositoryId: second,
    });
    expect(
      mergeContextDraft(path, base, cleared, current, capabilities).conflicts,
    ).toContainEqual({
      field: "targetRepositoryId",
      base: first,
      draft: null,
      current: second,
    });
  });
  test("the form and the snapshot resolve the same feature for each supported reference", () => {
    const targets = [
      "feature-parent",
      "../features/parent.md^block",
      "../features/parent#Heading",
      "parent",
      "Parent capability",
      "/context/product/features/parent.md",
    ];
    const parentPath = "context/product/features/parent.md";
    const parent = artifact(parentPath, "feature")
      .replace("feature-1", "feature-parent")
      .replace("feature title", "Parent capability");
    const stories = targets.map((target, index) => {
      const path = `context/product/stories/outcome-${index}.md`;
      const content =
        artifact(
          path,
          "story",
          `relationships:\n  - type: part-of\n    target: ${JSON.stringify(target)}\n`,
        ).replace("id: story-1", `id: outcome-${index}`) +
        "## Description\nOutcome\n\n## Acceptance criteria\n- Condition\n";
      return { path, content, target };
    });
    const snapshot = parseContextSnapshot(
      [...stories, { path: parentPath, content: parent }],
      ["core", "product"],
    );
    const resolve = createContextTargetResolver(snapshot.artifacts);
    for (const { path, target } of stories) {
      const story = snapshot.artifacts.find((item) => item.path === path);
      expect(story?.relationships[0]?.targetPath, target).toBe(parentPath);
      expect(resolve(path, target), target).toBe(parentPath);
    }
    expect(snapshot.artifacts).toHaveLength(stories.length + 1);
    expect(resolve(stories[0]!.path, "absent")).toBeNull();
    expect(resolve(stories[0]!.path, "../features/parent.md/")).toBeNull();
  });
  test("form target resolution considers non-feature identities and ambiguous names in the full snapshot", () => {
    const resolve = createContextTargetResolver([
      {
        path: "context/product/features/parent.md",
        id: "feature-parent",
        title: "Shared name",
      },
      {
        path: "context/product/requirements/parent.md",
        id: "requirement-parent",
        title: "Shared name",
      },
    ]);
    expect(resolve("context/product/stories/outcome.md", "parent")).toBeNull();
    expect(
      resolve("context/product/stories/outcome.md", "Shared name"),
    ).toBeNull();
    expect(
      resolve("context/product/stories/outcome.md", "requirement-parent"),
    ).toBe("context/product/requirements/parent.md");
  });
  test("consecutive field changes cannot duplicate a section boundary and explicit raw repair keeps the latest buffer", () => {
    let source =
      "Preamble\n\n## Description\nOld outcome\n\n## Acceptance criteria\n- Condition\n\n## Appendix\nKeep\n";
    const original = source;
    let latest = "";
    for (const suffix of ["", " a", " ap", " appended"]) {
      latest = `Outcome\n\n## Notes\nKeep${suffix}`;
      expect(() => {
        source = updateStoryMarkdown(source, {
          description: latest,
          acceptanceCriteria: "- Condition",
        });
      }).toThrow("Your input is preserved");
      expect(source).toBe(original);
    }
    const repaired = updateStoryMarkdown(
      source,
      { description: latest, acceptanceCriteria: "- Condition" },
      { allowSectionBreaks: true },
    );
    expect(repaired.split("## Notes")).toHaveLength(2);
    expect(repaired).toContain("Keep appended");
    expect(repaired).toContain("## Appendix\nKeep\n");
  });
  test("story edits retain imported source through repeated no-op and targeted round trips", () => {
    const markdown =
      "Preamble\r\n\r\n## Description\r\n\r\nOriginal **outcome**.\r\n\r\n```md\r\n## Acceptance criteria\r\n```\r\n\r\n## Notes\r\nKeep ![[feature-1]] and [reference][ref].\r\n\r\n## Acceptance criteria\r\n- Observable\r\n\r\n# Appendix\r\n[ref]: https://example.com\r\n";
    const projection = projectStoryMarkdown(markdown);
    expect(projection.errors).toEqual([]);
    expect(projection.acceptanceCriteria).toBe("- Observable");
    expect(updateStoryMarkdown(markdown, projection)).toBe(markdown);
    const updated = updateStoryMarkdown(markdown, {
      ...projection,
      acceptanceCriteria: "- Changed",
    });
    expect(updated).toContain(
      "## Notes\r\nKeep ![[feature-1]] and [reference][ref].\r\n\r\n",
    );
    expect(updated).toContain("# Appendix\r\n[ref]: https://example.com\r\n");
    expect(
      updated.slice(0, updated.indexOf("## Acceptance criteria\r\n-")),
    ).toContain("Original **outcome**.");
    expect(updateStoryMarkdown(updated, projectStoryMarkdown(updated))).toBe(
      updated,
    );
    const base =
      "---\n# Imported\nid: story-imported\ntype: story\ntitle: Original # title note\nstatus: proposed\nowners: [one, two] # shared ownership\ncapabilities: [product, core]\nrelationships: []\ncustom: retained\n---\n" +
      markdown;
    const parsed = parseContextSnapshot(
      [{ path: "context/product/stories/imported.md", content: base }],
      ["core", "product"],
    ).artifacts[0]!;
    const rendered = renderContextArtifact(base, {
      id: parsed.id!,
      type: "story",
      title: parsed.title!,
      status: parsed.status!,
      owners: parsed.owners,
      capabilities: parsed.capabilities,
      relationships: [],
      markdown: updated,
    });
    expect(rendered).toContain("# shared ownership");
    expect(rendered).toContain("# title note");
    expect(rendered).toContain("custom: retained");
    const relatedBase = base.replace(
      "relationships: []",
      "relationships:\n  - type: depends-on # relationship comment\n    target: feature-existing\n    note: retained relationship metadata",
    );
    const relatedInput = {
      id: parsed.id!,
      type: "story" as const,
      title: parsed.title!,
      status: parsed.status!,
      owners: parsed.owners,
      capabilities: parsed.capabilities,
      relationships: [
        { type: "depends-on" as const, target: "feature-existing" },
      ],
      markdown: updated,
    };
    const parentFirst = relatedBase.replace(
      "relationships:\n",
      "relationships:\n  - type: part-of\n    target: feature-parent\n",
    );
    const statusChange = renderContextArtifact(parentFirst, {
      ...relatedInput,
      status: "approved",
      relationships: [
        ...relatedInput.relationships,
        { type: "part-of", target: "feature-parent" },
      ],
    });
    expect(statusChange).toContain(
      "relationships:\n  - type: part-of\n    target: feature-parent\n  - type: depends-on # relationship comment",
    );
    for (const relationships of [
      relatedInput.relationships,
      [
        ...relatedInput.relationships,
        { type: "part-of" as const, target: "feature-parent" },
      ],
    ]) {
      const related = renderContextArtifact(relatedBase, {
        ...relatedInput,
        relationships,
      });
      expect(related).toContain("# relationship comment");
      expect(related).toContain("note: retained relationship metadata");
    }
    for (const ambiguous of [
      markdown + "\r\n## Description\r\nDuplicate",
      markdown.replace("## Description", "# Description"),
      "## Description\n```md\n## Acceptance criteria\nunfinished",
    ]) {
      expect(() =>
        updateStoryMarkdown(ambiguous, {
          description: "Replace",
          acceptanceCriteria: "Keep",
        }),
      ).toThrow("Repair the Markdown");
    }
  });
  test("a criterion pin distinguishes repeated passages and preserves multiline Markdown", () => {
    const text = "- Save **my draft**\r\n  after reload.";
    const markdown = `## Description\r\n${text}\r\n\r\n## Acceptance criteria\r\n${text}\r\n${text}\r\n\r\n## Appendix\r\n- Ignore`;
    const offset = markdown.indexOf(
      text,
      markdown.indexOf("## Acceptance criteria"),
    );
    expect(storyCriterionPassages(markdown)).toEqual([
      { offset, text },
      { offset: markdown.lastIndexOf(text), text },
    ]);
    expect(
      storyCriterionPassages(
        `${markdown}\n## Acceptance criteria\n- Ambiguous`,
      ),
    ).toEqual([]);
  });
  test("reports each invalid story parent at its relationship in the pinned snapshot", () => {
    const path = "context/product/stories/story.md";
    const content =
      artifact(
        path,
        "story",
        "relationships:\n" +
          ["story-1", "requirement-1", "missing", "../features/feature.md"]
            .map((target) => `  - type: part-of\n    target: ${target}\n`)
            .join(""),
      ) + "## Description\nOutcome\n\n## Acceptance criteria\nCondition\n";
    const featurePath = "context/product/features/feature.md";
    const snapshot = parseContextSnapshot(
      [
        { path, content },
        {
          path: "context/product/requirements/rule.md",
          content: artifact(
            "context/product/requirements/rule.md",
            "requirement",
          ),
        },
        {
          path: featurePath,
          content: artifact(
            featurePath,
            "feature",
            "relationships:\n  - type: implements\n    target: absent\n",
          ),
        },
      ],
      ["core", "product"],
    );
    expect(
      snapshot.artifacts[0]!.errors.map(({ code, field }) => [field, code]),
    ).toEqual([
      ["relationships", "duplicate_story_parent"],
      ["relationships.0.target", "invalid_story_parent"],
      ["relationships.1.target", "invalid_story_parent"],
      ["relationships.2.target", "unresolved_relationship"],
      ["relationships.3.target", "invalid_story_parent"],
    ]);
  });
  test("rejects two parent references to the same valid feature", () => {
    const path = "context/product/stories/story.md";
    const feature = "context/product/features/feature.md";
    const parent = "  - type: part-of\n    target: feature-1\n";
    const content =
      artifact(path, "story", `relationships:\n${parent}${parent}`) +
      "## Description\nOutcome\n\n## Acceptance criteria\nCondition\n";
    const snapshot = parseContextSnapshot(
      [
        { path, content },
        { path: feature, content: artifact(feature, "feature") },
      ],
      ["core", "product"],
    );
    expect(snapshot.artifacts[0]?.errors).toEqual([
      expect.objectContaining({ code: "duplicate_story_parent" }),
    ]);
  });
  test("recognizes stories and validates their owned sections and typed feature parent", () => {
    const path = "context/product/stories/story-1.md";
    const feature = "context/product/features/feature.md";
    const content =
      artifact(
        path,
        "story",
        "relationships:\n  - type: part-of\n    target: feature-1\n",
      ) +
      "\n## Description\nAn outcome.\n\n## Acceptance criteria\n- An observable condition.\n";
    const files = [
      { path, content },
      { path: feature, content: artifact(feature, "feature") },
    ];
    expect(
      parseContextSnapshot(files, ["core", "product"]).artifacts[0],
    ).toMatchObject({
      type: "story",
      authoritative: true,
      relationships: [{ type: "part-of", targetPath: feature }],
    });
    expect(
      parseContextSnapshot(
        [
          {
            path,
            content: content.replace(
              "target: feature-1",
              "target: ../features/feature.md",
            ),
          },
          files[1]!,
        ],
        ["core", "product"],
      ).artifacts[0]!.authoritative,
    ).toBe(true);
    expect(
      validateContextDraft(
        files,
        "context/product/stories/duplicate.md",
        content,
        ["core", "product"],
      ).filter((item) => item.code === "duplicate_id"),
    ).toHaveLength(2);
    const invalid = parseContextSnapshot(
      [{ path, content: content.replace("## Description", "## Notes") }],
      ["core", "product"],
    ).artifacts[0]!;
    expect(invalid.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "description" }),
        expect.objectContaining({ code: "unresolved_relationship" }),
      ]),
    );
  });
  test("recognizes and validates every V1 canonical artifact type", () => {
    const files = Object.entries(canonicalPaths).map(([path, type]) => ({
      path,
      content: artifact(path, type),
    }));
    const snapshot = parseContextSnapshot(files, [
      "core",
      "product",
      "design",
      "delivery",
    ]);

    expect(snapshot.artifacts).toHaveLength(Object.keys(canonicalPaths).length);
    expect(snapshot.artifacts.map(({ type }) => type)).toEqual(
      Object.values(canonicalPaths),
    );
    expect(snapshot.artifacts.every(({ authoritative }) => authoritative)).toBe(
      true,
    );
  });

  test("resolves every relationship type plus Markdown links, wikilinks, and embeds", () => {
    const targetPath = "context/product/requirements/checkout.md";
    const sourcePath = "context/product/features/payments.md";
    const relationships = [
      "implements",
      "verified-by",
      "represented-by",
      "depends-on",
      "supersedes",
    ]
      .map((type) => `  - type: ${type}\n    target: requirement-checkout`)
      .join("\n");
    const snapshot = parseContextSnapshot(
      [
        {
          path: targetPath,
          content: artifact(targetPath, "requirement").replace(
            "requirement-1",
            "requirement-checkout",
          ),
        },
        {
          path: sourcePath,
          content: artifact(
            sourcePath,
            "feature",
            `relationships:\n${relationships}\n`,
          ).replace(
            "# feature title",
            "[Requirement](../requirements/checkout.md) [[requirement-checkout|Checkout]] ![[requirement-checkout]]",
          ),
        },
      ],
      ["core", "product"],
    );
    const source = snapshot.artifacts.find(({ path }) => path === sourcePath)!;

    expect(source.relationships.map(({ type }) => type)).toEqual([
      "implements",
      "verified-by",
      "represented-by",
      "depends-on",
      "supersedes",
    ]);
    expect(
      source.relationships.every(({ targetPath: path }) => path === targetPath),
    ).toBe(true);
    expect(source.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "markdown", targetPath }),
        expect.objectContaining({ kind: "wikilink", targetPath }),
        expect.objectContaining({ kind: "embed", targetPath }),
      ]),
    );
    expect(source.markdown).toContain("![[requirement-checkout]]");
  });

  test("keeps invalid canonical artifacts visible with actionable errors", () => {
    const malformed = "context/design/screens/broken.md";
    const disabled = "context/delivery/plans/disabled.md";
    const snapshot = parseContextSnapshot(
      [
        { path: malformed, content: "---\nid: [unterminated\n---\nBroken" },
        {
          path: disabled,
          content: artifact(
            disabled,
            "plan",
            "relationships:\n  - type: unknown\n    target: missing\n",
          ),
        },
      ],
      ["core", "design"],
    );

    expect(snapshot.artifacts.map(({ path }) => path)).toEqual([
      malformed,
      disabled,
    ]);
    expect(snapshot.artifacts[0]).toMatchObject({
      authoritative: false,
      errors: expect.arrayContaining([
        expect.objectContaining({ code: "invalid_front_matter" }),
      ]),
    });
    expect(snapshot.artifacts[1]).toMatchObject({
      authoritative: false,
      errors: expect.arrayContaining([
        expect.objectContaining({
          code: "capability_disabled",
          field: "capabilities",
        }),
        expect.objectContaining({
          code: "invalid_relationship_type",
          field: "relationships.0.type",
        }),
      ]),
    });
  });

  test("keeps files in invalid context-domain paths visible", () => {
    const path = "context/product/misc/misplaced.md";
    const snapshot = parseContextSnapshot(
      [{ path, content: artifact(path, "feature") }],
      ["core", "product"],
    );

    expect(snapshot.artifacts).toMatchObject([
      {
        path,
        authoritative: false,
        errors: expect.arrayContaining([
          expect.objectContaining({ code: "invalid_path", field: "path" }),
        ]),
      },
    ]);
  });

  test.each([
    { capabilities: ["core"] as const },
    { capabilities: ["core", "product"] as const },
    { capabilities: ["core", "design"] as const },
    { capabilities: ["core", "delivery"] as const },
  ])(
    "only treats files in enabled domains as authoritative for $capabilities",
    ({ capabilities }) => {
      const files = Object.entries(canonicalPaths).map(([path, type]) => ({
        path,
        content: artifact(path, type),
      }));
      const snapshot = parseContextSnapshot(files, capabilities);
      expect(
        snapshot.artifacts
          .filter((item) => item.authoritative)
          .map((item) => item.path),
      ).toEqual(
        files
          .map((file) => file.path)
          .filter((path) =>
            capabilities.some((capability) =>
              path.startsWith(`context/${capability}/`),
            ),
          ),
      );
    },
  );

  test("accepts CRLF front matter and rejects trailing text on a closing delimiter", () => {
    const path = "context/product/features/line-endings.md";
    const valid = artifact(path, "feature").replaceAll("\n", "\r\n");
    const invalid = artifact(path, "feature").replace(
      "\n---\n#",
      "\n---garbage\n#",
    );

    expect(
      parseContextSnapshot([{ path, content: valid }], ["core", "product"])
        .artifacts[0]?.authoritative,
    ).toBe(true);
    expect(
      parseContextSnapshot([{ path, content: invalid }], ["core", "product"])
        .artifacts[0]?.errors,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "invalid_front_matter" }),
      ]),
    );
  });

  test("reports malformed percent-encoded links without failing the snapshot", () => {
    const path = "context/product/features/malformed-link.md";
    const content = artifact(path, "feature").replace(
      "# feature title",
      "[Malformed](bad%url)",
    );
    const [parsed] = parseContextSnapshot(
      [{ path, content }],
      ["core", "product"],
    ).artifacts;

    expect(parsed).toMatchObject({
      authoritative: false,
      errors: expect.arrayContaining([
        expect.objectContaining({ code: "unresolved_link" }),
      ]),
    });
  });

  test("rejects circular YAML aliases without failing the snapshot", () => {
    const path = "context/product/features/circular.md";
    const content = artifact(path, "feature").replace(
      "status: approved",
      "status: approved\ncycle: &cycle\n  self: *cycle",
    );
    const [parsed] = parseContextSnapshot(
      [{ path, content }],
      ["core", "product"],
    ).artifacts;

    expect(parsed).toMatchObject({
      authoritative: false,
      errors: expect.arrayContaining([
        expect.objectContaining({ code: "invalid_front_matter" }),
      ]),
    });
    expect(() => JSON.stringify(parsed)).not.toThrow();
  });

  test("indexes document references and assets while ignoring link syntax inside code", () => {
    const path = "context/product/features/references.md";
    const content = artifact(path, "feature").replace(
      "# feature title",
      [
        "[Requirement][self] [[#Decisions]] [[feature-1#Decisions]] [[feature-1^evidence]]",
        "![Diagram](../assets/diagram.png) [Research](../research/report.pdf) ![[../assets/mockup.png]]",
        "`[[missing-inline]]`",
        "```md\n[[missing-fenced]]\n```",
        "[self]: references.md#Decisions",
      ].join("\n\n"),
    );
    const [parsed] = parseContextSnapshot(
      [{ path, content }],
      ["core", "product"],
    ).artifacts;

    expect(parsed?.authoritative).toBe(true);
    expect(parsed?.links).toHaveLength(7);
    expect(parsed?.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "markdown",
          label: "Requirement",
          target: "references.md#Decisions",
          targetPath: path,
        }),
        expect.objectContaining({
          kind: "wikilink",
          target: "#Decisions",
          targetPath: path,
        }),
        expect.objectContaining({
          target: "feature-1#Decisions",
          targetPath: path,
        }),
        expect.objectContaining({
          target: "feature-1^evidence",
          targetPath: path,
        }),
        expect.objectContaining({
          kind: "markdown-image",
          target: "../assets/diagram.png",
          targetPath: null,
        }),
        expect.objectContaining({
          target: "../research/report.pdf",
          targetPath: null,
        }),
        expect.objectContaining({
          target: "../assets/mockup.png",
          targetPath: null,
        }),
      ]),
    );
  });

  test("rejects undefined statuses and disabled secondary capabilities", () => {
    const path = "context/product/features/payments.md";
    const content = artifact(path, "feature")
      .replace("status: approved", "status: invented")
      .replace(
        "capabilities:\n  - product",
        "capabilities:\n  - product\n  - design",
      );
    const [parsed] = parseContextSnapshot(
      [{ path, content }],
      ["core", "product"],
    ).artifacts;

    expect(parsed?.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "invalid_status", field: "status" }),
        expect.objectContaining({
          code: "capability_disabled",
          field: "capabilities",
        }),
      ]),
    );
  });

  test("marks every artifact sharing a duplicate stable ID as non-authoritative", () => {
    const files = [
      {
        path: "context/product/features/one.md",
        content: artifact("context/product/features/one.md", "feature"),
      },
      {
        path: "context/product/features/two.md",
        content: artifact("context/product/features/two.md", "feature"),
      },
    ];
    const snapshot = parseContextSnapshot(files, ["core", "product"]);

    expect(snapshot.artifacts).toHaveLength(2);
    expect(
      snapshot.artifacts.every(({ authoritative }) => !authoritative),
    ).toBe(true);
    expect(
      snapshot.artifacts.every(({ errors }) =>
        errors.some(({ code }) => code === "duplicate_id"),
      ),
    ).toBe(true);
  });
});

describe("renderContextArtifact", () => {
  test("updates canonical fields while preserving unowned front matter and Markdown bytes", () => {
    const original =
      "---\n# keep this comment\nconcord_version: 1\nid: feature-old\ntype: feature\ntitle: Old title\nstatus: proposed\nowners: [old@example.com]\ncapabilities: [product]\ncustom:\n  nested: value\n---\n# Body\n\nKeep **all** of this.\n";

    const rendered = renderContextArtifact(original, {
      id: "feature-checkout",
      type: "feature",
      title: "Checkout",
      status: "active",
      owners: ["product@example.com"],
      capabilities: ["product"],
      relationships: [{ type: "implements", target: "requirement-checkout" }],
      markdown: "# Body\n\nKeep **all** of this.\n",
    });

    expect(rendered).toContain("# keep this comment");
    expect(rendered).toContain("concord_version: 1");
    expect(rendered).not.toContain("werkli_version:");
    expect(rendered).toContain("custom:\n  nested: value");
    expect(rendered).toContain(
      "relationships:\n  - type: implements\n    target: requirement-checkout",
    );
    expect(rendered.endsWith("---\n# Body\n\nKeep **all** of this.\n")).toBe(
      true,
    );
    expect(
      parseContextSnapshot(
        [{ path: "context/product/features/checkout.md", content: rendered }],
        ["core", "product"],
      ).artifacts[0],
    ).toMatchObject({ id: "feature-checkout", authoritative: false });
  });

  test("creates canonical front matter for a new artifact", () => {
    const rendered = renderContextArtifact("", {
      id: "requirement-checkout",
      type: "requirement",
      title: "Checkout",
      status: "proposed",
      owners: ["product@example.com"],
      capabilities: ["product"],
      relationships: [],
      markdown: "Describe checkout.\n",
    });

    expect(rendered).toBe(
      "---\nwerkli_version: 1\nid: requirement-checkout\ntype: requirement\ntitle: Checkout\nstatus: proposed\nowners:\n  - product@example.com\ncapabilities:\n  - product\nrelationships: []\n---\nDescribe checkout.\n",
    );
  });
});

describe("validateContextDraft", () => {
  test("reports errors introduced anywhere in the snapshot without inheriting unrelated errors", () => {
    const requirement = artifact(
      "context/product/requirements/checkout.md",
      "requirement",
    ).replace("id: requirement-1", "id: requirement-checkout");
    const feature = artifact(
      "context/product/features/payments.md",
      "feature",
      "relationships:\n  - type: implements\n    target: requirement-checkout\n",
    );
    const invalid = {
      path: "context/product/features/legacy.md",
      content: "Legacy content without front matter.\n",
    };

    const errors = validateContextDraft(
      [
        {
          path: "context/product/requirements/checkout.md",
          content: requirement,
        },
        { path: "context/product/features/payments.md", content: feature },
        invalid,
      ],
      "context/product/requirements/checkout.md",
      requirement.replace(
        "id: requirement-checkout",
        "id: requirement-renamed",
      ),
      ["core", "product"],
    );

    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "context/product/features/payments.md",
          code: "unresolved_relationship",
        }),
      ]),
    );
    expect(errors).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: invalid.path,
          code: "missing_front_matter",
        }),
      ]),
    );
  });
});

describe("mergeContextDraft", () => {
  test("asks before replacing an editor's unlink with a different story parent", () => {
    const path = "context/product/stories/outcome.md";
    const base = artifact(
      path,
      "story",
      "relationships:\n  - type: part-of\n    target: feature-before\n",
    );
    const draft = editableArtifact(path, base, ["product"])!;
    const result = mergeContextDraft(
      path,
      base,
      { ...draft, relationships: [] },
      base.replace("feature-before", "feature-after"),
      ["product"],
    );
    expect(result.conflicts).toMatchObject([
      {
        field: "relationships",
        draft: [],
        current: [{ type: "part-of", target: "feature-after" }],
      },
    ]);
  });
  const path = "context/product/features/payments.md";
  const base = artifact(
    path,
    "feature",
    "relationships:\n  - type: implements\n    target: requirement-old\n",
  ).replace("# feature title", "Original body.\n");

  test.each([
    ["A", "A", false, "A"],
    ["A", "B", false, "B"],
    ["B", "A", false, "B"],
    ["B", "B", false, "B"],
    ["B", "C", false, null],
    ["A", "A", true, "A"],
    ["A", "B", true, null],
    ["B", "A", true, "B"],
    ["B", "B", true, "B"],
    ["B", "C", true, null],
  ] as const)(
    "merges title A with draft %s and source %s, resolved: %s",
    (title, source, resolved, expected) => {
      const original = base.replace("title: feature title", "title: A");
      const draft = editableArtifact(path, original, ["product"])!;
      const result = mergeContextDraft(
        path,
        original,
        { ...draft, title },
        original.replace("title: A", `title: ${source}`),
        ["product"],
        "",
        resolved ? ["title"] : [],
      );
      if (expected === null) {
        expect(result.markdown).toBeNull();
        expect(result.conflicts).toEqual([
          { field: "title", base: "A", draft: title, current: source },
        ]);
      } else {
        expect(result.conflicts).toEqual([]);
        expect(result.artifact.title).toBe(expected);
        expect(result.markdown).toContain(`title: ${expected}`);
      }
    },
  );

  test("combines independent canonical and Markdown changes", () => {
    const draft = parseContextSnapshot(
      [{ path, content: base }],
      ["core", "product"],
    ).artifacts[0]!;
    const current = base
      .replace("title: feature title", "title: Upstream title")
      .replace("status: approved", "status: active");

    const result = mergeContextDraft(
      path,
      base,
      {
        id: draft.id!,
        type: draft.type!,
        title: draft.title!,
        status: draft.status!,
        owners: draft.owners,
        capabilities: draft.capabilities,
        relationships: draft.relationships.map(({ type, target }) => ({
          type,
          target,
        })),
        markdown: "Contributor body.\n",
      },
      current,
      ["core", "product"],
    );

    expect(result.conflicts).toEqual([]);
    expect(result.artifact).toMatchObject({
      title: "Upstream title",
      status: "active",
      markdown: "Contributor body.\n",
    });
    expect(result.markdown).toContain("title: Upstream title");
    expect(result.markdown).toContain("Contributor body.");
  });

  test("reports overlapping Markdown while retaining independent relationship replacements", () => {
    const parsed = parseContextSnapshot(
      [{ path, content: base }],
      ["core", "product"],
    ).artifacts[0]!;
    const current = base
      .replace("title: feature title", "title: Upstream title")
      .replace("Original body.\n", "Upstream body.\n")
      .replace("requirement-old", "requirement-upstream");
    const result = mergeContextDraft(
      path,
      base,
      {
        id: parsed.id!,
        type: parsed.type!,
        title: parsed.title!,
        status: parsed.status!,
        owners: parsed.owners,
        capabilities: parsed.capabilities,
        relationships: [{ type: "implements", target: "requirement-draft" }],
        markdown: "Contributor body.\n",
      },
      current,
      ["core", "product"],
    );

    expect(result.artifact).toMatchObject({
      title: "Upstream title",
      relationships: [
        { target: "requirement-draft" },
        { target: "requirement-upstream" },
      ],
      markdown: "Contributor body.\n",
    });
    expect(result.markdown).toBeNull();
    expect(result.conflicts).toMatchObject([
      {
        field: "markdown",
        base: "Original body.\n\n",
        draft: "Contributor body.\n",
        current: "Upstream body.\n",
      },
    ]);
  });

  test("keeps independent relationship additions from both editors", () => {
    const original = parseContextSnapshot(
      [{ path, content: base }],
      ["core", "product"],
    ).artifacts[0]!;
    const result = mergeContextDraft(
      path,
      base,
      {
        id: original.id!,
        type: original.type!,
        title: original.title!,
        status: original.status!,
        owners: original.owners,
        capabilities: original.capabilities,
        markdown: original.markdown,
        relationships: [
          ...original.relationships,
          { type: "implements", target: "requirement-draft" },
        ],
      },
      base.replace(
        "target: requirement-old",
        "target: requirement-old\n  - type: implements\n    target: requirement-current",
      ),
      ["core", "product"],
    );
    expect(result.conflicts).toEqual([]);
    expect(result.artifact.relationships.map((edge) => edge.target)).toEqual([
      "requirement-old",
      "requirement-draft",
      "requirement-current",
    ]);
  });

  test("combines edits to separate passages of the same document", () => {
    const source = base.replace("Original body.", "First.\n\nSecond.");
    const capabilities = ["core", "product"] as const;
    const draft = editableArtifact(path, source, capabilities)!;
    const merged = mergeContextDraft(
      path,
      source,
      { ...draft, markdown: draft.markdown.replace("First.", "Local.") },
      source.replace("Second.", "Published."),
      capabilities,
    );
    expect(merged.conflicts).toEqual([]);
    expect(merged.artifact.markdown).toContain("Local.\n\nPublished.");
  });

  test("both resolutions of an overlapping passage preserve independent edits", () => {
    const source = base.replace("Original body.", "First.\n\nShared.\n\nLast.");
    const capabilities = ["core", "product"] as const;
    const draft = editableArtifact(path, source, capabilities)!;
    const result = mergeContextDraft(
      path,
      source,
      {
        ...draft,
        markdown: draft.markdown
          .replace("First.", "Local first.")
          .replace("Shared.", "Local middle."),
      },
      source
        .replace("Last.", "Published last.")
        .replace("Shared.", "Published middle."),
      capabilities,
    );
    expect(result.artifact.markdown).toContain(
      "Local first.\n\nLocal middle.\n\nPublished last.",
    );
    expect(result.conflicts).toMatchObject([
      {
        field: "markdown",
        draft: result.artifact.markdown,
        current: expect.stringContaining(
          "Local first.\n\nPublished middle.\n\nPublished last.",
        ),
      },
    ]);
  });

  test("reports an upstream deletion instead of recreating the artifact silently", () => {
    const parsed = parseContextSnapshot(
      [{ path, content: base }],
      ["core", "product"],
    ).artifacts[0]!;
    const result = mergeContextDraft(
      path,
      base,
      {
        id: parsed.id!,
        type: parsed.type!,
        title: parsed.title!,
        status: parsed.status!,
        owners: parsed.owners,
        capabilities: parsed.capabilities,
        relationships: [],
        markdown: "Contributor body.\n",
      },
      null,
      ["core", "product"],
    );

    expect(result).toMatchObject({
      artifact: { markdown: "Contributor body.\n" },
      markdown: null,
      conflicts: [{ field: "artifact", current: null }],
    });
  });
});
