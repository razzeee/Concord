import { describe, expect, it } from "vitest";
import { locateQuoteInBlocks, parseStoryBlocks } from "./story-annotations";

describe("story-annotations", () => {
  it("locates a quoted passage in the parsed story without including its list marker", () => {
    const description = parseStoryBlocks(
      "As a cashier I want to retry a refund.\n\n- Show the amount refunded\n- Include the original payment reference",
      "description",
    );
    expect(description).toHaveLength(3);
    expect(description[0]).toMatchObject({
      kind: "paragraph",
      text: "As a cashier I want to retry a refund.",
    });
    expect(description[1]).toMatchObject({
      kind: "list_item",
      marker: "-",
      text: "Show the amount refunded",
    });
    expect(description[2]).toMatchObject({
      kind: "list_item",
      marker: "-",
      text: "Include the original payment reference",
    });
    const ac = parseStoryBlocks(
      "- After a timeout, retry without checking the prior attempt.\n- Show receipt.",
      "acceptance_criteria",
    );
    const blocks = [...description, ...ac];
    expect(locateQuoteInBlocks(blocks, "retry a refund")).toEqual({
      section: "description",
      blockIndex: 0,
      start: "As a cashier I want to ".length,
      end: "As a cashier I want to retry a refund".length,
    });
    const found = locateQuoteInBlocks(blocks, "- retry  without   checking");
    expect(found).toEqual({
      section: "acceptance_criteria",
      blockIndex: 0,
      start: "After a timeout, ".length,
      end: "After a timeout, retry without checking".length,
    });
  });
});
