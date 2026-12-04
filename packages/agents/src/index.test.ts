import { expect, test } from "vitest";
import {
  createDeterministicFakeAnalysisAdapter,
  type AgentSessionInput,
} from "./index.js";

async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const event of events) result.push(event);
  return result;
}

const input: AgentSessionInput = {
  sessionId: "session-13",
  requestedByUserId: "user-7",
  task: { id: "issue-13", instruction: "Review the pinned sources" },
  origin: { kind: "task", reference: "issue-13" },
  capabilities: ["core", "product"],
  sources: {
    context: {
      kind: "context",
      availability: "available",
      revision: "context-revision",
      evidence: [],
    },
    code: {
      kind: "code",
      availability: "available",
      revision: "code-revision",
      evidence: [],
    },
  },
};

const defaultExecutionProvenance = {
  agent: "concord-analysis-agent",
  adapter: "deterministic-fake",
  model: "deterministic-v1",
  provider: "concord",
};
const activeSignal = new AbortController().signal;

test("streams the successful session lifecycle in deterministic order", async () => {
  const adapter = createDeterministicFakeAnalysisAdapter();

  const firstRun = await collect(adapter.analyze(input, activeSignal));
  const replay = await collect(adapter.analyze(input, activeSignal));

  expect(replay).toEqual(firstRun);
  expect(adapter.executionProvenance).toEqual(defaultExecutionProvenance);
  expect(firstRun.map(({ sequence, type }) => [sequence, type])).toEqual([
    [1, "progress"],
    [2, "progress"],
    [3, "conversation"],
    [4, "finding"],
    [5, "progress"],
  ]);
  expect(
    firstRun
      .filter((event) => event.type === "progress")
      .map(({ state }) => state),
  ).toEqual(["queued", "running", "completed"]);
});

test("grounds its finding in deterministically ordered pinned evidence", async () => {
  const result = await collect(
    createDeterministicFakeAnalysisAdapter().analyze(
      {
        ...input,
        sources: {
          context: {
            kind: "context",
            availability: "available",
            revision: "context-revision",
            evidence: [
              {
                reference: "context/product/features/zeta.md",
                summary: "Zeta requirement",
              },
              {
                reference: "context/product/features/alpha.md",
                summary: "Alpha requirement",
              },
            ],
          },
          code: {
            kind: "code",
            availability: "available",
            revision: "code-revision",
            evidence: [
              {
                reference: "src/session.ts:10-24",
                summary: "Session implementation",
              },
            ],
          },
        },
      },
      activeSignal,
    ),
  );

  expect(result.find((event) => event.type === "finding")).toEqual({
    sequence: 4,
    type: "finding",
    finding: {
      id: "finding:session-13",
      title: "Analysis of issue-13",
      summary: "Reviewed 3 evidence items for: Review the pinned sources",
      evidenceReferences: [
        {
          source: "context",
          revision: "context-revision",
          reference: "context/product/features/alpha.md",
        },
        {
          source: "context",
          revision: "context-revision",
          reference: "context/product/features/zeta.md",
        },
        {
          source: "code",
          revision: "code-revision",
          reference: "src/session.ts:10-24",
        },
      ],
      evidenceCoverage: {
        level: "complete",
        availableSources: ["context", "code"],
        unavailableSources: [],
        evidenceCount: 3,
      },
      uncertainty: "low",
      relationships: [],
      executionProvenance: defaultExecutionProvenance,
    },
  });
});

test("reports no evidence coverage when both sources are available but empty", async () => {
  const result = await collect(
    createDeterministicFakeAnalysisAdapter().analyze(input, activeSignal),
  );

  expect(
    result.find((event) => event.type === "finding")?.finding,
  ).toMatchObject({
    evidenceReferences: [],
    evidenceCoverage: {
      level: "none",
      availableSources: ["context", "code"],
      unavailableSources: [],
      evidenceCount: 0,
    },
    executionProvenance: defaultExecutionProvenance,
  });
});

