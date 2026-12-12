import type {
  AnalysisExecutionProvenance,
  AnalysisSessionEvidenceCoverage,
  AnalysisSessionEvidenceReference,
  AnalysisSessionFinding,
  AnalysisSessionFindingRelationship,
  AnalysisSessionRelationshipProvenance,
  AnalysisSessionSourceKind,
  Capability,
  Command,
  CommandResult,
  CommandTerminalStatus,
  CommandPreparationFailureReason,
} from "@concord/contracts";

export { piDurableAdapterName, piDurableVersion } from "./pi-durable.js";

export type RelationshipProvenance = AnalysisSessionRelationshipProvenance;
export type FindingRelationship = AnalysisSessionFindingRelationship;

export interface SnapshotEvidence {
  reference: string;
  summary: string;
  relationships?: readonly FindingRelationship[];
}

export interface AvailableSourceSnapshot<
  Kind extends AnalysisSource = AnalysisSource,
> {
  kind: Kind;
  availability: "available";
  revision: string;
  evidence: readonly SnapshotEvidence[];
}

export type AnalysisSource = AnalysisSessionSourceKind;

export interface UnavailableSourceSnapshot<
  Kind extends AnalysisSource = AnalysisSource,
> {
  kind: Kind;
  availability: "unavailable";
  revision: string;
  reason: string;
}

export type PinnedSourceSnapshot<Kind extends AnalysisSource = AnalysisSource> =
  AvailableSourceSnapshot<Kind> | UnavailableSourceSnapshot<Kind>;

export type EvidenceReference = AnalysisSessionEvidenceReference;
export type EvidenceCoverage = AnalysisSessionEvidenceCoverage;
export type AgentFinding = AnalysisSessionFinding;

export interface AgentSessionInput {
  connectorEvidence?: {
    penpot: {
      snapshots: readonly {
        fileId: string;
        snapshotId: string;
        revision: string;
        boardIds: string[];
      }[];
      summary: string;
    };
  };
  commandOutcome?: {
    status: CommandTerminalStatus;
    privateRequestDeclined?: boolean;
    result: CommandResult | null;
    preparationReason?: CommandPreparationFailureReason;
  };
  sessionId: string;
  requestedByUserId: string;
  task: { id: string; instruction: string };
  origin: { kind: "artifact" | "task"; reference: string };
  capabilities: readonly Capability[];
  sources: {
    context: PinnedSourceSnapshot<"context">;
    code: PinnedSourceSnapshot<"code">;
  };
}

export type AgentSessionEvent =
  | { sequence: number; type: "command"; command: Command }
  | {
      sequence: number;
      type: "progress";
      state: "queued" | "running" | "completed" | "failed";
      message: string;
    }
  | {
      sequence: number;
      type: "conversation";
      role: "assistant";
      message: string;
    }
  | { sequence: number; type: "finding"; finding: AgentFinding }
  | {
      sequence: number;
      type: "failure";
      code: string;
      message: string;
      retryable: boolean;
    };

export interface AgentAnalysisAdapter {
  readonly executionProvenance: AnalysisExecutionProvenance;
  analyze(
    input: AgentSessionInput,
    signal: AbortSignal,
  ): AsyncIterable<AgentSessionEvent>;
}

export interface RequestedFakeFailure {
  code: string;
  message: string;
  retryable: boolean;
}

export interface DeterministicFakeAnalysisOptions {
  failure?: RequestedFakeFailure;
  executionProvenance?: AnalysisExecutionProvenance;
}

