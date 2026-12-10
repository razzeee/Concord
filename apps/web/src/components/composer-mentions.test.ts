import { describe, expect, it } from "vitest";
import {
  applyMention,
  findActiveMention,
  parseMentionContextBlocks,
} from "./composer-mentions";

describe("composer-mentions", () => {
  it("detects an active @mention at start of input or after whitespace", () => {
    expect(findActiveMention("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(findActiveMention("@search", 7)).toEqual({
      start: 0,
      end: 7,
      query: "search",
    });
    expect(findActiveMention("Check @src/app", 14)).toEqual({
      start: 6,
      end: 14,
      query: "src/app",
    });
    expect(findActiveMention("Look at\n@Code", 13)).toEqual({
      start: 8,
      end: 13,
      query: "Code",
    });
  });

  it("ignores @ inside email addresses or after whitespace following a mention", () => {
    expect(findActiveMention("user@example.com", 16)).toBeNull();
    expect(findActiveMention("Check @src/app.ts next", 22)).toBeNull();
    expect(findActiveMention("Plain text without mentions", 10)).toBeNull();
  });

  it("applies file and symbol mentions and places the cursor after the inserted token", () => {
    const fileMention = findActiveMention("Update @code", 12)!;
    expect(
      applyMention("Update @code", fileMention, {
        kind: "file",
        path: "apps/web/src/pages/code-pages.tsx",
        language: "tsx",
      }),
    ).toEqual({
      value: "Update @apps/web/src/pages/code-pages.tsx ",
      cursor: 42,
    });

    const symbolMention = findActiveMention("Fix @search in place", 11)!;
    expect(
      applyMention("Fix @search in place", symbolMention, {
        kind: "symbol",
        name: "searchApplicationIndex",
        symbolKind: "function",
        path: "packages/index/src/search.ts",
        startLine: 42,
      }),
    ).toEqual({
      value:
        "Fix @searchApplicationIndex (packages/index/src/search.ts:42) in place",
      cursor: 61,
    });
  });

  it("parses and strips primed mentioned_file and mentioned_symbol blocks for readable transcripts", () => {
    const raw = [
      "Fix @searchApplicationIndex (packages/index/src/search.ts:42) and @src/app.ts",
      "",
      '<mentioned_symbol name="searchApplicationIndex" path="packages/index/src/search.ts" line="42" lines="32-92">',
      "export function searchApplicationIndex() {}",
      "</mentioned_symbol>",
      "",
      '<mentioned_file path="src/app.ts" lines="1-120" truncated="true">',
      "const a = '&lt;/mentioned_file&gt;';",
      "</mentioned_file>",
    ].join("\n");

    expect(parseMentionContextBlocks(raw)).toEqual({
      displayText:
        "Fix @searchApplicationIndex (packages/index/src/search.ts:42) and @src/app.ts",
      loadedMentions: [
        {
          kind: "symbol",
          name: "searchApplicationIndex",
          path: "packages/index/src/search.ts",
          line: 42,
          lines: "32-92",
        },
        {
          kind: "file",
          path: "src/app.ts",
          lines: "1-120",
          truncated: true,
        },
      ],
    });
  });

  it("preserves quoted mention tags and strips generated context with fenced code", () => {
    const literal = '<mentioned_file path="example">quoted</mentioned_file>';
    const text = [
      `Test \`${literal}\``,
      `- \`\`\`xml\n  ${literal}\n  \`\`\`\``,
      `> \`\`\`xml\n> ${literal}`,
    ].join("\n\n");
    const context =
      '<mentioned_file path="src/app.md">\n```ts\nconst hidden = true;\n```\n</mentioned_file>';
    expect(parseMentionContextBlocks(`${text}\n\n${context}`)).toEqual({
      displayText: text,
      loadedMentions: [{ kind: "file", path: "src/app.md" }],
    });
  });
});
