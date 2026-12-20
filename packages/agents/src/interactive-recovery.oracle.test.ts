import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import {
  type InteractiveSessionHandle,
  type NormalizedTranscriptItem,
  openInteractivePiSession,
} from "./interactive.js";
import * as pi from "./pi-durable.js";

const authors = {
  Alice: { id: "00000000-0000-4000-8000-000000000000", name: "Alice" },
  Bob: { id: "00000000-0000-4000-8000-000000000001", name: "Bob" },
};
const actor = fc.constantFrom("Alice", "Bob");
const colorQuestion = (question: string) => ({
  id: "color",
  header: "Color",
  question,
  options: [{ label: "Blue" }, { label: "Red" }],
});
const questions = {
  first: colorQuestion("Which color?"),
  second: colorQuestion("Which backup color?"),
};
type Task = keyof typeof questions;

const actions = fc.array(
  fc.oneof(fc.constantFrom("reopen", "abort"), {
    weight: 3,
    arbitrary: fc.record({
      actor,
      task: fc.oneof(
        { weight: 2, arbitrary: fc.constant("first" as const) },
        fc.constant("second" as const),
        fc.constant("unknown" as const),
      ),
      reply: fc.constantFrom("Blue", "Red", "dismiss"),
    }),
  }),
  { minLength: 2, maxLength: 8 },
);
const turns = fc.array(
  fc.record({
    actor,
    reopen: fc.boolean(),
  }),
  { minLength: 1, maxLength: 3 },
);

