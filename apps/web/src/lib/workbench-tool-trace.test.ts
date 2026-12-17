import { expect, test } from "vitest";
import { groupTranscriptItems } from "./workbench-tool-trace";

test("interleaved results stay with their calls across a message boundary", () => {
  const turns = groupTranscriptItems([
    {
      id: "1",
      kind: "tool_call",
      toolCallId: "a",
      toolName: "read",
      text: '{"path":"a.ts"}',
    },
    {
      id: "2",
      kind: "tool_call",
      toolCallId: "b",
      toolName: "read",
      text: '{"path":"b.ts"}',
    },
    { id: "3", kind: "tool_result", toolCallId: "b", text: "contents" },
    { id: "4", kind: "assistant", text: "Checking the other file." },
    {
      id: "5",
      kind: "tool_result",
      toolCallId: "a",
      text: "ENOENT",
      isError: true,
    },
  ]);
  expect(turns).toMatchObject([
    {
      kind: "trace",
      steps: [
        {
          id: "1",
          label: "Checked a.ts · File not found",
          resultText: "ENOENT",
          failed: true,
        },
        { id: "2", label: "Read b.ts", resultText: "contents", failed: false },
      ],
    },
    { kind: "assistant", item: { id: "4" } },
  ]);
});

test("a result at the page boundary is visible until its earlier call loads", () => {
  const result = {
    id: "2",
    kind: "tool_result",
    toolCallId: "a",
    toolName: "grep",
    text: "No matches found.",
  } as const;
  expect(groupTranscriptItems([result])).toMatchObject([
    { kind: "trace", steps: [{ id: "2", resultText: result.text }] },
  ]);
  expect(
    groupTranscriptItems([
      {
        id: "1",
        kind: "tool_call",
        toolCallId: "a",
        toolName: "grep",
        text: '{"pattern":"billing"}',
      },
      result,
    ]),
  ).toMatchObject([
    {
      kind: "trace",
      steps: [
        {
          id: "1",
          label: 'Searched "billing" · No matches',
          resultText: result.text,
        },
      ],
    },
  ]);
});

test("an answered question replaces only its own tool call", () => {
  const turns = groupTranscriptItems([
    {
      id: "1",
      kind: "tool_call",
      toolCallId: "a",
      toolName: "question",
      text: "",
    },
    {
      id: "2",
      kind: "tool_call",
      toolCallId: "b",
      toolName: "find",
      text: "{}",
    },
    { id: "3", kind: "question", toolCallId: "a", text: "Desktop" },
  ]);
  expect(turns).toMatchObject([
    { kind: "trace", steps: [{ id: "2", label: "Found *" }] },
    { kind: "assistant", item: { kind: "question", text: "Desktop" } },
  ]);
});
