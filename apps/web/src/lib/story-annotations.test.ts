import { describe, expect, it } from "vitest";
import {
  findQuoteInText,
  locateQuoteInBlocks,
  parseStoryBlocks,
} from "./story-annotations";

describe("story-annotations", () => {
  it("parses paragraphs and list items cleanly", () => {
    const blocks = parseStoryBlocks(
      "As a cashier I want to retry a refund.\n\n- Show the amount refunded\n- Include the original payment reference",
      "description",
    );
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toMatchObject({
      kind: "paragraph",
      text: "As a cashier I want to retry a refund.",
    });
    expect(blocks[1]).toMatchObject({
      kind: "list_item",
      marker: "-",
      text: "Show the amount refunded",
    });
    expect(blocks[2]).toMatchObject({
      kind: "list_item",
      marker: "-",
      text: "Include the original payment reference",
    });
  });

  it("matches quotes with whitespace and list-marker tolerance", () => {
    const text =
      "After a timeout, submit the same refund a second time without checking whether the first refund succeeded.";
    const match = findQuoteInText(
      text,
      "- submit  the same   refund a second time",
    );
    expect(match).not.toBeNull();
    expect(text.slice(match!.start, match!.end)).toBe(
      "submit the same refund a second time",
    );
  });

  it("locates a quote across description and acceptance criteria blocks", () => {
    const desc = parseStoryBlocks(
      "As a cashier I retry timed-out refunds.",
      "description",
    );
    const ac = parseStoryBlocks(
      "- Retry without checking the prior attempt.\n- Show receipt.",
      "acceptance_criteria",
    );
    const found = locateQuoteInBlocks(
      [...desc, ...ac],
      "Retry without checking the prior attempt.",
    );
    expect(found).toEqual({
      section: "acceptance_criteria",
      blockIndex: 0,
      start: 0,
      end: "Retry without checking the prior attempt.".length,
    });
  });
});