test("completes with reduced coverage when optional context is unavailable", async () => {
  const result = await collect(
    createDeterministicFakeAnalysisAdapter().analyze(
      {
        ...input,
        capabilities: ["core"],
        sources: {
          context: {
            kind: "context",
            availability: "unavailable",
            revision: "requested-context-revision",
            reason: "product capability is unavailable",
          },
          code: {
            kind: "code",
            availability: "available",
            revision: "code-revision",
            evidence: [
              {
                reference: "src/session.ts",
                summary: "Session implementation",
              },
            ],
          },
        },
      },
      activeSignal,
    ),
  );

  const findingEvent = result.find((event) => event.type === "finding");
  expect(findingEvent?.finding).toMatchObject({
    evidenceReferences: [
      {
        source: "code",
        revision: "code-revision",
        reference: "src/session.ts",
      },
    ],
    evidenceCoverage: {
      level: "partial",
      availableSources: ["code"],
      unavailableSources: [
        { source: "context", reason: "product capability is unavailable" },
      ],
      evidenceCount: 1,
    },
    uncertainty: "medium",
  });
  expect(result.at(-1)).toMatchObject({ type: "progress", state: "completed" });
});

test("preserves and orders human-confirmed and agent-discovered relationship provenance", async () => {
  const result = await collect(
    createDeterministicFakeAnalysisAdapter().analyze(
      {
        ...input,
        sources: {
          ...input.sources,
          context: {
            kind: "context",
            availability: "available",
            revision: "context-revision",
            evidence: [
              {
                reference: "context/product/features/session.md",
                summary: "Session feature",
                relationships: [
                  {
                    type: "depends-on",
                    source: "session-feature",
                    target: "event-log",
                    provenance: "agent_discovered",
                  },
                  {
                    type: "implements",
                    source: "session-feature",
                    target: "session-requirement",
                    provenance: "human_confirmed",
                  },
                ],
              },
            ],
          },
        },
      },
      activeSignal,
    ),
  );

  const findingEvent = result.find((event) => event.type === "finding");
  expect(findingEvent?.finding.relationships).toEqual([
    {
      type: "depends-on",
      source: "session-feature",
      target: "event-log",
      provenance: "agent_discovered",
    },
    {
      type: "implements",
      source: "session-feature",
      target: "session-requirement",
      provenance: "human_confirmed",
    },
  ]);
});

test("emits a deterministic requested failure for worker tests", async () => {
  const adapter = createDeterministicFakeAnalysisAdapter({
    failure: {
      code: "fake_provider_failure",
      message: "Requested fake failure",
      retryable: true,
    },
  });

  const result = await collect(adapter.analyze(input, activeSignal));

  expect(result).toEqual([
    {
      sequence: 1,
      type: "progress",
      state: "queued",
      message: "Analysis queued",
    },
    {
      sequence: 2,
      type: "progress",
      state: "running",
      message: "Analysis started",
    },
    {
      sequence: 3,
      type: "conversation",
      role: "assistant",
      message: "Analyzing task: Review the pinned sources",
    },
    {
      sequence: 4,
      type: "failure",
      code: "fake_provider_failure",
      message: "Requested fake failure",
      retryable: true,
    },
    {
      sequence: 5,
      type: "progress",
      state: "failed",
      message: "Analysis failed",
    },
  ]);
});

test("does not start when analysis is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();

  expect(
    await collect(
      createDeterministicFakeAnalysisAdapter().analyze(
        input,
        controller.signal,
      ),
    ),
  ).toEqual([]);
});

test("stops cleanly when analysis is aborted between events", async () => {
  const controller = new AbortController();
  const iterator = createDeterministicFakeAnalysisAdapter()
    .analyze(input, controller.signal)
    [Symbol.asyncIterator]();

  expect(await iterator.next()).toMatchObject({
    done: false,
    value: { sequence: 1 },
  });
  controller.abort();

  expect(await iterator.next()).toEqual({ done: true, value: undefined });
});
