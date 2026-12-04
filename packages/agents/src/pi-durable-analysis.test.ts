import { expect, test, vi } from "vitest";
import { createPiDurableAnalysisAdapter } from "./pi-durable-analysis.js";
import type { AgentSessionInput } from "./index.js";
import {
  PiDurableDriverError,
  piDurableVersion,
  type PiDurableTurn,
  type PiDurableTurnRequest,
} from "./pi-durable.js";

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of source) values.push(value);
  return values;
}

const input: AgentSessionInput = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  requestedByUserId: "reviewer",
  task: { id: "story-checkout", instruction: "Review the saved story" },
  origin: { kind: "artifact", reference: "story-checkout" },
  capabilities: ["core", "product"],
  sources: {
    context: {
      kind: "context",
      availability: "available",
      revision: "a".repeat(40),
      evidence: [{ reference: "stories/checkout.md", summary: "Checkout" }],
    },
    code: {
      kind: "code",
      availability: "unavailable",
      revision: "0".repeat(40),
      reason: "No code source",
    },
  },
};

const finding = {
  title: "Missing empty state",
  summary: "Specify what happens when the cart is empty.",
  uncertainty: "medium",
  evidenceReferences: [
    {
      source: "context",
      revision: "a".repeat(40),
      reference: "stories/checkout.md",
    },
  ],
};

function adapter(
  findings: unknown[],
  extra: Partial<Parameters<typeof createPiDurableAnalysisAdapter>[0]> = {},
) {
  const state = {
    phase: "completed",
    output: { text: JSON.stringify({ findings }) },
  } as PiDurableTurn;
  const driver = {
    prepare: vi.fn(async (_request: PiDurableTurnRequest) => state),
    advance: vi.fn(async () => state),
    cancel: vi.fn(async () => state),
  };
  const retainForReconciliation = vi.fn(async (_reason: string) => {});
  const agent = createPiDurableAnalysisAdapter({
    providerID: "managed",
    modelID: "vision",
    ...extra,
    bind: async () => ({
      driver,
      retainForReconciliation,
      request: {
        workspaceId: "22222222-2222-4222-8222-222222222222",
        operationId: "33333333-3333-4333-8333-333333333333",
        runtimeId: "44444444-4444-4444-8444-444444444444",
        directory: "/workspace",
        agent: "plan",
        permissions: [{ permission: "*", pattern: "*", action: "deny" }],
      },
    }),
  });
  return { agent, driver, retainForReconciliation };
}

test("real-adapter report mapping retains exact evidence and never claims full coverage", async () => {
  const { agent, driver } = adapter([finding]);
  const events = await collect(
    agent.analyze(input, new AbortController().signal),
  );
  expect(events.find((event) => event.type === "finding")).toMatchObject({
    finding: {
      evidenceReferences: finding.evidenceReferences,
      evidenceCoverage: {
        level: "partial",
        unavailableSources: [{ source: "code", reason: "No code source" }],
      },
      executionProvenance: {
        agent: "pi-durable",
        adapter: `pi-durable-${piDurableVersion}`,
        provider: "managed",
        model: "vision",
      },
    },
  });
  expect(driver.prepare.mock.calls[0]?.[0]).toMatchObject({
    sessionId: input.sessionId,
  });
});

test("accepts a single fenced JSON report from the provider", async () => {
  const { agent, driver } = adapter([]);
  driver.advance.mockResolvedValue({
    phase: "completed",
    output: {
      text: "```json\n" + JSON.stringify({ findings: [finding] }) + "\n```",
    },
  } as PiDurableTurn);
  const events = await collect(
    agent.analyze(input, new AbortController().signal),
  );
  expect(events.find((event) => event.type === "finding")).toMatchObject({
    finding: { evidenceReferences: finding.evidenceReferences },
  });
});