oracleProperty({
  id: "workbench-journal-recovery",
  owns: ["src/interactive.ts#openInteractivePiSession"],
  law: {
    statement:
      "Reopening preserves messages, accepted answers, authors and the pending question. Late replies cannot change them.",
    authority:
      "Multiplayer author recovery and parked questions in interactive-environment.test.ts",
    limits:
      "Local SQLite journals with a simulated provider and two successive Structured questions.",
  },
  histories: {
    arbitrary: fc.record({ turns, actions }),
    measured: [
      "Blue",
      "Red",
      "dismiss",
      "reopen",
      "abort",
      "closed",
      "not_found",
      "delivered",
    ],
    fixed: [
      {
        name: "Bob's late Red leaves Alice's Blue and the second task intact",
        history: {
          turns: [
            { actor: "Alice", reopen: false },
            { actor: "Bob", reopen: true },
          ],
          actions: [
            { actor: "Alice", task: "first", reply: "Blue" },
            "reopen",
            { actor: "Bob", task: "first", reply: "Red" },
            { actor: "Bob", task: "second", reply: "Red" },
            "reopen",
          ],
        },
      },
      {
        name: "dismissal and retries survive reopening",
        history: {
          turns: [{ actor: "Bob", reopen: false }],
          actions: [
            "reopen",
            { actor: "Bob", task: "unknown", reply: "Red" },
            { actor: "Alice", task: "first", reply: "dismiss" },
            "reopen",
            { actor: "Bob", task: "first", reply: "Blue" },
            { actor: "Alice", task: "second", reply: "Red" },
            "reopen",
            { actor: "Alice", task: "second", reply: "Red" },
          ],
        },
      },
      {
        name: "abort preserves Bob's answer and closes the second question",
        history: {
          turns: [{ actor: "Alice", reopen: false }],
          actions: [
            { actor: "Bob", task: "first", reply: "Red" },
            "abort",
            "reopen",
            { actor: "Alice", task: "second", reply: "Blue" },
          ],
        },
      },
    ],
    runs: 3,
    fixedSeeds: [42],
  },
  reached({ actions }, trace) {
    return [
      ...actions.map((action) =>
        typeof action === "string" ? action : action.reply,
      ),
      ...trace
        .filter((entry) => entry.checkpoint === "response")
        .map((entry) => String(entry.value)),
    ];
  },
  async driver({ turns, actions }, observe) {
    const storageDir = await mkdtemp(join(tmpdir(), "concord-recovery-"));
    const config = {
      storageDir,
      worktreeDir: storageDir,
      model: "fixture",
      provider: "fixture",
    };
    let session: InteractiveSessionHandle | undefined;
    try {
      const models = await pi.createConfiguredModelsWithStore(config);
      const faux = fauxProvider({
        provider: config.provider,
        models: [{ id: config.model }],
      });
      faux.setResponses([
        ...turns.slice(1).map((_, i) => fauxAssistantMessage(`Reply ${i}`)),
        ...Object.values(questions).map((question) =>
          fauxAssistantMessage(
            fauxToolCall("question", { questions: [question] }),
            {
              stopReason: "toolUse",
            },
          ),
        ),
        fauxAssistantMessage("Finished"),
      ]);
      models.models.setProvider(faux.provider);
      using _provider = vi
        .spyOn(pi, "createConfiguredModelsWithStore")
        .mockResolvedValue(models);
      session = await openInteractivePiSession(config);
      const tasks = new Map<string, Task>();
      async function waitForQuestion(active: InteractiveSessionHandle) {
        const task = await vi.waitFor(
          async () => {
            const [pending] = (await active.snapshot()).pendingQuestions;
            if (!pending || tasks.has(pending.taskId))
              throw new Error("Expected a new pending question");
            return pending.taskId;
          },
          { timeout: 3000 },
        );
        tasks.set(task, tasks.size === 0 ? "first" : "second");
      }
      async function record(active: InteractiveSessionHandle) {
        const { pendingQuestions, items } = await active.snapshot();
        observe("snapshot", {
          pending: pendingQuestions.map(({ taskId, questions }) => ({
            task: tasks.get(taskId),
            questions,
          })),
          exchanges: items
            .filter((item) => item.kind === "question")
            .map(({ questionAnswers, author }) => ({
              questionAnswers,
              author,
            })),
          messages: items
            .filter((item) => item.kind === "user" || item.kind === "assistant")
            .map(({ kind, text, author }) => ({ kind, text, author })),
        });
      }
      for (const [i, turn] of turns.entries()) {
        if (turn.reopen) {
          await session.close();
          session = await openInteractivePiSession(config);
          await record(session);
        }
        await session.submit(
          "Check the build",
          "follow-up",
          authors[turn.actor],
        );
        if (i < turns.length - 1)
          await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
        else await waitForQuestion(session);
        await record(session);
      }
      for (const action of actions) {
        if (action === "reopen") {
          await session.close();
          session = await openInteractivePiSession(config);
        } else if (action === "abort") {
          await session.abort();
        } else {
          const result = await session.respond(
            [...tasks].find(([, name]) => name === action.task)?.[0] ??
              "999999",
            action.reply === "dismiss"
              ? { kind: "dismissed" }
              : {
                  kind: "answered",
                  answers: [{ id: "color", values: [action.reply] }],
                },
            authors[action.actor],
          );
          observe("response", result);
          if (result === "delivered") {
            if (tasks.size === 1) await waitForQuestion(session);
            else await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
          }
        }
        await record(session);
      }
    } catch (error) {
      observe(
        "recovery failed",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      await session?.close();
      await rm(storageDir, { recursive: true, force: true });
    }
  },
  model({ turns, actions }) {
    const messages: Pick<
      NormalizedTranscriptItem,
      "kind" | "text" | "author"
    >[] = [];
    const exchanges: Pick<
      NormalizedTranscriptItem,
      "questionAnswers" | "author"
    >[] = [];
    let pending: Task | undefined;
    const closed = new Set<Task>();
    const snapshot = () => ({
      checkpoint: "snapshot",
      value: {
        pending:
          pending !== undefined
            ? [{ task: pending, questions: [questions[pending]] }]
            : [],
        exchanges: [...exchanges],
        messages: [...messages],
      },
    });
    const trace: { checkpoint: string; value: unknown }[] = [];
    for (const [i, turn] of turns.entries()) {
      if (turn.reopen) trace.push(snapshot());
      messages.push({
        kind: "user",
        text: "Check the build",
        author: authors[turn.actor],
      });
      if (i < turns.length - 1)
        messages.push({
          kind: "assistant",
          text: `Reply ${i}`,
          author: undefined,
        });
      else pending = "first";
      trace.push(snapshot());
    }
    for (const action of actions) {
      if (action === "abort") {
        if (pending !== undefined) closed.add(pending);
        pending = undefined;
      } else if (action !== "reopen") {
        const { task, reply } = action;
        const result =
          task !== "unknown" && closed.has(task)
            ? "closed"
            : task === pending
              ? "delivered"
              : "not_found";
        trace.push({ checkpoint: "response", value: result });
        if (result === "delivered" && task !== "unknown") {
          closed.add(task);
          if (reply !== "dismiss")
            exchanges.push({
              questionAnswers: [
                { prompt: questions[task].question, answer: reply },
              ],
              author: authors[action.actor],
            });
          pending = task === "first" ? "second" : undefined;
          if (pending === undefined)
            messages.push({
              kind: "assistant",
              text: "Finished",
              author: undefined,
            });
        }
      }
      trace.push(snapshot());
    }
    return trace;
  },
  check(_, trace, expected) {
    const failure = trace.find(
      (entry) => entry.checkpoint === "recovery failed",
    );
    if (failure)
      return violation(
        "recovery",
        String(failure.value),
        "session remains usable",
      );
    return differs("recovery", "journal continuity", trace, expected) ?? pass;
  },
});
