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
import { openInteractivePiSession } from "./interactive.js";
import * as pi from "./pi-durable.js";

const authors = ["Alice", "Bob"].map((name, i) => ({
  id: `00000000-0000-4000-8000-00000000000${i}`,
  name,
  email: `${name}@example.com`,
}));
const questions = [
  {
    id: "color",
    header: "Color",
    question: "Which color?",
    options: [{ label: "Blue" }],
  },
];

oracleProperty({
  id: "workbench-journal-recovery",
  owns: ["src/interactive.ts#openInteractivePiSession"],
  law: {
    statement:
      "Reopening a Workbench thread preserves message order, authors and the pending question. Answering the original task clears it across the next reopen.",
    authority:
      "Multiplayer author recovery and parked questions in interactive-environment.test.ts",
    limits:
      "Local SQLite journals with a simulated provider and one structured question.",
  },
  histories: {
    arbitrary: fc.array(
      fc.record({
        actor: fc.integer({ min: 0, max: authors.length - 1 }),
        reopen: fc.boolean(),
      }),
      { minLength: 1, maxLength: 3 },
    ),
    fixed: [
      {
        name: "same prompt from two participants",
        history: [
          { actor: 0, reopen: false },
          { actor: 1, reopen: true },
        ],
      },
    ],
    runs: 3,
    fixedSeeds: [42],
  },
  async driver(turns, observe) {
    const storageDir = await mkdtemp(join(tmpdir(), "concord-recovery-"));
    const config = {
      storageDir,
      worktreeDir: storageDir,
      model: "fixture",
      provider: "fixture",
    };
    let session:
      Awaited<ReturnType<typeof openInteractivePiSession>> | undefined;
    try {
      const models = await pi.createConfiguredModelsWithStore(config);
      const faux = fauxProvider({
        provider: config.provider,
        models: [{ id: config.model }],
      });
      faux.setResponses([
        ...turns.slice(1).map((_, i) => fauxAssistantMessage(`Reply ${i}`)),
        fauxAssistantMessage(fauxToolCall("question", { questions }), {
          stopReason: "toolUse",
        }),
        fauxAssistantMessage("Finished"),
      ]);
      models.models.setProvider(faux.provider);
      using _provider = vi
        .spyOn(pi, "createConfiguredModelsWithStore")
        .mockResolvedValue(models);
      session = await openInteractivePiSession(config);
      for (const [i, turn] of turns.entries()) {
        if (turn.reopen) {
          await session.close();
          session = await openInteractivePiSession(config);
        }
        await session.submit(
          "Check the build",
          "follow-up",
          authors[turn.actor],
        );
        if (i < turns.length - 1)
          await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
      }
      const active = session;
      const pending = await vi.waitFor(
        async () => {
          const [question] = (await active.snapshot()).pendingQuestions;
          if (!question)
            throw new Error("No pending question after the last prompt");
          return question;
        },
        { timeout: 3000 },
      );
      await session.close();
      session = await openInteractivePiSession(config);
      const parked = await session.snapshot();
      observe(
        "parked",
        parked.pendingQuestions.map((q) => ({
          original: q.taskId === pending.taskId,
          questions: q.questions,
        })),
      );
      const result = await session.respond(pending.taskId, {
        kind: "answered",
        answers: [{ id: "color", values: ["Blue"] }],
      });
      observe("response", result);
      if (result !== "delivered") return;
      await session.conversation.waitForIdle(BACKGROUND_CONTEXT);
      await session.close();
      session = await openInteractivePiSession(config);
      const recovered = await session.snapshot();
      observe("pending", recovered.pendingQuestions);
      observe(
        "answers",
        recovered.items
          .filter((item) => item.kind === "question")
          .map((item) => item.questionAnswers),
      );
      observe(
        "messages",
        recovered.items
          .filter((item) => item.kind === "user" || item.kind === "assistant")
          .map(({ kind, text, author }) => ({ kind, text, author })),
      );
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
  model(turns) {
    return turns.flatMap(({ actor }, i) => [
      { kind: "user", text: "Check the build", author: authors[actor] },
      {
        kind: "assistant",
        text: i === turns.length - 1 ? "Finished" : `Reply ${i}`,
        author: undefined,
      },
    ]);
  },
  check(_, trace, messages) {
    const failure = trace.find(
      (entry) => entry.checkpoint === "recovery failed",
    );
    if (failure)
      return violation(
        "recovery",
        String(failure.value),
        "session remains usable",
      );
    return (
      differs("recovery", "journal continuity", trace, [
        { checkpoint: "parked", value: [{ original: true, questions }] },
        { checkpoint: "response", value: "delivered" },
        { checkpoint: "pending", value: [] },
        {
          checkpoint: "answers",
          value: [[{ prompt: "Which color?", answer: "Blue" }]],
        },
        { checkpoint: "messages", value: messages },
      ]) ?? pass
    );
  },
});