test("rejects the entire report if a finding cites invented evidence", async () => {
  const { agent } = adapter([
    finding,
    {
      ...finding,
      evidenceReferences: [
        { ...finding.evidenceReferences[0], reference: "invented.md" },
      ],
    },
  ]);
  const events = await collect(
    agent.analyze(input, new AbortController().signal),
  );
  expect(events.some((event) => event.type === "finding")).toBe(false);
  expect(events.at(-1)).toMatchObject({
    type: "failure",
    code: "pi_durable_unsupported_evidence",
  });
});

test("uncited observations have high uncertainty", async () => {
  const { agent } = adapter([
    { ...finding, evidenceReferences: [], uncertainty: "low" },
  ]);
  const events = await collect(
    agent.analyze(input, new AbortController().signal),
  );
  expect(events.find((event) => event.type === "finding")).toMatchObject({
    finding: { uncertainty: "high", evidenceCoverage: { level: "none" } },
  });
});

test("keeps honest partial coverage when both sources are available", async () => {
  const { agent } = adapter([finding]);
  const events = await collect(
    agent.analyze(
      {
        ...input,
        sources: {
          ...input.sources,
          code: {
            kind: "code",
            availability: "available",
            revision: "b".repeat(40),
            evidence: [],
          },
        },
      },
      new AbortController().signal,
    ),
  );
  expect(events.find((event) => event.type === "finding")).toMatchObject({
    finding: {
      evidenceCoverage: {
        level: "partial",
        availableSources: ["context", "code"],
      },
    },
  });
});

test("hands unfinished work back to its durable runtime owner before exiting", async () => {
  const { agent, driver, retainForReconciliation } = adapter([], {
    maximumPolls: 1,
    pollMilliseconds: 1,
  });
  driver.advance.mockResolvedValue({ phase: "running" } as PiDurableTurn);
  const events = await collect(
    agent.analyze(input, new AbortController().signal),
  );
  expect(retainForReconciliation).toHaveBeenCalledWith(
    "pi_durable_reconciliation_pending",
  );
  expect(driver.cancel).toHaveBeenCalledTimes(1);
  expect(events.at(-1)).toMatchObject({ type: "failure" });
});

test("does not emit successful findings after cancellation during an awaited advance", async () => {
  const { agent, driver, retainForReconciliation } = adapter([finding]);
  const controller = new AbortController();
  driver.advance.mockImplementation(async () => {
    controller.abort();
    return {
      phase: "completed",
      output: { text: JSON.stringify({ findings: [finding] }) },
    } as PiDurableTurn;
  });
  const events = await collect(agent.analyze(input, controller.signal));
  expect(
    events.some(
      (event) =>
        event.type === "finding" ||
        (event.type === "progress" && event.state === "completed"),
    ),
  ).toBe(false);
  expect(retainForReconciliation).toHaveBeenCalled();
});

test("reconciles a lost acknowledgement through the same driver operation", async () => {
  const { agent, driver } = adapter([finding], {
    maximumPolls: 3,
    pollMilliseconds: 1,
  });
  driver.advance.mockRejectedValueOnce(
    new PiDurableDriverError("pi_durable_dispatch_uncertain"),
  );
  const events = await collect(
    agent.analyze(input, new AbortController().signal),
  );
  expect(driver.prepare).toHaveBeenCalledTimes(1);
  expect(driver.advance).toHaveBeenCalledTimes(2);
  expect(events.at(-1)).toMatchObject({ type: "progress", state: "completed" });
  expect(driver.cancel).not.toHaveBeenCalled();
});

test("retains runtime ownership when the event consumer closes early", async () => {
  const { agent, retainForReconciliation } = adapter([finding]);
  const iterator = agent
    .analyze(input, new AbortController().signal)
    [Symbol.asyncIterator]();
  await iterator.next();
  await iterator.return?.();
  expect(retainForReconciliation).toHaveBeenCalledWith(
    "pi_durable_consumer_closed",
  );
});
