import { expect, test } from "vitest";
import { createDeterministicCommandAnalysisAdapter } from "./index.js";

test("command analysis pauses on one fixed local write and resumes only from a durable outcome", async () => {
  const adapter = createDeterministicCommandAnalysisAdapter();
  const input = {
    sessionId: "session",
    requestedByUserId: "user",
    task: { id: "task';process.exit()", instruction: "Analyze" },
    origin: { kind: "task" as const, reference: "task" },
    capabilities: ["core" as const],
    sources: {
      context: {
        kind: "context" as const,
        availability: "unavailable" as const,
        revision: "0".repeat(40),
        reason: "none",
      },
      code: {
        kind: "code" as const,
        availability: "unavailable" as const,
        revision: "0".repeat(40),
        reason: "none",
      },
    },
  };
  const events = [];
  for await (const event of adapter.analyze(
    input,
    new AbortController().signal,
  ))
    events.push(event);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    type: "command",
    command: { executable: "node", workingDirectory: "." },
  });
  const resumed = [];
  for await (const event of adapter.analyze(
    { ...input, commandOutcome: { status: "review_denied", result: null } },
    new AbortController().signal,
  ))
    resumed.push(event);
  expect(resumed.some((event) => event.type === "command")).toBe(false);
  expect(resumed[0]).toMatchObject({
    type: "conversation",
    message: expect.stringContaining("review_denied"),
  });
  expect(resumed.at(-1)).toMatchObject({
    type: "progress",
    state: "completed",
  });
  const failed = [];
  for await (const event of adapter.analyze(
    {
      ...input,
      commandOutcome: {
        status: "failed",
        result: null,
        preparationReason: "source_unavailable",
      },
    },
    new AbortController().signal,
  ))
    failed.push(event);
  expect(failed[0]).toMatchObject({
    type: "conversation",
    message: expect.stringContaining("source_unavailable"),
  });
});
