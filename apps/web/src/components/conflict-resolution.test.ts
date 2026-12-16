import { describe, expect, it } from "vitest";
import type { DraftArtifactInput } from "@concord/contracts";
import {
  applyConflictChoice,
  computeLineDiff,
  conflictFieldLabel,
  type ConflictEntry,
} from "./conflict-resolution";

const baseArtifact: DraftArtifactInput = {
  id: "story-1",
  type: "story",
  title: "My draft title",
  status: "proposed",
  owners: ["alice"],
  capabilities: ["product"],
  relationships: [{ type: "part-of", target: "feature-1" }],
  markdown: "## Description\n\nMy draft body",
};

describe("conflict-resolution helpers", () => {
  it("keeps unchanged lines around a small edit in a long draft", () => {
    const base = Array.from({ length: 250 }, (_, i) => `Line ${i}`).join("\n");
    const lines = computeLineDiff(base, base.replace("Line 120", "Updated"));
    expect(lines.filter((line) => line.kind !== "same")).toEqual([
      { kind: "remove", text: "Line 120" },
      { kind: "add", text: "Updated" },
    ]);
  });

  it("maps known fields to human-readable labels", () => {
    expect(conflictFieldLabel("title")).toBe("Title");
    expect(conflictFieldLabel("markdown")).toBe("Content");
    expect(conflictFieldLabel("relationships")).toBe("Relationships");
    expect(conflictFieldLabel("custom")).toBe("custom");
  });

  it("applies mine and current choices for scalar and array fields", () => {
    const titleConflict: ConflictEntry = {
      field: "title",
      base: "Original title",
      draft: "My draft title",
      current: "Current canonical title",
    };
    expect(
      applyConflictChoice(baseArtifact, titleConflict, "current").title,
    ).toBe("Current canonical title");
    expect(applyConflictChoice(baseArtifact, titleConflict, "mine").title).toBe(
      "My draft title",
    );

    const ownersConflict: ConflictEntry = {
      field: "owners",
      base: ["alice"],
      draft: ["alice", "bob"],
      current: ["carol"],
    };
    expect(
      applyConflictChoice(baseArtifact, ownersConflict, "current").owners,
    ).toEqual(["carol"]);
    expect(
      applyConflictChoice(baseArtifact, ownersConflict, "mine").owners,
    ).toEqual(["alice", "bob"]);

    const relConflict: ConflictEntry = {
      field: "relationships",
      base: [],
      draft: [{ type: "part-of", target: "feature-1" }],
      current: [{ type: "depends-on", target: "req-2" }],
    };
    expect(
      applyConflictChoice(baseArtifact, relConflict, "current").relationships,
    ).toEqual([{ type: "depends-on", target: "req-2" }]);
  });

  it("applies markdown conflict choices cleanly", () => {
    const markdownConflict: ConflictEntry = {
      field: "markdown",
      base: "## Description\n\nOriginal",
      draft: "## Description\n\nMy draft body",
      current: "## Description\n\nUpdated on main",
    };
    expect(
      applyConflictChoice(baseArtifact, markdownConflict, "current").markdown,
    ).toBe("## Description\n\nUpdated on main");
  });

  it("applies whole-artifact conflict choices without losing untouched fields", () => {
    const artifactConflict: ConflictEntry = {
      field: "artifact",
      base: { title: "Old" },
      draft: {
        title: "Restored title",
        markdown: "## Description\n\nRestored",
      },
      current: null,
    };
    const next = applyConflictChoice(baseArtifact, artifactConflict, "mine");
    expect(next.title).toBe("Restored title");
    expect(next.markdown).toBe("## Description\n\nRestored");
    expect(next.id).toBe("story-1");
  });
});