const deterministicFakeExecutionProvenance: AnalysisExecutionProvenance = {
  agent: "concord-analysis-agent",
  adapter: "deterministic-fake",
  model: "deterministic-v1",
  provider: "concord",
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function createDeterministicFakeAnalysisAdapter(
  options: DeterministicFakeAnalysisOptions = {},
): AgentAnalysisAdapter {
  const requestedFailure = options.failure ? { ...options.failure } : undefined;
  const executionProvenance = {
    ...(options.executionProvenance ?? deterministicFakeExecutionProvenance),
  };
  return {
    executionProvenance,
    async *analyze(input, signal) {
      if (signal.aborted) return;
      const openingEvents: AgentSessionEvent[] = [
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
          message: `Analyzing task: ${input.task.instruction}`,
        },
      ];
      if (requestedFailure) {
        const events = [
          ...openingEvents,
          { sequence: 4, type: "failure", ...requestedFailure },
          {
            sequence: 5,
            type: "progress",
            state: "failed",
            message: "Analysis failed",
          },
        ] satisfies AgentSessionEvent[];
        for (const event of events) {
          if (signal.aborted) return;
          yield event;
        }
        return;
      }
      const sources: readonly PinnedSourceSnapshot[] = [
        input.sources.context,
        input.sources.code,
      ];
      const availableSources = sources.filter(
        (source): source is AvailableSourceSnapshot =>
          source.availability === "available",
      );
      const unavailableSources = sources.flatMap((source) =>
        source.availability === "unavailable"
          ? [{ source: source.kind, reason: source.reason }]
          : [],
      );
      const evidenceReferences = availableSources.flatMap((source) =>
        source.evidence
          .slice()
          .sort((left, right) => compareText(left.reference, right.reference))
          .map((evidence) => ({
            source: source.kind,
            revision: source.revision,
            reference: evidence.reference,
          })),
      );
      const relationships = availableSources
        .flatMap((source) =>
          source.evidence.flatMap((evidence) => evidence.relationships ?? []),
        )
        .slice()
        .sort(
          (left, right) =>
            compareText(left.source, right.source) ||
            compareText(left.target, right.target) ||
            compareText(left.type, right.type) ||
            compareText(left.provenance, right.provenance),
        )
        .slice(0, 1_000);
      const events = [
        ...openingEvents,
        {
          sequence: 4,
          type: "finding",
          finding: {
            id: `finding:${input.sessionId}`,
            title: `Analysis of ${input.task.id}`,
            summary: `Reviewed ${evidenceReferences.length} evidence items for: ${input.task.instruction}`,
            evidenceReferences,
            evidenceCoverage: {
              level:
                evidenceReferences.length === 0
                  ? "none"
                  : availableSources.length === 2
                    ? "complete"
                    : "partial",
              availableSources: availableSources.map(({ kind }) => kind),
              unavailableSources,
              evidenceCount: evidenceReferences.length,
            },
            uncertainty:
              evidenceReferences.length === 0
                ? "high"
                : availableSources.length === 2
                  ? "low"
                  : "medium",
            relationships,
            executionProvenance: { ...executionProvenance },
          },
        },
        {
          sequence: 5,
          type: "progress",
          state: "completed",
          message: "Analysis completed",
        },
      ] satisfies AgentSessionEvent[];
      for (const event of events) {
        if (signal.aborted) return;
        yield event;
      }
    },
  };
}

export function createDeterministicCommandAnalysisAdapter(): AgentAnalysisAdapter {
  const adapter = createDeterministicFakeAnalysisAdapter();
  return {
    executionProvenance: adapter.executionProvenance,
    async *analyze(input, signal) {
      if (signal.aborted) return;
      if (!input.commandOutcome) {
        const content =
          JSON.stringify({
            task: input.task.id,
            adapter: "deterministic-command-v1",
          }) + "\n";
        yield {
          sequence: 1,
          type: "command",
          command: {
            executable: "node",
            arguments: [
              "-e",
              `require('node:fs').writeFileSync('concord-analysis.txt',${JSON.stringify(content)})`,
            ],
            workingDirectory: ".",
          },
        };
        return;
      }
      const outcome = input.commandOutcome;
      yield {
        sequence: 1,
        type: "conversation",
        role: "assistant",
        message: `Command outcome: ${outcome.status}${outcome.privateRequestDeclined ? "; private request declined" : outcome.result ? `; exit code ${outcome.result.exitCode ?? "none"}; reason ${outcome.result.reason}; cleanup ${outcome.result.cleanup}` : outcome.preparationReason ? `; source preparation failed: ${outcome.preparationReason}` : ""}.`,
      };
      for await (const event of adapter.analyze(input, signal))
        yield { ...event, sequence: event.sequence + 1 };
    },
  };
}
