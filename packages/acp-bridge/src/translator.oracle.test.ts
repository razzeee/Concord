import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import type { WorkbenchViewItem } from "./concord-client.js";
import { SessionViewTranslator } from "./translator.js";

const chunk = fc
  .string({ unit: "grapheme", minLength: 1, maxLength: 8 })
  .filter((text) => !text.includes("/"));

oracleProperty({
  id: "workbench-streaming",
  owns: [
    "src/translator.ts#SessionViewTranslator.translateSnapshot",
    "src/translator.ts#SessionViewTranslator.translateReceipt",
  ],
  law: {
    statement:
      "Each growing snapshot delivers only new text. Finalization delivers the remaining text once, even when the final snapshot repeats.",
    authority: "ACP live SSE streaming in bridge.test.ts",
    limits: "Append-only assistant text without worktree paths or tools.",
  },
  histories: {
    arbitrary: fc.array(
      fc.record({
        chunks: fc.array(chunk, { minLength: 1, maxLength: 5 }),
        suffix: fc.oneof(fc.constant(""), chunk),
        receiptFirst: fc.boolean(),
      }),
      { minLength: 1, maxLength: 3 },
    ),
    runs: 100,
    fixedSeeds: [42],
  },
  driver(turns, observe) {
    const translator = new SessionViewTranslator({ workspaceId: "workspace" });
    const items: WorkbenchViewItem[] = [];
    function snapshot(streamingText: string) {
      return translator.translateSnapshot({
        items,
        lastEntryId: items.length,
        busy: Boolean(streamingText),
        streamingText,
        activeTools: [],
      });
    }
    for (const { chunks, suffix, receiptFirst } of turns) {
      let text = "";
      for (const part of chunks) {
        text += part;
        observe("stream", snapshot(text));
        observe("repeat", snapshot(text));
      }
      const id = String(items.length + 1);
      items.push({ id, kind: "assistant", text: text + suffix });
      observe(
        "final",
        receiptFirst ? translator.translateReceipt(id, items) : snapshot(""),
      );
      observe("repeat", snapshot(""));
    }
  },
  model(turns) {
    function message(text: string) {
      return [
        {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      ];
    }
    return turns.flatMap(({ chunks, suffix }) => [
      ...chunks.flatMap((part) => [message(part), []]),
      suffix ? message(suffix) : [],
      [],
    ]);
  },
  check(_, trace, expected) {
    return (
      differs(
        "stream",
        "exactly once",
        trace.map((entry) => entry.value),
        expected,
      ) ?? pass
    );
  },
});

const journal = Array.from({ length: 12 }, (_, index): WorkbenchViewItem => ({
  id: String(index + 1),
  kind: index % 2 === 0 ? "user" : "assistant",
  text: `Message ${index + 1}`,
}));

oracleProperty({
  id: "workbench-replay",
  owns: [
    "src/translator.ts#SessionViewTranslator.translateSnapshot",
    "src/translator.ts#SessionViewTranslator.translateReceipt",
  ],
  law: {
    statement:
      "After every snapshot or receipt, the client has seen the longest journal prefix exactly once, in order, and its cursor points to the end of that prefix.",
    authority: "ACP session/load replay and receipt ordering in bridge.test.ts",
    limits:
      "Complete text message prefixes only, without live streaming or tools.",
  },
  histories: {
    arbitrary: fc.array(
      fc.oneof(
        fc.record({ snapshot: fc.integer({ min: 0, max: journal.length }) }),
        fc.record({
          receipt: fc
            .integer({ min: 2, max: journal.length })
            .filter((entry) => entry % 2 === 0),
        }),
      ),
      { minLength: 1, maxLength: 20 },
    ),
    runs: 100,
    fixedSeeds: [42],
    fixed: [
      {
        name: "receipt overtakes snapshot before reconnect",
        history: [
          { snapshot: 1 },
          { receipt: 4 },
          { snapshot: 2 },
          { snapshot: 4 },
          { snapshot: 6 },
          { receipt: 6 },
        ],
      },
    ],
  },
  driver(history, observe) {
    const translator = new SessionViewTranslator({ workspaceId: "workspace" });
    for (const step of history) {
      const updates =
        "receipt" in step
          ? translator.translateReceipt(
              String(step.receipt),
              journal.slice(0, step.receipt),
            )
          : translator.translateSnapshot({
              lastEntryId: step.snapshot,
              items: journal.slice(0, step.snapshot),
              busy: false,
              streamingText: "",
              activeTools: [],
            });
      observe("delivery", { cursor: translator.lastDeliveredEntryId, updates });
    }
  },
  model(history) {
    let cursor = 0;
    return history.map((step) => {
      const previous = cursor;
      cursor = Math.max(
        cursor,
        "receipt" in step ? step.receipt : step.snapshot,
      );
      const updates = journal.slice(previous, cursor).map(({ kind, text }) => ({
        sessionUpdate:
          kind === "user" ? "user_message_chunk" : "agent_message_chunk",
        content: { type: "text", text },
      }));
      return { cursor, updates };
    });
  },
  check(_, trace, expected) {
    return (
      differs(
        "delivery",
        "ordered replay",
        trace.map((entry) => entry.value),
        expected,
      ) ?? pass
    );
  },
});
